#!/usr/bin/env bash
# Review only. Run on the approved backup host with libpq PG* environment variables.
set -euo pipefail
umask 077
: "${PGHOST:?PGHOST is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${BACKUP_DIR:?BACKUP_DIR is required}"
: "${BACKUP_RECIPIENTS_FILE:?BACKUP_RECIPIENTS_FILE is required}"
[[ -s $BACKUP_RECIPIENTS_FILE ]] || { echo 'Backup recipients file is empty.' >&2; exit 1; }
mkdir -p "$BACKUP_DIR"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
target="$BACKUP_DIR/vaiket-postgres-$stamp.dump.age"
temporary="$target.partial"
[[ ! -e $target && ! -e $temporary ]] || { echo 'Backup target already exists.' >&2; exit 1; }
trap 'rm -f -- "$temporary"' EXIT
export PGSSLMODE=require
pg_dump --format=custom --no-owner --no-acl --serializable-deferrable \
  | age -R "$BACKUP_RECIPIENTS_FILE" -o "$temporary"
[[ -s $temporary ]] || { echo 'Encrypted backup is empty.' >&2; exit 1; }
mv -- "$temporary" "$target"
sha256sum "$target" > "$target.sha256"
echo "Encrypted backup created: $target"
