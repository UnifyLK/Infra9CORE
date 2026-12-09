#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "${repo_root}"
source infra/scripts/lib.sh
require_node_24

for file in infra/scripts/*.sh; do
  bash -n "${file}"
done
sh -n infra/supabase/volumes/api/kong-entrypoint.sh
node --check tools/infra9core-configure.mjs
node --check tools/infra9core-app.mjs
node tools/infra9core-app.mjs validate

if command -v shellcheck >/dev/null 2>&1; then
  shellcheck infra/scripts/*.sh infra/supabase/volumes/api/kong-entrypoint.sh
fi

docker compose \
  --env-file infra/env/.env.example \
  --file infra/docker/docker-compose.yml \
  config --quiet

# Scan only files Git would commit (tracked, plus untracked files that are not
# ignored). The local infra/env/.env, node_modules, and backups are never
# scanned, and matching content is never printed, so secrets cannot leak into
# terminal or CI logs.
credential_pattern='(eyJ[A-Za-z0-9_-]{20,}|sk_(live|test)_[A-Za-z0-9]+|BEGIN PRIVATE KEY)'
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  credential_files="$(git grep -lIE --untracked "${credential_pattern}" -- . ':!infra/env/.env.example' ':!tools/validate.sh' || true)"
else
  credential_files="$(grep -RlIE --exclude-dir=.git --exclude-dir=node_modules --exclude-dir=backups \
    --exclude='.env' --exclude='.env.example' --exclude='validate.sh' "${credential_pattern}" . || true)"
fi
if [[ -n "${credential_files}" ]]; then
  printf 'Credential-shaped content found in files that would be committed (contents not shown):\n%s\n' "${credential_files}" >&2
  exit 1
fi

while IFS= read -r migration; do
  filename="$(basename "${migration}")"
  [[ -f "supabase/rollbacks/${filename}" ]] || {
    printf 'Missing rollback for %s\n' "${filename}" >&2
    exit 1
  }
  grep -Eiq 'alter[[:space:]]+table.+enable[[:space:]]+row[[:space:]]+level[[:space:]]+security' "${migration}" || {
    printf 'Migration %s must explicitly enable RLS.\n' "${filename}" >&2
    exit 1
  }
done < <(find supabase/migrations -maxdepth 1 -type f -name '*.sql' | sort)

printf 'Static infrastructure validation passed.\n'
