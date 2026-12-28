#!/usr/bin/env bash
# Exercise the release script on Linux with a temporary root and mock services.
set -euo pipefail

workspace=${1:?Pass the repository path visible from Linux}
source_script="$workspace/infra/deploy/activate-release.sh"
temporary=$(mktemp -d /tmp/vaiket-activate-test.XXXXXX)
case "$temporary" in /tmp/vaiket-activate-test.*) ;; *) echo 'Unexpected test path' >&2; exit 1 ;; esac
trap 'rm -rf -- "$temporary"' EXIT
mkdir -p "$temporary/bin"

cat > "$temporary/bin/systemctl" <<'SH'
#!/usr/bin/env bash
printf 'systemctl %s\n' "$*" >> "$MOCK_LOG"
[[ $* == 'restart vaiket-crm.service vaiket-voice.service' ]] || exit 99
if [[ ${MOCK_START_FAIL:-0} == 1 && $(readlink -f "$MOCK_ROOT/current") == "$MOCK_ROOT/releases/new" ]]; then exit 1; fi
if [[ ${MOCK_ROLLBACK_FAIL:-0} == 1 && $(readlink -f "$MOCK_ROOT/current") == "$MOCK_ROOT/releases/old" ]]; then exit 1; fi
SH
cat > "$temporary/bin/curl" <<'SH'
#!/usr/bin/env bash
url=${*: -1}
printf 'curl %s\n' "$url" >> "$MOCK_LOG"
case "$url" in
  http://127.0.0.1:5000/api/health/ready)
    [[ ${MOCK_OLD_HEALTH_FAIL:-0} != 1 || $(readlink -f "$MOCK_ROOT/current") != "$MOCK_ROOT/releases/old" ]] \
      && [[ ${MOCK_HEALTH_MODE:-ok} != crm_fail || $(readlink -f "$MOCK_ROOT/current") != "$MOCK_ROOT/releases/new" ]] ;;
  http://127.0.0.1:8787/healthz)
    [[ ${MOCK_HEALTH_MODE:-ok} != voice_fail || $(readlink -f "$MOCK_ROOT/current") != "$MOCK_ROOT/releases/new" ]] ;;
  *) exit 99 ;;
esac
SH
cat > "$temporary/bin/sleep" <<'SH'
#!/usr/bin/env bash
if [[ ${MOCK_INTERRUPT:-0} == 1 ]]; then kill -TERM "$PPID"; fi
SH
cat > "$temporary/bin/mv" <<'SH'
#!/usr/bin/env bash
printf 'mv %s\n' "$*" >> "$MOCK_LOG"
if [[ ${MOCK_SWITCH_FAIL:-0} == 1 && $2 == "$MOCK_ROOT/.current-"* ]]; then exit 1; fi
exec /usr/bin/mv "$@"
SH
chmod 755 "$temporary/bin/systemctl" "$temporary/bin/curl" "$temporary/bin/sleep" "$temporary/bin/mv"

assert_equal() { [[ $1 == "$2" ]] || { echo "Expected '$2', got '$1'" >&2; exit 1; }; }
run_case() {
  local name=$1 expected_status=$2 expected_release=$3 health=$4 start_fail=$5 interrupt=$6 prior=$7 built=$8 rollback_fail=${9:-0} old_health_fail=${10:-0} switch_fail=${11:-0}
  local root="$temporary/$name/vaiket" script="$temporary/$name/activate-release.sh"
  mkdir -p "$root/releases/old" "$root/releases/new" "$temporary/$name"
  if [[ $prior == yes ]]; then ln -s "$root/releases/old" "$root/current"; fi
  if [[ $built == yes ]]; then mkdir -p "$root/releases/new/.next"; : > "$root/releases/new/package.json"; fi
  printf 'independent-saas-pid-3000\n' > "$temporary/$name/saas.sentinel"
  sed "s|^root=/opt/vaiket$|root=$root|" "$source_script" > "$script"
  grep -Fx "root=$root" "$script" >/dev/null
  : > "$temporary/$name/service.log"
  local status
  set +e
  PATH="$temporary/bin:$PATH" MOCK_ROOT="$root" MOCK_LOG="$temporary/$name/service.log" \
    MOCK_HEALTH_MODE="$health" MOCK_START_FAIL="$start_fail" MOCK_INTERRUPT="$interrupt" \
    MOCK_ROLLBACK_FAIL="$rollback_fail" MOCK_OLD_HEALTH_FAIL="$old_health_fail" MOCK_SWITCH_FAIL="$switch_fail" \
    bash "$script" new > "$temporary/$name/output.log" 2>&1
  status=$?
  set -e
  assert_equal "$status" "$expected_status"
  if [[ $expected_release == none ]]; then [[ ! -e $root/current ]] || { echo "Unexpected current release in $name" >&2; exit 1; }
  else assert_equal "$(readlink -f "$root/current")" "$root/releases/$expected_release"; fi
  assert_equal "$(cat "$temporary/$name/saas.sentinel")" 'independent-saas-pid-3000'
  if grep -Eq ':3000|saas' "$temporary/$name/service.log"; then echo "SaaS touched in $name" >&2; exit 1; fi
  if compgen -G "$root/.rollback-*" >/dev/null; then echo "Rollback marker leaked in $name" >&2; exit 1; fi
  if compgen -G "$root/.current-*" >/dev/null; then echo "Candidate marker leaked in $name" >&2; exit 1; fi
  if [[ $expected_release == new ]]; then assert_equal "$(readlink -f "$root/previous")" "$root/releases/old"; fi
  if [[ $name == rollback_restart_failure ]]; then grep -q 'services did not start; manual recovery is required' "$temporary/$name/output.log"; fi
  if [[ $name == rollback_health_failure ]]; then grep -q 'readiness failed; manual recovery is required' "$temporary/$name/output.log"; fi
  printf 'PASS %s: status=%s current=%s SaaS untouched\n' "$name" "$status" "$expected_release"
}

run_case success 0 new ok 0 0 yes yes
run_case crm_health_failure 1 old crm_fail 0 0 yes yes
run_case voice_health_failure 1 old voice_fail 0 0 yes yes
run_case service_start_failure 1 old ok 1 0 yes yes
run_case interrupted_health_check 143 old crm_fail 0 1 yes yes
run_case missing_previous_release 1 none ok 0 0 no yes
run_case incomplete_candidate 1 old ok 0 0 yes no
run_case rollback_restart_failure 1 old crm_fail 0 0 yes yes 1 0
run_case rollback_health_failure 1 old crm_fail 0 0 yes yes 0 1
run_case switch_failure 1 old ok 0 0 yes yes 0 0 1
