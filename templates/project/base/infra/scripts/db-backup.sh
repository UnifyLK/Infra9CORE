#!/usr/bin/env bash
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

backup_dir="${REPO_ROOT}/infra/backups"
mkdir -p "${backup_dir}"
backup_file="${backup_dir}/postgres-$(date -u +'%Y%m%dT%H%M%SZ').dump"
umask 077
# Dump as the image superuser (supabase_admin) so auth, storage, and product
# schemas are all included with their original owners.
compose exec -T db pg_dump --username supabase_admin --dbname postgres --format=custom > "${backup_file}"
[[ -s "${backup_file}" ]] || die "Backup file is empty"
sha256 "${backup_file}" > "${backup_file}.sha256"
log info "Backup created at ${backup_file}"
