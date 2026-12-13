#!/usr/bin/env bash
# Copy the paper sqlite and the public JSON onto the state branch.
# Does not commit to the code branch, so a scheduled workflow cannot loop.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
sqlite="${DATA_DIR:-data}/desk.sqlite"
site="${SITE_DIR:-web/public/data}"
if [[ ! -f "$sqlite" ]]; then
  echo "missing $sqlite" >&2
  exit 1
fi
tmp=$(mktemp -d)
wt=$(mktemp -d)
cleanup() {
  git worktree remove --force "$wt" >/dev/null 2>&1 || true
  rm -rf "$wt" "$tmp"
  git worktree prune >/dev/null 2>&1 || true
}
trap cleanup EXIT
cp "$sqlite" "$tmp/desk.sqlite"
mkdir -p "$tmp/site"
cp -a "$site"/. "$tmp/site"/
git fetch origin state || true
if git rev-parse --verify --quiet origin/state >/dev/null; then
  git worktree add --detach "$wt" origin/state
  git -C "$wt" checkout -B state
else
  git worktree add --detach "$wt" HEAD
  git -C "$wt" checkout --orphan state
  git -C "$wt" rm -rf . >/dev/null 2>&1 || true
fi
mkdir -p "$wt/state/site"
cp "$tmp/desk.sqlite" "$wt/state/desk.sqlite"
rm -rf "$wt/state/site"
mkdir -p "$wt/state/site"
cp -a "$tmp/site"/. "$wt/state/site"/
cat > "$wt/state/README.md" <<'EOF'
رصيد ورقي بالـ USDT فقط. هذا الفرع يحفظ الرصيد والمراكز بين دورات GitHub Actions. لا مفاتيح ولا تداول حي.
EOF
git -C "$wt" add -f state
if git -C "$wt" diff --cached --quiet; then
  echo "state unchanged"
else
  git -C "$wt" -c user.email="${GIT_AUTHOR_EMAIL:-41898282+github-actions[bot]@users.noreply.github.com}" \
    -c user.name="${GIT_AUTHOR_NAME:-github-actions[bot]}" \
    commit -m "paper state $(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
git -C "$wt" push origin HEAD:state
