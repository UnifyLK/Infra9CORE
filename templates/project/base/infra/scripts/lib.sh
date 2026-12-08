#!/usr/bin/env bash
set -Eeuo pipefail

readonly SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
readonly REPO_ROOT="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
readonly ENV_FILE="${REPO_ROOT}/infra/env/.env"
readonly COMPOSE_FILE="${REPO_ROOT}/infra/docker/docker-compose.yml"
readonly APP_COMPOSE_FILE="${REPO_ROOT}/infra/docker/docker-compose.apps.yml"

log() {
  printf '{"timestamp":"%s","level":"%s","component":"infra","message":"%s"}\n' \
    "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$1" "$2"
}

die() {
  log error "$1" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "Required command is unavailable: $1"
}

require_node_24() {
  require_command node
  local major
  major="$(node --version | sed -E 's/^v([0-9]+).*/\1/')"
  [[ "${major}" == "24" ]] || die "Node.js 24.x is required; found $(node --version)"
}

# Portable SHA-256: GNU coreutils provides sha256sum; macOS provides shasum.
# Both accept `-c <file>` and produce/consume the same "<hash>  <path>" format.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$@"
  else
    die "sha256sum or shasum is required"
  fi
}

require_env() {
  [[ -f "${ENV_FILE}" ]] || die "Missing infra/env/.env; run make env"
}

compose() {
  require_env
  [[ -f "${APP_COMPOSE_FILE}" ]] || die "Missing generated application Compose overlay; run create-infra9core again"
  docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" --file "${APP_COMPOSE_FILE}" "$@"
}
