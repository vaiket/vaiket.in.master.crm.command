#!/usr/bin/env bash
# Run only in an approved deployment window, after prepare-release.sh and a backup rehearsal.
set -euo pipefail
if [[ $# -ne 1 ]]; then echo 'Usage: activate-release.sh VERSION' >&2; exit 2; fi
version=$1
[[ $version =~ ^[A-Za-z0-9._-]+$ ]] || { echo 'Invalid release version.' >&2; exit 2; }
root=/opt/vaiket
release="$root/releases/$version"
[[ -d $release/.next && -f $release/package.json ]] || { echo 'Release is not built.' >&2; exit 1; }
previous=$(readlink -f "$root/current" || true)
[[ -n $previous && $previous == "$root/releases/"* && -d $previous ]] || { echo 'A previous Vaiket release is required for rollback protection.' >&2; exit 1; }
rollback="$root/.rollback-$version-$$"
ln -s "$previous" "$rollback"
switched=false
rollback_on_exit() {
  status=$?
  trap - EXIT INT TERM
  if [[ $status -ne 0 && $switched == true ]]; then
    echo 'Restoring the prior Vaiket CRM and Voice Engine release.' >&2
    if mv -Tf "$rollback" "$root/current"; then
      if systemctl restart vaiket-crm.service vaiket-voice.service; then
        if curl --silent --fail --max-time 3 http://127.0.0.1:5000/api/health/ready >/dev/null \
          && curl --silent --fail --max-time 3 http://127.0.0.1:8787/healthz >/dev/null; then
          echo 'Prior Vaiket CRM and Voice Engine release restored and healthy.' >&2
        else
          echo 'Prior release restored but readiness failed; manual recovery is required.' >&2
        fi
      else
        echo 'Prior release restored but its services did not start; manual recovery is required.' >&2
      fi
    else
      echo "Rollback symlink remains at $rollback for manual recovery." >&2
      return
    fi
  fi
  if [[ -n ${candidate:-} && -L $candidate ]]; then rm -f "$candidate"; fi
  if [[ -L $rollback ]]; then rm -f "$rollback"; fi
}
trap rollback_on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
candidate="$root/.current-$version-$$"
ln -s "$release" "$candidate"
switched=true
mv -Tf "$candidate" "$root/current"
healthy=false
if systemctl restart vaiket-crm.service vaiket-voice.service; then
 for attempt in {1..20}; do
  if curl --silent --fail --max-time 3 http://127.0.0.1:5000/api/health/ready >/dev/null \
    && curl --silent --fail --max-time 3 http://127.0.0.1:8787/healthz >/dev/null; then healthy=true; break; fi
  sleep 2
 done
fi
if [[ $healthy != true ]]; then
  echo 'New release failed local readiness checks.' >&2
  exit 1
fi
ln -sfn "$previous" "$root/previous"
echo "Activated $version. Dialing state and public ingress require separate review."
