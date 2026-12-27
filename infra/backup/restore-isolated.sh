#!/usr/bin/env bash
# Restores only into a new, disposable loopback database named crm_restore_*.
set -euo pipefail
umask 077
if [[ $# -ne 3 ]]; then echo 'Usage: restore-isolated.sh backup.dump.age identity-file crm_restore_NAME' >&2; exit 2; fi
archive=$1
identity=$2
target=$3
[[ ${PGHOST:-} == 127.0.0.1 || ${PGHOST:-} == localhost || ${PGHOST:-} == ::1 ]] || { echo 'Loopback PGHOST required.' >&2; exit 2; }
[[ $target =~ ^crm_restore_[A-Za-z0-9_]+$ ]] || { echo 'Disposable restore database name required.' >&2; exit 2; }
[[ -f $archive && -f $identity && -f $archive.sha256 ]] || { echo 'Archive, identity, or checksum missing.' >&2; exit 2; }
(cd "$(dirname "$archive")" && sha256sum -c "$(basename "$archive").sha256")
createdb "$target"
echo "Created isolated database $target. It will be retained for inspection."
age -d -i "$identity" "$archive" | pg_restore --exit-on-error --no-owner --no-acl -d "$target"
psql -X -v ON_ERROR_STOP=1 -d "$target" -c \
  'select (select count(*) from auth.users) auth_users, (select count(*) from public.leads) leads, (select count(*) from public.recordings) recordings;'
echo 'Inspect application data and object backups before any recovery decision.'
