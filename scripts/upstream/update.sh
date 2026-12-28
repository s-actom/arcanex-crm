#!/usr/bin/env bash
# Reviewed update to a new origin release. Nothing is ever merged into the current or the
# main branch: the most this does is create proposta/<tag>.
#
#   update.sh <product-repo> <origin-git> <tag> [step.sh [sha...]]
#
# Without step.sh, the step is scripts/upstream/bring.sh as committed in the product.
#
# Exit: 0 clean proposal | 3 human decision | 10-16 brake | 20 invalid step result
#       1 step failed | 2 usage, configuration or internal error
set -euo pipefail

HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REGISTRY_BRANCH=atualizacao/registo
DEFAULT_QUARANTINE=0
SAFE_NAME='^[A-Za-z0-9][A-Za-z0-9._+-]*$'
export LC_ALL=C PYTHONDONTWRITEBYTECODE=1
export GIT_ALLOW_PROTOCOL=file:https:ssh GIT_TERMINAL_PROMPT=0
export GIT_AUTHOR_NAME=updater GIT_AUTHOR_EMAIL=updater@localhost
export GIT_COMMITTER_NAME=updater GIT_COMMITTER_EMAIL=updater@localhost
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY

die() { printf 'ERROR: %s\n' "$*" >&2; exit 2; }
g() { git -C "$REPO" -c core.hooksPath=/dev/null "$@"; }

