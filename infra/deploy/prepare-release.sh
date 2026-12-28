#!/usr/bin/env bash
set -euo pipefail
if [[ $# -ne 2 ]]; then echo 'Usage: prepare-release.sh VERSION source.tar.gz' >&2; exit 2; fi
version=$1
archive=$2
[[ $version =~ ^[A-Za-z0-9._-]+$ ]] || { echo 'Invalid release version.' >&2; exit 2; }
release="/opt/vaiket/releases/$version"
[[ ! -e $release ]] || { echo 'Release already exists.' >&2; exit 2; }
[[ -f $archive ]] || { echo 'Source archive not found.' >&2; exit 2; }
[[ $(/opt/vaiket/node-v24.13.0/bin/node --version) == v24.13.0 ]] || { echo 'Wrong Node runtime.' >&2; exit 2; }
: "${NEXT_PUBLIC_SUPABASE_URL:?Build-time public Supabase URL is required}"
: "${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:?Build-time public Supabase key is required}"
[[ $NEXT_PUBLIC_SUPABASE_URL == https://* ]] || { echo 'Supabase URL must use HTTPS.' >&2; exit 2; }
entries=$(tar -tzf "$archive") || { echo 'Source archive is invalid.' >&2; exit 2; }
while IFS= read -r entry; do
  case $entry in
    /*|..|../*|*/..|*/../*) echo 'Source archive contains a path outside the release.' >&2; exit 2 ;;
  esac
  case ${entry##*/} in
    .env|.env.local|.env.production|.env.production.local)
      echo 'Source archive contains a local environment file.' >&2; exit 2 ;;
  esac
done <<< "$entries"
mkdir -p "$release"
tar -xzf "$archive" -C "$release"
cd "$release"
for file in .env .env.local .env.production .env.production.local; do
  [[ ! -e $file ]] || { echo "Forbidden release file: $file" >&2; exit 1; }
done
[[ -f package-lock.json && -f scripts/check-production-env.mjs ]] || { echo 'Incomplete release archive.' >&2; exit 1; }
export PATH="/opt/vaiket/node-v24.13.0/bin:$PATH"
npm ci --include=dev
npm test
npx tsc --noEmit
npm run lint
npm run build
echo "Prepared release $version. No service or DNS was changed."
