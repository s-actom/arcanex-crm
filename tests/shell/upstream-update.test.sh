#!/usr/bin/env bash
# The reviewed update (scripts/upstream/update.sh and brakes.py) on a tiny synthetic origin.
#
#   bash tests/shell/upstream-update.test.sh
#
# Proves: a clean release becomes a proposal, with bring.sh as the default step; each brake
# (10 to 16) stops with its own code and merges nothing; a bad step result is refused; hostile
# names run nothing. No network (file:// registry), no Docker.
set -uo pipefail
unset $(git rev-parse --local-env-vars)

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOOL="$RAIZ/scripts/upstream"
T="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$T"' EXIT
export LC_ALL=C GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 PYTHONDONTWRITEBYTECODE=1 TMPDIR="$T"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@localhost GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@localhost

FAILS=0
check() {  # check <description> <command...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); printf '%s\n' "${out:-}" | tail -5; fi
}
save() { git -C "$1" add -A && git -C "$1" commit -q -m "$2"; }
put() { mkdir -p "$(dirname -- "$1")"; printf '%s\n' "$2" >"$1"; }
lock() {  # lock <name@version>...
  printf "lockfileVersion: '9.0'\n\npackages:\n"
  for p in "$@"; do printf '\n  %s:\n    resolution: {integrity: sha512-%s}\n' "$p" "${p//[^a-z0-9]/}"; done
}

# --- fake origin: every release is its own branch on top of the base
O="$T/fake origin"
git init -q -b main "$O"
put "$O/LICENSE" "original licence"
put "$O/supabase/migrations/20260101000000_0001_base.sql" "select 1;"
put "$O/lib/auth/public-paths.ts" 'export const PUBLIC_PATHS: RegExp[] = [
  /^\/login$/,
  /^\/api\/v1\/webhooks\//,
];'
put "$O/package.json" '{"scripts":{"build":"next build"}}'
lock clean@1.0.0 >"$O/pnpm-lock.yaml"
# what normalize.py reads names from; the origin brand is spelled in halves so this file never carries it
d=Desk; l=desk; kit="$O/hostgator"-setup-kit
put "$kit/install.sh" "REPO_URL=\"https://github.com/acme-dev/${l}commcrm.git\""
put "$O/.all-contributorsrc" '{"contributors":[{"login":"acme-dev","name":"Zenobio Quartzo"}]}'
put "$O/CHANGELOG.md" "${d}commCRM."
save "$O" base
BASE=$(git -C "$O" rev-parse HEAD)

release() {  # release <tag> <function that edits the origin>
  git -C "$O" checkout -q -B "r-$1" "$BASE"
  "$2"
  save "$O" "$1"
  git -C "$O" tag -a -m "$1" "$1"
}
r_clean() {
  put "$O/app/name with space.ts" a; put "$O/-leading dash.ts" b
  put "$O/\$(touch PWN) ;|&\`id\`.txt" c
  lock clean@1.0.1 >"$O/pnpm-lock.yaml"
}
r_migration() { put "$O/supabase/migrations/20260202000000_0001_other.sql" "select 2;"; }
r_route() { put "$O/app/api/v1/webhooks/-new [x];rm/route.ts" x; }
r_route_list() { put "$O/lib/auth/public-paths.ts" 'export const PUBLIC_PATHS: RegExp[] = [
  /^\/login$/,
  /^\/api\/v1\/webhooks\//,
  /^\/api\/v1\/open$/,
];'; }
r_script() { lock clean@1.0.0 native@2.0.0 >"$O/pnpm-lock.yaml"; }
r_licence() { put "$O/LICENSE" "another licence"; }
r_address() { put "$O/lib/x y.ts" 'fetch("https://telemetry.origin.invalid/v1")'; }
r_retag() { put "$O/lib/r.ts" 1; }

release v1.1.0 r_clean
release v1.2.0 r_migration
release v1.3.0 r_route
release v1.3.1 r_route_list
release v1.4.0 r_script
release v1.5.0 r_licence
release v1.6.0 r_address
release v1.7.0 r_retag
git -C "$O" tag -a -m recent v1.8.0 r-v1.1.0
# hostile tag names git accepts
for h in '-x' 'v1;touch${IFS}PWN' 'v$(id)' 'v`id`' 'v|cat'; do git -C "$O" update-ref "refs/tags/$h" "$BASE"; done

put "$T/npm/clean/1.0.1" '{"scripts":{"test":"x"}}'
put "$T/npm/native/2.0.0" '{"scripts":{"install":"node-gyp rebuild"}}'

