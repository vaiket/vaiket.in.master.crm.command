#!/usr/bin/env bash
# Run only in an approved deployment window, after prepare-release.sh and a backup rehearsal.
set -euo pipefail
if [[ $# -ne 1 ]]; then echo 'Usage: activate-release.sh VERSION' >&2; exit 2; fi
version=$1
[[ $version =~ ^[A-Za-z0-9._-]+$ ]] || { echo 'Invalid release version.' >&2; exit 2; }
release="/opt/vaiket/releases/$version"
[[ -d $release/.next && -f $release/package.json ]] || { echo 'Release is not built.' >&2; exit 1; }
previous=$(readlink -f /opt/vaiket/current || true)
candidate="/opt/vaiket/.current-$version-$$"
ln -s "$release" "$candidate"
mv -Tf "$candidate" /opt/vaiket/current
healthy=false
if systemctl restart vaiket-crm.service vaiket-voice.service; then
 for attempt in {1..20}; do
  if curl --silent --fail --max-time 3 http://127.0.0.1:3000/api/health/ready >/dev/null \
    && curl --silent --fail --max-time 3 http://127.0.0.1:8787/healthz >/dev/null; then healthy=true; break; fi
  sleep 2
 done
fi
if [[ $healthy != true ]]; then
  echo 'New release failed local readiness checks.' >&2
  if [[ -n $previous && -d $previous ]]; then
    rollback_candidate="/opt/vaiket/.rollback-$version-$$"
    ln -s "$previous" "$rollback_candidate"
    mv -Tf "$rollback_candidate" /opt/vaiket/current
    systemctl restart vaiket-crm.service vaiket-voice.service
    echo 'Previous release symlink restored.' >&2
  fi
  exit 1
fi
if [[ -n $previous && -d $previous ]]; then ln -sfn "$previous" /opt/vaiket/previous; fi
echo "Activated $version. Dialing state and public ingress require separate review."
