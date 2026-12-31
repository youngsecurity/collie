#!/usr/bin/env bash
# Tests for scripts/git-hooks/pre-push: which pushes run the typecheck and the suites.
#
# What this file is for (this fork, 2026-12-31): a release pushes its commit and then its tag, and the
# hook ran the typecheck and both suites for each, minutes apart, on the same commit. The second run
# proved nothing and cost about five minutes of every release. The hook now runs neither for a push
# of tags alone when every tag stands on a commit a branch of the remote already holds. Everything
# else still runs them: a branch, a tag on a commit the remote has not seen, a tag pushed beside a
# branch, and any push with RUN_CHECKS_ON_TAG=1.
#
# Every case runs against a THROWAWAY repository and a bare remote under $TMP_ROOT, with a COPY of
# the hook. The suites are not run: a `bun` and a `bunx` on PATH write one line each to a log, and
# the cases read that log. `scripts/check-tag.sh` is a stub that passes, and the control-script suite
# is a stub that writes its line.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOOK="${ROOT}/scripts/git-hooks/pre-push"
TMP_ROOT="$(mktemp -d)"

# git exports GIT_DIR and friends into a hook's environment. Drop them so a fixture repository is
# never mistaken for the developer's own checkout (pre-commit.test.sh drops them for the same reason).
unset "${!GIT_@}" 2>/dev/null || true

cleanup() { rm -rf "$TMP_ROOT"; }
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

REMOTE="${TMP_ROOT}/remote.git"
REPO="${TMP_ROOT}/repo"
CALLS="${TMP_ROOT}/calls.log"
BIN="${TMP_ROOT}/bin"

mkdir -p "$BIN"
for tool in bun bunx; do
  cat > "${BIN}/${tool}" <<EOF
#!/usr/bin/env bash
echo "${tool} \$*" >> "${CALLS}"
EOF
  chmod +x "${BIN}/${tool}"
done

git init --quiet --bare "$REMOTE"
git init --quiet -b main "$REPO"
git -C "$REPO" config user.email "test@example.invalid"
git -C "$REPO" config user.name "pre-push test"
git -C "$REPO" config commit.gpgsign false
git -C "$REPO" config tag.gpgsign false
git -C "$REPO" remote add origin "$REMOTE"
mkdir -p "${REPO}/scripts/git-hooks" "${REPO}/web"
cp "$HOOK" "${REPO}/scripts/git-hooks/pre-push"
printf '#!/usr/bin/env bash\nexit 0\n' > "${REPO}/scripts/check-tag.sh"
# The hook runs the control-script suite too; here it only writes its line to the log.
printf '#!/usr/bin/env bash\necho "collie-ctl.test.sh" >> "%s"\n' "$CALLS" > "${REPO}/scripts/collie-ctl.test.sh"
chmod +x "${REPO}/scripts/git-hooks/pre-push" "${REPO}/scripts/check-tag.sh" "${REPO}/scripts/collie-ctl.test.sh"
git -C "$REPO" config core.hooksPath scripts/git-hooks

commit() {
  # $1 = a file name; one commit that adds it.
  echo "$1" > "${REPO}/$1"
  git -C "$REPO" add -A
  git -C "$REPO" commit --quiet -m "add $1"
}

push() {
  # Push with the stub tools first on PATH. Prints the hook's own words; fails the case if git does.
  : > "$CALLS"
  (cd "$REPO" && PATH="${BIN}:${PATH}" "$@" 2>&1) || fail "the push itself failed: $*"
}

ran_checks() { [ -s "$CALLS" ]; }

# ── A branch runs the typecheck and the suites ─────────────────────────────────────────────────────
commit one
push git push --quiet origin main > /dev/null
ran_checks || fail "a branch push ran no check"
grep -q '^bun run typecheck' "$CALLS" || fail "a branch push ran no typecheck"
grep -q '^bun test ./bridge' "$CALLS" || fail "a branch push ran no backend suite"

# ── A tag on the commit that was just pushed runs neither, and says why ────────────────────────────
git -C "$REPO" tag -a v1 -m "one"
out="$(push git push origin v1)"
ran_checks && fail "a tag on a commit the remote has ran the checks again: $(cat "$CALLS")"
echo "$out" | grep -q 'tags only' || fail "the hook did not say why it ran nothing: $out"
git -C "$REMOTE" rev-parse --verify --quiet refs/tags/v1 > /dev/null || fail "the tag did not reach the remote"

# A lightweight tag on the same commit is no different.
git -C "$REPO" tag v1-light
push git push --quiet origin v1-light > /dev/null
ran_checks && fail "a lightweight tag on a pushed commit ran the checks"

# ── RUN_CHECKS_ON_TAG=1 runs them for a tag all the same ───────────────────────────────────────────
git -C "$REPO" tag -a v1-again -m "one again"
push env RUN_CHECKS_ON_TAG=1 git push --quiet origin v1-again > /dev/null
ran_checks || fail "RUN_CHECKS_ON_TAG=1 ran no check"

# ── A tag on a commit the remote has not seen runs them ────────────────────────────────────────────
commit two
git -C "$REPO" tag -a v2 -m "two"
push git push --quiet origin v2 > /dev/null
ran_checks || fail "a tag on a commit the remote has not seen ran no check"

# ── A tag pushed beside a branch runs them ─────────────────────────────────────────────────────────
commit three
git -C "$REPO" tag -a v3 -m "three"
push git push --quiet origin main v3 > /dev/null
ran_checks || fail "a tag pushed beside a branch ran no check"

# ── The skips still work on a branch, and a skipped branch push is not a tag push ──────────────────
commit four
push env SKIP_TESTS=1 SKIP_TYPECHECK=1 git push --quiet origin main > /dev/null
ran_checks && fail "SKIP_TESTS=1 SKIP_TYPECHECK=1 still ran a check: $(cat "$CALLS")"

echo "pre-push: all cases passed"