[ $# -ge 3 ] || die "usage: update.sh <repo> <origin> <tag> [step.sh [sha...]]"
REPO=$(cd -- "$1" && pwd) || die "no such repository"
ORIGIN=$2 TAG=$3 STEP=${4:-}
shift $(($# > 3 ? 4 : 3))
case $ORIGIN in -*) die "the origin cannot start with '-'" ;; esac
[[ $TAG =~ $SAFE_NAME ]] || die "tag name refused"
g check-ref-format "refs/tags/$TAG" || die "invalid tag name"
if [ -n "$STEP" ]; then
  [ -f "$STEP" ] || die "no such step"
  STEP=$(cd -- "$(dirname -- "$STEP")" && pwd)/$(basename -- "$STEP")
fi
for h in "$@"; do [[ $h =~ ^[0-9a-f]{7,40}$ ]] || die "an extra argument can only be a hash (there are no options)"; done

BRANCH=proposta/$TAG
PRODUCT=$(g rev-parse --verify 'HEAD^{commit}')
CURRENT=$(g symbolic-ref -q --short HEAD || true)
[ "$CURRENT" != "$REGISTRY_BRANCH" ] || die "the registry branch cannot be the current branch"
! g show-ref -q --verify "refs/heads/$BRANCH" || die "branch $BRANCH already exists; review or delete it first"
[ -n "$STEP" ] || g cat-file -e "$PRODUCT:scripts/upstream/bring.sh" 2>/dev/null || die "no scripts/upstream/bring.sh committed in HEAD"

STATE=$(g rev-parse --absolute-git-dir)/atualizacao
mkdir -p "$STATE/relatorios"
mkdir "$STATE/trava" 2>/dev/null || die "another update is running ($STATE/trava)"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/update.XXXXXX")
TMP=$(cd -- "$TMP" && pwd -P)
trap 'rm -rf "$TMP"; rmdir "$STATE/trava"' EXIT

REPORT=$STATE/relatorios/$TAG-$(date -u +%Y%m%dT%H%M%SZ)-$$.md
finish() { # <code> <verdict>
  printf '\n## Result\n\n%s (code %s).\n\nThe current and the main branch were not changed.\n' "$2" "$1" >>"$REPORT"
  printf 'report: %s\n%s\n' "$REPORT" "$2"
  exit "$1"
}

# --- configuration: only what is committed in the product's HEAD ---
g show "$PRODUCT:.atualizacao/config" >"$TMP/config" 2>/dev/null || die ".atualizacao/config is not committed in HEAD"
g show "$PRODUCT:.atualizacao/aceites.tsv" >"$TMP/accepted.tsv" 2>/dev/null || : >"$TMP/accepted.tsv"
cfg() { sed -n "s/^$1=//p" "$TMP/config"; }
HOURS=$(cfg quarentena_horas); HOURS=${HOURS:-$DEFAULT_QUARANTINE}
[[ $HOURS =~ ^[0-9]+$ ]] || die "quarentena_horas must be an integer"
[ -n "$(cfg endereco_origem)" ] || die "the config has no endereco_origem=<expression>"
NPM_REGISTRY=$(cfg registo_npm); NPM_REGISTRY=${NPM_REGISTRY:-https://registry.npmjs.org}

# --- fetch: the tag list, the versioned registry, and only the requested tag into refs/origem/ ---
g ls-remote --tags -- "$ORIGIN" >"$TMP/remote" || die "could not list the origin"
awk -F'\t' '
  { ref = $2; peeled = sub(/\^\{\}$/, "", ref); sub(/^refs\/tags\//, "", ref)
    if (ref !~ /^[A-Za-z0-9][A-Za-z0-9._+-]*$/) next
    if (peeled) commit[ref] = $1; else obj[ref] = $1 }
  END { for (t in obj) print t "\t" obj[t] "\t" (t in commit ? commit[t] : obj[t]) }
' "$TMP/remote" | sort >"$TMP/current"
OBJECT=$(awk -F'\t' -v t="$TAG" '$1 == t { print $2 }' "$TMP/current")
[ -n "$OBJECT" ] || die "the tag does not exist at the origin"

PREVIOUS=$(g rev-parse -q --verify "refs/heads/$REGISTRY_BRANCH" || true)
: >"$TMP/registry"
if [ -n "$PREVIOUS" ]; then
  g show "$PREVIOUS:etiquetas.tsv" >"$TMP/registry" || die "the tag registry cannot be read"
fi
NOW=$(date +%s)
awk -F'\t' -v now="$NOW" '
  FILENAME == ARGV[1] { seen[$1 FS $2] = 1; print; next }
  !(($1 FS $2) in seen) { print $1 FS $2 FS $3 FS now }
' "$TMP/registry" "$TMP/current" >"$TMP/registry.new"
if ! cmp -s "$TMP/registry" "$TMP/registry.new"; then
  blob=$(g hash-object -w --no-filters "$TMP/registry.new")
  tree=$(printf '100644 blob %s\tetiquetas.tsv\n' "$blob" | g mktree)
  next=$(g commit-tree "$tree" ${PREVIOUS:+-p "$PREVIOUS"} -m "registry of tags seen")
  g update-ref "refs/heads/$REGISTRY_BRANCH" "$next" "${PREVIOUS:-0000000000000000000000000000000000000000}"
fi

REF=refs/origem/tags/$TAG
g -c fetch.fsckObjects=true fetch -q --no-tags --no-recurse-submodules --no-write-fetch-head --refmap= \
  -- "$ORIGIN" "+refs/tags/$TAG:$REF" || die "the fetch failed"
[ "$(g rev-parse "$REF")" = "$OBJECT" ] || die "the tag changed during the fetch"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
TARGET=$(g rev-parse --verify "$REF^{commit}")
DATE=$(g for-each-ref --format='%(creatordate:unix)' "$REF")

ORIGIN_BASE=$(cfg base_origem)
if [ -n "$ORIGIN_BASE" ]; then
  [[ $ORIGIN_BASE =~ ^[0-9a-f]{7,40}$ ]] || die "base_origem must be a hash"
  ORIGIN_BASE=$(g rev-parse --verify "$ORIGIN_BASE^{commit}") || die "unknown base_origem"
else
  ORIGIN_BASE=$(g merge-base "$PRODUCT" "$TARGET") || die "no common history: set base_origem in the config"
fi
HASHES=()
for h in "$@"; do
  c=$(g rev-parse --verify "$h^{commit}") || die "unknown hash: $h"
  g merge-base --is-ancestor "$c" "$TARGET" || die "hash $h does not belong to the tag"
  HASHES+=("$c")
done

{
  printf '# Reviewed update: %s\n\n' "$TAG"
  printf -- '- Date (UTC): %s\n- Origin commit: `%s`\n' "$(date -u +%FT%TZ)" "$TARGET"
  printf -- '- Adopted origin base: `%s`\n- Product starting point: `%s`\n' "$ORIGIN_BASE" "$PRODUCT"
  printf -- '- Quarantine: %s h\n- Fixes requested: %s\n' "$HOURS" "${#HASHES[@]}"
} >"$REPORT"

brakes() { # pre|post <repo> [result]
  RESULT=${3:-} REPO_A=$2 ORIGIN_BASE=$ORIGIN_BASE TARGET=$TARGET PRODUCT=$PRODUCT TAG=$TAG \
  NOW=$NOW DATE=$DATE HOURS=$HOURS NPM_REGISTRY=$NPM_REGISTRY REPORT=$REPORT TMPD=$TMP \
  python3 -I - ${HASHES[@]+"${HASHES[@]}"} <<'PY'
import json, os, sys
e = os.environ
t = e["TMPD"]
read = lambda n: open(f"{t}/{n}", encoding="utf-8", errors="replace").read().split("\n")
json.dump({"repo": e["REPO_A"], "product": e["PRODUCT"], "origin_base": e["ORIGIN_BASE"],
           "target": e["TARGET"], "result": e["RESULT"], "tag": e["TAG"],
           "now": int(e["NOW"]), "tag_date": int(e["DATE"] or 0),
           "quarantine_hours": int(e["HOURS"]), "npm_registry": e["NPM_REGISTRY"],
           "hashes": sys.argv[1:], "report": e["REPORT"], "registry": f"{t}/registry.new",
           "accepted_file": f"{t}/accepted.tsv",
           "current": [l.split("\t")[:2] for l in read("current") if l],
           "addresses": [l.split("=", 1)[1] for l in read("config") if l.startswith("endereco_origem=") and l.split("=", 1)[1]]},
          open(f"{t}/request.json", "w"))
PY
  python3 -I "$HERE/brakes.py" "$1" "$TMP/request.json"
}

code=0; brakes pre "$REPO" || code=$?
[ "$code" -eq 0 ] || finish "$code" "Stopped before the step; nothing was merged"

# --- disposable clone: the step has no access to the product's branches ---
W=$TMP/tree
# --shared: reads the product's objects without copying them or being able to change them through a hard link.
git clone -q --shared --no-checkout -- "$REPO" "$W"
w() { git -C "$W" -c core.hooksPath=/dev/null "$@"; }
w fetch -q --no-tags -- "$REPO" "+refs/origem/tags/*:refs/origem/tags/*"
w checkout -q -b "$BRANCH" "$PRODUCT" --
w remote set-url origin /dev/null
printf '/.atualizacao/pendentes.tsv\n' >>"$W/.git/info/exclude"
mkdir -p "$TMP/home" "$TMP/tmp"
[ -n "$STEP" ] || STEP=$W/scripts/upstream/bring.sh

SANDBOX=()
printf '%s\n' '(version 1)' '(allow default)' '(deny network*)' '(deny file-write*)' \
  '(allow file-write* (subpath (param "TREE")) (subpath (param "TEMP")) (subpath (param "HOMEDIR")) (regex #"^/dev/"))' >"$TMP/profile.sb"
if command -v sandbox-exec >/dev/null && sandbox-exec -D TREE="$W" -D TEMP="$TMP/tmp" -D HOMEDIR="$TMP/home" -f "$TMP/profile.sb" /usr/bin/true 2>/dev/null; then
  SANDBOX=(sandbox-exec -D "TREE=$W" -D "TEMP=$TMP/tmp" -D "HOMEDIR=$TMP/home" -f "$TMP/profile.sb")
  printf -- '- Step isolation: no network and no writes outside the tree (sandbox-exec)\n' >>"$REPORT"
else
  printf -- '- Step isolation: **NOT APPLIED** (no sandbox-exec): network and writes were not blocked\n' >>"$REPORT"
fi

step=0
(cd -- "$W" && ${SANDBOX[@]+"${SANDBOX[@]}"} env -i PATH="$PATH" HOME="$TMP/home" TMPDIR="$TMP/tmp" LANG=en_US.UTF-8 \
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
  GIT_AUTHOR_NAME=updater GIT_AUTHOR_EMAIL=updater@localhost \
  GIT_COMMITTER_NAME=updater GIT_COMMITTER_EMAIL=updater@localhost \
  ORIGEM_COMMIT="$TARGET" ORIGEM_REF="$REF" BASE_ORIGEM="$ORIGIN_BASE" PRODUTO_COMMIT="$PRODUCT" \
  bash "$STEP" "$W" "$TAG" ${HASHES[@]+"${HASHES[@]}"}) >"${REPORT%.md}.passo.log" 2>&1 || step=$?
printf -- '- Step: code %s (log in `%s`)\n' "$step" "${REPORT%.md}.passo.log" >>"$REPORT"

case $step in 0|3) ;; *) finish 1 "The step failed; nothing was merged" ;; esac
invalid() { finish 20 "Invalid step result ($1); nothing was merged"; }
# The step wrote the clone's configuration: the commands below do not trust it.
[ -d "$W/.git" ] && [ ! -L "$W/.git" ] || invalid "the clone's repository was replaced"
rm -rf "$W/.git/config" "$W/.git/commondir" "$W/.git/hooks" "$W/.git/info/attributes"
printf '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tlogallrefupdates = true\n' >"$W/.git/config"
[ "$(w symbolic-ref -q --short HEAD || true)" = "$BRANCH" ] || invalid "it changed branch"
RESULT=$(w rev-parse --verify 'HEAD^{commit}')
w merge-base --is-ancestor "$PRODUCT" "$RESULT" || invalid "it rewrote history"
[ -z "$(w log --format=%H "$PRODUCT..$RESULT" --not "$TARGET" -- .atualizacao)" ] &&
  w diff --quiet "$PRODUCT" "$RESULT" -- .atualizacao || invalid "it changed .atualizacao/"
P=$W/.atualizacao/pendentes.tsv
if [ "$step" -eq 3 ]; then
  [ ! -L "$W/.atualizacao" ] && [ -f "$P" ] && [ ! -L "$P" ] && [ -s "$P" ] || invalid "it exited 3 without pendentes.tsv"
  { printf '\n## Pending for a person\n\n'; head -n 500 "$P" | tr -d '\000-\010\013-\037' | sed 's/^/    /'; } >>"$REPORT"
else
  [ ! -e "$P" ] || invalid "it exited 0 with pending items"
  [ "$RESULT" != "$PRODUCT" ] || invalid "it exited 0 without commits"
  [ -z "$(w status --porcelain)" ] || invalid "it exited 0 with a dirty tree"
fi

code=0; brakes post "$W" "$RESULT" || code=$?
[ "$code" -eq 0 ] || finish "$code" "Stopped after the step; nothing was merged"
[ "$RESULT" != "$PRODUCT" ] || finish 3 "A person has to decide; the step left no commits"

# Complete and clean import: the proposal carries the new base, which only counts once a person merges it.
if [ "$step" -eq 0 ] && [ ${#HASHES[@]} -eq 0 ]; then
  w reset -q --hard "$RESULT"
  [ ! -L "$W/.atualizacao" ] || invalid ".atualizacao is a symbolic link"
  mkdir -p "$W/.atualizacao"
  rm -f "$W/.atualizacao/config.new"
  { grep -v '^base_origem=' "$TMP/config" || true; printf 'base_origem=%s\n' "$TARGET"; } >"$W/.atualizacao/config.new"
  mv -f "$W/.atualizacao/config.new" "$W/.atualizacao/config"
  w add -f -- .atualizacao/config
  w commit -q -m "update: origin base at $TAG"
fi
g -c fetch.fsckObjects=true fetch -q --no-tags --no-write-fetch-head --refmap= -- "$W" "refs/heads/$BRANCH:refs/heads/$BRANCH"
{
  printf '\n## What changed\n\nBranch: `%s`\n\n```\n' "$BRANCH"
  g -c core.quotePath=true diff --stat=100 "$PRODUCT" "refs/heads/$BRANCH" | tail -n 40 | tr '`' "'"
  printf '```\n\nNot checked here: types, tests, build, database and review of the content.\n'
} >>"$REPORT"
[ "$step" -eq 0 ] || finish 3 "Proposal created, but a person has to decide"
finish 0 "Clean proposal created in $BRANCH; a person still has to review it"
