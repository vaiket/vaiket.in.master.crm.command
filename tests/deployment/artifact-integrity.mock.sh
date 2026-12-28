#!/usr/bin/env bash
# Rehearse an archive of the current working tree; this is not a deployable release.
set -euo pipefail

workspace=${1:?Pass the repository path visible from Linux}
temporary=$(mktemp -d /tmp/vaiket-artifact-test.XXXXXX)
case "$temporary" in /tmp/vaiket-artifact-test.*) ;; *) echo 'Unexpected test path' >&2; exit 1 ;; esac
trap 'rm -rf -- "$temporary"' EXIT
cd "$workspace"
git -c "safe.directory=$workspace" ls-files -z --cached --others --exclude-standard > "$temporary/manifest.nul"
tar -czf "$temporary/source.tar.gz" --null -T "$temporary/manifest.nul"
sha256sum "$temporary/source.tar.gz" > "$temporary/source.sha256"
sha256sum -c "$temporary/source.sha256" >/dev/null
tar -tzf "$temporary/source.tar.gz" > "$temporary/archive-files.txt"
tr '\0' '\n' < "$temporary/manifest.nul" | sed '/^$/d' > "$temporary/source-files.txt"
diff -u <(sort "$temporary/source-files.txt") <(sort "$temporary/archive-files.txt") >/dev/null

while IFS= read -r file; do
  case $file in
    .git/*|.runtime/*|node_modules/*|.env|.env.local|.env.production|.env.production.local|*/.env|*/.env.local|*/.env.production|*/.env.production.local)
      echo "Forbidden release path: $file" >&2; exit 1 ;;
  esac
done < "$temporary/archive-files.txt"

for file in package.json package-lock.json scripts/check-production-env.mjs scripts/check-clean-build-env.mjs \
  infra/deploy/prepare-release.sh infra/deploy/activate-release.sh backend/vobiz-edge/server.ts \
  supabase/migrations/202612280003_vobiz_cdr_reconciliation.sql tests/sql/vobiz_cdr_reconciliation.sql \
  test-audio/male-english-16khz.wav test-audio/male-english-fast-16khz.wav \
  test-audio/male-english-slow-incomplete-16khz.wav; do
  grep -Fx "$file" "$temporary/archive-files.txt" >/dev/null || { echo "Missing required source: $file" >&2; exit 1; }
done

mkdir "$temporary/extracted"
tar -xzf "$temporary/source.tar.gz" -C "$temporary/extracted"
while IFS= read -r file; do cmp -s "$workspace/$file" "$temporary/extracted/$file" || { echo "Archive content differs: $file" >&2; exit 1; }; done < "$temporary/archive-files.txt"
printf 'PASS draft archive: %s files, %s bytes, SHA-256 verified, file contents match, no private environment filenames\n' \
  "$(wc -l < "$temporary/archive-files.txt")" "$(stat -c %s "$temporary/source.tar.gz")"
printf 'LIMIT: current work is uncommitted and mounted Windows file modes do not prove final Linux release permissions.\n'
