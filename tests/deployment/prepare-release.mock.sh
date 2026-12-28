#!/usr/bin/env bash
# Exercise archive checks and preparation order on Linux without installing packages.
set -euo pipefail

workspace=${1:?Pass the repository path visible from Linux}
source_script="$workspace/infra/deploy/prepare-release.sh"
temporary=$(mktemp -d /tmp/vaiket-prepare-test.XXXXXX)
case "$temporary" in /tmp/vaiket-prepare-test.*) ;; *) echo 'Unexpected test path' >&2; exit 1 ;; esac
trap 'rm -rf -- "$temporary"' EXIT
mkdir -p "$temporary/bin" "$temporary/source/scripts"

cat > "$temporary/bin/npm" <<'SH'
#!/usr/bin/env bash
printf 'npm %s\n' "$*" >> "$MOCK_LOG"
if [[ ${MOCK_NPM_FAIL:-0} == 1 && $1 == ci ]]; then exit 1; fi
SH
cat > "$temporary/bin/npx" <<'SH'
#!/usr/bin/env bash
printf 'npx %s\n' "$*" >> "$MOCK_LOG"
SH
chmod 755 "$temporary/bin/npm" "$temporary/bin/npx"

: > "$temporary/source/package-lock.json"
: > "$temporary/source/package.json"
: > "$temporary/source/scripts/check-production-env.mjs"
tar -czf "$temporary/good.tar.gz" -C "$temporary/source" .
: > "$temporary/source/.env.local"
tar -czf "$temporary/with-env.tar.gz" -C "$temporary/source" .
printf 'not a gzip archive\n' > "$temporary/corrupt.tar.gz"

assert_equal() { [[ $1 == "$2" ]] || { echo "Expected '$2', got '$1'" >&2; exit 1; }; }
run_case() {
  local name=$1 archive=$2 node_version=$3 npm_fail=$4 public_env=$5 expected_status=$6 expect_release=$7
  local root="$temporary/$name/vaiket" script="$temporary/$name/prepare-release.sh"
  mkdir -p "$root/node-v24.13.0/bin" "$temporary/$name"
  cat > "$root/node-v24.13.0/bin/node" <<'SH'
#!/usr/bin/env bash
[[ $1 == --version ]] || exit 99
printf '%s\n' "$MOCK_NODE_VERSION"
SH
  chmod 755 "$root/node-v24.13.0/bin/node"
  sed "s|/opt/vaiket|$root|g" "$source_script" > "$script"
  grep -F "release=\"$root/releases/" "$script" >/dev/null
  printf 'independent-saas-pid-3000\n' > "$temporary/$name/saas.sentinel"
  : > "$temporary/$name/commands.log"
  local status
  set +e
  if [[ $public_env == yes ]]; then
    PATH="$temporary/bin:$PATH" MOCK_LOG="$temporary/$name/commands.log" MOCK_NODE_VERSION="$node_version" MOCK_NPM_FAIL="$npm_fail" \
      NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=public-test-key \
      bash "$script" candidate "$archive" > "$temporary/$name/output.log" 2>&1
  else
    env -u NEXT_PUBLIC_SUPABASE_URL PATH="$temporary/bin:$PATH" MOCK_LOG="$temporary/$name/commands.log" MOCK_NODE_VERSION="$node_version" MOCK_NPM_FAIL="$npm_fail" \
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=public-test-key bash "$script" candidate "$archive" > "$temporary/$name/output.log" 2>&1
  fi
  status=$?
  set -e
  assert_equal "$status" "$expected_status"
  if [[ $expect_release == yes ]]; then [[ -d $root/releases/candidate ]] || { echo "Missing candidate in $name" >&2; exit 1; }
  else [[ ! -e $root/releases/candidate ]] || { echo "Unexpected candidate in $name" >&2; exit 1; }; fi
  assert_equal "$(cat "$temporary/$name/saas.sentinel")" 'independent-saas-pid-3000'
  if grep -Eq 'systemctl|:3000|saas' "$temporary/$name/commands.log"; then echo "SaaS touched in $name" >&2; exit 1; fi
  if [[ $name == success ]]; then
    assert_equal "$(cat "$temporary/$name/commands.log")" $'npm ci --include=dev\nnpm test\nnpx tsc --noEmit\nnpm run lint\nnpm run build'
  fi
  printf 'PASS %s: status=%s candidate=%s SaaS untouched\n' "$name" "$status" "$expect_release"
}

run_case success "$temporary/good.tar.gz" v24.13.0 0 yes 0 yes
run_case forbidden_environment "$temporary/with-env.tar.gz" v24.13.0 0 yes 2 no
run_case corrupt_archive "$temporary/corrupt.tar.gz" v24.13.0 0 yes 2 no
run_case wrong_node "$temporary/good.tar.gz" v20.18.0 0 yes 2 no
run_case missing_public_build_value "$temporary/good.tar.gz" v24.13.0 0 no 1 no
run_case dependency_install_failure "$temporary/good.tar.gz" v24.13.0 1 yes 1 yes
