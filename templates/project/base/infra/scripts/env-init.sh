#!/usr/bin/env bash
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

target="${ENV_FILE}"
template="${REPO_ROOT}/infra/env/.env.example"
[[ -f "${template}" ]] || die "Environment template is missing"

if [[ -f "${target}" ]]; then
  log info "Environment file already exists; no changes made"
  exit 0
fi

is_secret() {
  [[ "$1" =~ (PASSWORD|SECRET|KEY|PASS)$ ]]
}

can_generate() {
  case "$1" in
    POSTGRES_PASSWORD|JWT_SECRET|REALTIME_DB_ENC_KEY|SUPABASE_ANON_KEY|SUPABASE_SERVICE_ROLE_KEY|DASHBOARD_PASSWORD) return 0 ;;
    *) return 1 ;;
  esac
}

# Portable across Bash 3.2 (macOS /bin/bash) and Bash 4+: answers are kept in
# dynamically named variables (answer_<NAME>) instead of an associative array.
set_answer() { printf -v "answer_$1" '%s' "$2"; }
get_answer() { local name="answer_$1"; printf '%s' "${!name:-}"; }

random_secret() {
  node -e 'console.log(require("node:crypto").randomBytes(Number(process.argv[1])).toString("base64url"))' "$1"
}

signed_supabase_key() {
  node - "$(get_answer JWT_SECRET)" "$1" <<'NODE'
const { createHmac } = require("node:crypto");
const [secret, role] = process.argv.slice(2);
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const header = encode({ alg: "HS256", typ: "JWT" });
const payload = encode({ role, iss: "supabase-demo", iat: now, exp: now + (10 * 365 * 24 * 60 * 60) });
const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
process.stdout.write(`${header}.${payload}.${signature}`);
NODE
}

generate_value() {
  case "$1" in
    POSTGRES_PASSWORD|DASHBOARD_PASSWORD) random_secret 32 ;;
    JWT_SECRET) random_secret 48 ;;
    REALTIME_DB_ENC_KEY) random_secret 12 ;;
    SUPABASE_ANON_KEY) signed_supabase_key anon ;;
    SUPABASE_SERVICE_ROLE_KEY) signed_supabase_key service_role ;;
    *) return 1 ;;
  esac
}

validate_value() {
  local key="$1"
  local value="$2"
  [[ -n "${value}" ]] || die "${key} cannot be empty"
  [[ "${value}" != CHANGE_ME* ]] || die "${key} must be a real value, not a placeholder"
  [[ "${key}" != "REALTIME_DB_ENC_KEY" || "${#value}" -eq 16 ]] || die "REALTIME_DB_ENC_KEY must be exactly 16 characters"
  [[ "${value}" != *$'\n'* && "${value}" != *$'\r'* ]] || die "${key} must be a single line"
  [[ "${value}" != *[[:space:]\"\'\`\\\$\|\#]* ]] || \
    die "${key} contains characters unsafe for the local environment-file format"
}

required_variables=()
while IFS= read -r variable; do
  required_variables+=("${variable}")
done < <(awk -F= '/^[A-Z][A-Z0-9_]*=CHANGE_ME/ { print $1 }' "${template}")

(( ${#required_variables[@]} > 0 )) || die "Environment template has no required values"
prompt_hint() {
  case "$1" in
    SMTP_HOST) printf ' (local development: a placeholder such as localhost works, but email sign-up then fails until real SMTP is set or ENABLE_EMAIL_AUTOCONFIRM=true)' ;;
    SMTP_USER|SMTP_PASS) printf ' (local development: any placeholder)' ;;
    DASHBOARD_USERNAME) printf ' (Studio dashboard login name)' ;;
  esac
}

end_of_input=0
log info "Collecting required local values. Secret input is hidden. This never overwrites an existing .env."
log info "Non-interactive use: pass values as make env NAME=value; generated secrets are created when left blank."
for variable in "${required_variables[@]}"; do
  # A value supplied in the environment (for example `make env SMTP_HOST=...`)
  # is used instead of prompting.
  value="${!variable:-}"
  if [[ -n "${value}" ]]; then
    log info "Using ${variable} from the environment"
  else
    prompt="${variable}$(prompt_hint "${variable}"): "
    can_generate "${variable}" && prompt="${variable} (leave blank to generate securely): "
    if is_secret "${variable}"; then
      read -r -s -p "${prompt}" value || end_of_input=1
      printf '\n'
    else
      read -r -p "${prompt}" value || end_of_input=1
    fi
    if [[ -z "${value}" ]] && can_generate "${variable}"; then
      value="$(generate_value "${variable}")"
      log info "Generated a local value for ${variable}"
    elif [[ -z "${value}" && "${end_of_input}" == 1 ]]; then
      die "No input for ${variable}. Run make env in a terminal, or pass it: make env ${variable}=<value>"
    fi
  fi
  validate_value "${variable}" "${value}"
  set_answer "${variable}" "${value}"
done

[[ "$(get_answer JWT_SECRET)" != "$(get_answer POSTGRES_PASSWORD)" ]] || \
  die "JWT_SECRET must differ from POSTGRES_PASSWORD"

# Render through awk/ENVIRON rather than `sed -i`: BSD and GNU sed disagree on
# -i, and ENVIRON copies values verbatim (no `&` or `\` reinterpretation).
answer_environment=()
for variable in "${required_variables[@]}"; do
  answer_environment+=("INFRA9CORE_ANSWER_${variable}=$(get_answer "${variable}")")
done
umask 077
staged="$(mktemp "${target}.XXXXXX")"
trap 'rm -f "${staged}"' EXIT
env "${answer_environment[@]}" awk '
  match($0, /^[A-Z][A-Z0-9_]*=/) {
    key = substr($0, 1, RLENGTH - 1)
    answer = "INFRA9CORE_ANSWER_" key
    if (answer in ENVIRON) { print key "=" ENVIRON[answer]; next }
  }
  { print }
' "${template}" > "${staged}"
chmod 600 "${staged}"
[[ ! -e "${target}" ]] || die "infra/env/.env appeared while collecting values; no changes made"
mv -- "${staged}" "${target}"
trap - EXIT
log info "Created infra/env/.env with all required values. Run make doctor before startup."
