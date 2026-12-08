#!/usr/bin/env bash
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

for command_name in docker openssl curl; do
  require_command "${command_name}"
done
require_node_24
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required"
require_env
require_workspace_lockfile

if grep -Eq '(^|=)CHANGE_ME' "${ENV_FILE}"; then
  die "infra/env/.env still contains CHANGE_ME placeholders"
fi

set -a
# shellcheck disable=SC1090
source "${ENV_FILE}"
set +a

[[ "${JWT_SECRET:-}" != "${POSTGRES_PASSWORD:-}" ]] || die "JWT_SECRET and POSTGRES_PASSWORD must differ"
(( ${#JWT_SECRET} >= 32 )) || die "JWT_SECRET must contain at least 32 characters"
realtime_key="${REALTIME_DB_ENC_KEY:-}"
(( ${#realtime_key} == 16 )) || die "REALTIME_DB_ENC_KEY must be exactly 16 characters (rerun make env on a fresh .env or set it manually)"
if [[ "${DEPLOY_ENV:-development}" == "production" ]]; then
  [[ "${ENABLE_EMAIL_AUTOCONFIRM:-false}" != "true" ]] || die "ENABLE_EMAIL_AUTOCONFIRM=true is for local development only; configure SMTP for production"
elif [[ "${ENABLE_EMAIL_AUTOCONFIRM:-false}" != "true" ]]; then
  case "${SMTP_HOST:-}" in
    localhost|127.0.0.1|none|*.invalid|*example*)
      log warn "SMTP_HOST=${SMTP_HOST} is a placeholder, so email sign-up returns 500 (confirmation email cannot be sent). For local development set ENABLE_EMAIL_AUTOCONFIRM=true in infra/env/.env, or configure real SMTP" ;;
  esac
fi
[[ "${SUPABASE_BIND_ADDRESS}" == "127.0.0.1" || "${DEPLOY_ENV}" != "production" ]] || \
  die "Production Supabase ports must bind to 127.0.0.1 behind native Caddy"
[[ "${IMAGE_REGISTRY}" != "docker.io" || "${DEPLOY_ENV}" != "production" ]] || \
  die "Production images must be mirrored to an approved private registry"
if [[ "${DEPLOY_ENV}" == "production" ]]; then
  for image_variable in \
    SUPABASE_POSTGRES_IMAGE SUPABASE_GOTRUE_IMAGE SUPABASE_POSTGREST_IMAGE \
    SUPABASE_REALTIME_IMAGE SUPABASE_STORAGE_IMAGE SUPABASE_IMGPROXY_IMAGE \
    SUPABASE_META_IMAGE SUPABASE_EDGE_RUNTIME_IMAGE SUPABASE_KONG_IMAGE SUPABASE_STUDIO_IMAGE; do
    image_value="${!image_variable}"
    [[ "${image_value}" == *@sha256:* ]] || \
      die "Production ${image_variable} must use an immutable @sha256 digest"
  done
  [[ -f "${REPO_ROOT}/infra/images/manifest.json" ]] || \
    die "Production image approval manifest is missing"
  "${REPO_ROOT}/tools/container-policy.sh" validate
fi

compose config --quiet
log info "Host tools, secrets, and Compose configuration passed validation"
