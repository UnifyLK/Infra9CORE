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

# Docker builds and CI install JavaScript dependencies from a frozen lockfile.
# Fail early, with the fix, instead of deep inside `make up`.
require_workspace_lockfile() {
  local message
  message="$(cd "${REPO_ROOT}" && node --input-type=module -e '
    import { existsSync, readFileSync, readdirSync } from "node:fs";
    import path from "node:path";
    const locks = { npm: "package-lock.json", pnpm: "pnpm-lock.yaml", yarn: "yarn.lock", bun: "bun.lock" };
    const hasAppPackage = (dir) => readdirSync(dir, { withFileTypes: true }).some((entry) => entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".") && (existsSync(path.join(dir, entry.name, "package.json")) || hasAppPackage(path.join(dir, entry.name))));
    if (!existsSync("package.json") || !existsSync("apps") || !hasAppPackage("apps")) process.exit(0);
    const manager = (JSON.parse(readFileSync("package.json", "utf8")).packageManager ?? "npm@").split("@")[0];
    const lock = locks[manager] ?? "package-lock.json";
    if (!existsSync(lock)) console.log(`${lock} is missing. Docker builds install from a frozen lockfile. Run: corepack enable && ${manager} install, review the lockfile, and commit it.`);
  ')"
  [[ -z "${message}" ]] || die "${message}"
}

require_env() {
  [[ -f "${ENV_FILE}" ]] || die "Missing infra/env/.env; run make env"
}

compose() {
  require_env
  [[ -f "${APP_COMPOSE_FILE}" ]] || die "Missing generated application Compose overlay; run create-infra9core again"
  docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" --file "${APP_COMPOSE_FILE}" "$@"
}