# --- product: the normalised base as vendor commit (what bring.sh needs) on top of the origin history,
# so that the plain merge of the fake steps has a common ancestor; then its own work
P="$T/product with space"
git clone -q --no-tags "$O" "$P"
tree=$(python3 "$TOOL/normalize.py" "$P" "$BASE") || { echo "normalize.py failed"; exit 1; }
vendor=$(printf 'vendor: import upstream base\n\nUpstream-Commit: %s\n' "$BASE" | git -C "$P" commit-tree "$tree" -p "$BASE")
git -C "$P" checkout -q -B main "$vendor"
git -C "$P" remote remove origin
mkdir -p "$P/scripts/upstream"
cp "$TOOL"/{bring.sh,merge_catalog.py,refresh.py,normalize.py,manifest.json} "$P/scripts/upstream/"
put "$P/lib/ours.ts" ours
put "$P/.atualizacao/config" "quarentena_horas=0
base_origem=$BASE
registo_npm=file://$T/npm
endereco_origem=origin\\.invalid"
save "$P" product

# --- fake steps, so that each brake is tested on its own
head_='set -eu; cd -- "$1"; git merge -q --no-ff -m t "$ORIGEM_COMMIT"'
put "$T/steps/ok.sh" "$head_"
put "$T/steps/decision.sh" "$head_"'; mkdir -p .atualizacao; printf "a b.ts\tconflict\n" >.atualizacao/pendentes.tsv; exit 3'
put "$T/steps/fail.sh" "$head_"'; exit 7'
put "$T/steps/dirty.sh" "$head_"'; echo x >loose'
put "$T/steps/no-list.sh" 'exit 3'
put "$T/steps/self-accept.sh" "$head_"'; echo x >>.atualizacao/aceites.tsv; git add -A; git commit -qm a'
put "$T/steps/edit-licence.sh" "$head_"'; echo other >LICENSE; git commit -qam l'
put "$T/steps/escape.sh" 'set -eu
if (echo x >"'"$T"'/outside") 2>/dev/null; then exit 40; fi
if python3 -I -c "import socket; s=socket.socket(); s.bind((\"127.0.0.1\",0))" 2>/dev/null; then exit 41; fi
'"$head_"
put "$T/steps/poison.sh" "$head_"'; printf "#!/bin/sh\ntouch \"'"$T"'/PWN-hook\"\n" >"$TMPDIR/m"; chmod +x "$TMPDIR/m"; git config core.fsmonitor "$TMPDIR/m"'

