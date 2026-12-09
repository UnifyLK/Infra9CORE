#!/usr/bin/env bash
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

backup_file="${1:-}"
[[ -n "${backup_file}" ]] || die "Set BACKUP to an absolute dump path"
[[ "${backup_file}" == /* ]] || die "BACKUP must be an absolute path"
[[ -f "${backup_file}" ]] || die "Backup file does not exist"
[[ "${CONFIRM_RESTORE:-}" == "yes" ]] || die "Restore is destructive; rerun with CONFIRM_RESTORE=yes"

if [[ -f "${backup_file}.sha256" ]]; then
  sha256 -c "${backup_file}.sha256"
fi
log warn "Restoring ${backup_file} into the configured database"
# Restore as supabase_admin and keep original owners: Supabase services rely
# on owning their schemas (for example supabase_auth_admin owns auth.*).
# graphql_public is recreated by the pg_graphql extension, not by the dump, so
# it is left untouched. --single-transaction makes the restore all-or-nothing.
compose exec -T db pg_restore --username supabase_admin --dbname postgres --clean --if-exists \
  --exclude-schema=graphql_public --single-transaction < "${backup_file}"
log info "Restore completed"
