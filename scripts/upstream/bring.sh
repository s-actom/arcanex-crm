#!/usr/bin/env bash
# Merge one origin release into the checked-out branch, through the vendor history.
#
#   ORIGEM_COMMIT=<sha> BASE_ORIGEM=<sha> bring.sh <repo> <label>
#
# The vendor history is a chain of normalised origin releases that are ancestors of the
# product. Each release becomes the next link and is merged like any other branch, so git
# only shows what the origin really changed since the last one.
#
# Exit: 0 merged, nothing pending | 3 see .atualizacao/pendentes.tsv | other: failed
set -euo pipefail
export LC_ALL=C PYTHONDONTWRITEBYTECODE=1
fail() { printf 'bring.sh: %s\n' "$*" >&2; exit 1; }

[ $# -eq 2 ] || fail "usage: bring.sh <repo> <label> (whole releases only)"
cd -- "$1"
label=$2 base=${BASE_ORIGEM:?} new=${ORIGEM_COMMIT:?}
tool=scripts/upstream
counts=$tool/counts.json
pending=.atualizacao/pendentes.tsv
work=$(mktemp -d "${TMPDIR:-/tmp}/bring.XXXXXX")
trap 'rm -rf "$work"' EXIT
: >"$work/pending"

[ -z "$(git status --porcelain)" ] || fail "the working tree is not clean"
last=$(git log --topo-order -1 --format=%H --grep='^Upstream-Commit: ' HEAD)
[ -n "$last" ] || fail "no vendor commit among the ancestors of HEAD"
adopted=$(git show -s --format='%(trailers:key=Upstream-Commit,valueonly,separator=)' "$last")
[ "$adopted" = "$base" ] || fail "the last vendor commit is $adopted, not the adopted base $base"

link() { # <tree> <origin commit> <label>: next vendor commit, same id every time
  local when
  when=$(git show -s --format=%cI "$2")
  printf 'vendor: import upstream %s\n\nUpstream-Commit: %s\n' "$3" "$2" |
    GIT_AUTHOR_DATE=$when GIT_COMMITTER_DATE=$when git commit-tree "$1" -p "$last"
}

# 1. The adopted release must still normalise to the recorded tree. A different tool is
#    allowed to change it: the new form of the old release is then a link of its own.
git show "$last:$counts" >"$work/last.json"
rc=0
tree=$(python3 "$tool/normalize.py" . "$base" --expect "$work/last.json" 2>"$work/drift") || rc=$?
case $rc in 0 | 3) ;; *) cat "$work/drift" >&2; fail "the adopted release no longer normalises as recorded" ;; esac
git show "$tree:$counts" >"$work/base.json"
if [ "$tree" != "$(git rev-parse "$last^{tree}")" ]; then
  ! cmp -s "$work/last.json" "$work/base.json" || fail "same tool and counts, different tree"
  last=$(link "$tree" "$base" "$adopted (rules changed)")
fi

# 2. The new release, with the same rules.
rc=0
tree=$(python3 "$tool/normalize.py" . "$new" --expect "$work/base.json" 2>"$work/review") || rc=$?
case $rc in 0) ;; 3) cat "$work/review" >>"$work/pending" ;; *) cat "$work/review" >&2; fail "normalisation failed" ;; esac
commit=$(link "$tree" "$new" "$label")
echo "== rule counts and product-owned files that moved at the origin"
git diff --no-color -U0 "$last" "$commit" -- "$counts" | sed -n '/^[-+] /p'

# 3. An ordinary merge.
rc=0
git -c merge.renameLimit=30000 -c merge.arcanex-catalogue.driver="python3 $tool/merge_catalog.py %O %A %B" \
  merge --no-ff --no-commit "$commit" || rc=$?
[ -e "$(git rev-parse --git-path MERGE_HEAD)" ] || fail "the merge did not start (code $rc)"
# A file the product owns keeps the product's version. A release adopted before the file was listed
# still carries it in the vendor history, so the merge would delete it or ask a person about it.
python3 -c 'import json, sys; print(*json.load(open(sys.argv[1]))["owned"], sep="\n")' "$tool/manifest.json" >"$work/owned"
while IFS= read -r file; do
  if git cat-file -e "HEAD:$file" 2>/dev/null; then git checkout -q HEAD -- "$file"; fi
done <"$work/owned"
catalogue=extensoes/catalogo.json
if [ -n "$(git ls-files -u -- "$catalogue")" ]; then git checkout --theirs -- "$catalogue" && git add -- "$catalogue"; fi
git diff --name-only --diff-filter=U -z | while IFS= read -r -d '' file; do
  printf '%s\tmerge conflict: the product and the origin changed the same lines\n' "$file"
done >>"$work/pending"
if [ -s "$work/pending" ]; then
  # The markers are committed on purpose: nothing builds until a person resolves them.
  git diff --name-only --diff-filter=U -z | xargs -0 git add -A --
fi
python3 "$tool/refresh.py" | while IFS= read -r file; do git add -- "$file"; done
git commit -q -m "merge: upstream $label"
# A new sentence arrives without English and nothing here can see it: the dictionary is TypeScript.
echo "== list the sentences without English: pnpm tsx scripts/i18n/lotes-para-traduzir.ts --idioma en --tamanho 400 --saida <empty folder>"
echo "== pt-PT: run tests/unit/i18n-pt-pt-without-brazilian-terms; for new sentences put {id:{br,en}} in <dir>/lotes, {id:text} in <dir>/feitos, then: pnpm tsx scripts/i18n/juntar-pt-pt.ts --entrada <dir> -- <dir> must be a new, empty directory (old batches would undo later fixes)"

if [ -s "$work/pending" ]; then
  mkdir -p "$(dirname "$pending")"
  sort -u "$work/pending" >"$pending"
  cat "$pending"
  exit 3
fi
# Git joins two sides that add the same key or a new language without a conflict; only the compiler sees it.
echo "== merged without a conflict; now run: pnpm typecheck"