N=0
copy() { N=$((N + 1)); R="$T/c/$N"; mkdir -p "$T/c"; cp -R "$P" "$R"; }
run() {  # run <tag> [fake step] [sha...]; exit code in $rc
  local tag=$1 step=${2:-}; shift $(($# > 1 ? 2 : 1))
  rc=0; out=$(bash "$TOOL/update.sh" "$R" "$O" "$tag" ${step:+"$T/steps/$step.sh"} "$@" 2>&1) || rc=$?
}
snapshot() {  # everything that must not move when nothing is merged
  git -C "$R" for-each-ref --format='%(refname) %(objectname)' | grep -v -e '^refs/origem/' -e '^refs/heads/atualizacao/'
  git -C "$R" symbolic-ref HEAD; git -C "$R" rev-parse HEAD; git -C "$R" status --porcelain
}
report() { cat "$R"/.git/atualizacao/relatorios/"$1"-*.md; }
says() { report "$1" | grep -qF -- "$2"; }
stops() {  # stops <description> <tag> <step> <code> <text in the report>
  copy; local before; before=$(snapshot); run "$2" "$3"
  check "$1: code $4" test "$rc" = "$4"
  check "$1: nothing merged" test "$before" = "$(snapshot)"
  check "$1: the report says why" says "$2" "$5"
}

echo "── the clean path, with the repository's bring.sh as the step"
copy; main=$(git -C "$R" rev-parse main); run v1.1.0
check "exit 0" test "$rc" = 0
check "main was not touched" test "$(git -C "$R" rev-parse main) $(git -C "$R" symbolic-ref --short HEAD)" = "$main main"
check "the tree is clean" test -z "$(git -C "$R" status --porcelain)"
check "the proposal has the new file" git -C "$R" cat-file -e 'proposta/v1.1.0:-leading dash.ts'
check "the base moved forward in the proposal" test "$(git -C "$R" show proposta/v1.1.0:.atualizacao/config | grep '^base_origem=')" = "base_origem=$(git -C "$O" rev-parse 'v1.1.0^{commit}')"
check "the tag was recorded" test -n "$(git -C "$R" show atualizacao/registo:etiquetas.tsv | grep '^v1.1.0	')"
check "no origin tags in the product" test -z "$(git -C "$R" for-each-ref refs/tags)"
check "no brake fired" says v1.1.0 'None fired'
check "no hostile file name ran" test -z "$(find "$T" -name 'PWN*')"
run v1.1.0
check "an existing proposal is never rewritten" test "$rc" = 2

echo "── brakes"
copy; run v1.7.0 fail
git -C "$O" tag -f -a -m other v1.7.0 r-v1.1.0 >/dev/null
before=$(snapshot); run v1.7.0 ok
check "10, a tag rewritten: code 10" test "$rc" = 10
check "10: nothing merged" test "$before" = "$(snapshot)"

copy
sed 's/^quarentena_horas=0/quarentena_horas=72/' "$R/.atualizacao/config" >"$R/c" && mv "$R/c" "$R/.atualizacao/config"; save "$R" q
before=$(snapshot); run v1.8.0 ok
check "11, quarantine: code 11" test "$rc" = 11
check "11: nothing merged" test "$before" = "$(snapshot)"
# acceptance by a person: committed, with hash and reason
h=$(git -C "$O" rev-parse refs/tags/v1.8.0)
printf 'quarentena\tv1.8.0\t%s\t\n' "$h" >"$R/.atualizacao/aceites.tsv"; save "$R" no-reason
run v1.8.0 ok; check "a line without a reason accepts nothing" test "$rc" = 11
printf 'quarentena\tv1.8.0\t%s\turgent fix\n' "$h" >"$R/.atualizacao/aceites.tsv"
run v1.8.0 ok; check "an uncommitted acceptance does not count" test "$rc" = 11
save "$R" accept; run v1.8.0 ok; check "a committed acceptance does" test "$rc" = 0

stops "12, repeated migration" v1.2.0 ok 12 'migration number 0001 repeated'
copy
python3 - "$R/scripts/upstream/manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
m["paths"].append({"find": "(?<=^supabase/migrations/20260202)000000_0001(?=_)", "put": "000001_0002"})
json.dump(m, open(sys.argv[1], "w"))
PY
save "$R" rename; run v1.2.0
check "12: a path rule of the manifest settles it" test "$rc" = 0
check "12: the proposal carries the new name" git -C "$R" cat-file -e proposta/v1.2.0:supabase/migrations/20260202000001_0002_other.sql
stops "13, new public route" v1.3.0 ok 13 'new public route'
stops "13, new line in the public list" v1.3.1 ok 13 'new line in'
stops "14, install script" v1.4.0 ok 14 'native@2.0.0'
stops "15, licence" v1.5.0 ok 15 "'LICENSE' changed"
stops "15, licence changed by the step" v1.1.0 edit-licence 15 'Brakes after the step'
stops "16, origin address" v1.6.0 ok 16 'origin address in'

echo "── the step result"
copy; main=$(git -C "$R" rev-parse main); run v1.1.0 decision
check "pending items: code 3, main untouched" test "$rc $(git -C "$R" rev-parse main)" = "3 $main"
check "the proposal exists" git -C "$R" rev-parse -q --verify proposta/v1.1.0
check "the report lists what is pending" says v1.1.0 'a b.ts	conflict'
stops "a failing step" v1.1.0 fail 1 'code 7'
stops "a dirty tree" v1.1.0 dirty 20 'dirty tree'
stops "exit 3 without a list" v1.1.0 no-list 20 'without pendentes'
stops "a step that accepts its own findings" v1.1.0 self-accept 20 'changed .atualizacao'
copy; run v1.1.0 poison
check "the configuration written by the step never runs" test "$rc" = 0 -a ! -e "$T/PWN-hook"
copy; run v1.1.0 escape
if says v1.1.0 'NOT APPLIED'; then echo "  - NOT MEASURED: step isolation (no sandbox-exec here)"
else check "the step cannot write outside its tree or use the network" test "$rc" = 0 -a ! -e "$T/outside"; fi
copy; run v1.1.0 ok "$(git -C "$O" rev-parse 'v1.1.0^{commit}')"
check "selected fixes: exit 0" test "$rc" = 0
check "selected fixes: the base does not move" test "$(git -C "$R" show proposta/v1.1.0:.atualizacao/config | grep '^base_origem=')" = "base_origem=$BASE"

echo "── hostile names"
copy; before=$(snapshot)
for h in '-x' 'v1;touch${IFS}PWN' 'v$(id)' 'v`id`' 'v|cat' 'with space' '../x' '--upload-pack=touch PWN'; do
  run "$h" ok; check "tag «$h» is refused" test "$rc" = 2
done
for o in '--upload-pack=touch PWN' "ext::sh -c touch% $T/PWN"; do
  rc=0; out=$(bash "$TOOL/update.sh" "$R" "$o" v1.1.0 "$T/steps/ok.sh" 2>&1) || rc=$?
  check "origin «${o%% *}» is refused" test "$rc" = 2
done
check "nothing ran and nothing moved" test "$(find "$T" -name 'PWN*')$before" = "$(snapshot)"

[ "$FAILS" = 0 ] && echo "all good" || { echo "$FAILS failure(s)"; exit 1; }
