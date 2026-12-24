#!/usr/bin/env bash
# The origin-release import (scripts/upstream) on a tiny synthetic origin.
#
#   bash tests/shell/upstream-bring.test.sh
#
# Proves: same input, same tree; a recorded count that no longer matches stops the run;
# the four known rebrand damages are not repeated; a fix with new origin-brand text
# arrives clean; a real conflict is handed to a person. No network, no Docker.
set -uo pipefail
unset $(git rev-parse --local-env-vars)

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 PYTHONDONTWRITEBYTECODE=1 TMPDIR="$WORK"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@localhost GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@localhost

FAILS=0
check() {  # check <description> <command...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
lacks() { ! grep -qiE "$1" "$2"; }

# The origin brand is spelled in two halves so this file never carries it.
d=Desk; l=desk; h=hostgator
KIT="$h-setup-kit"
P="$WORK/product"
git init -q -b main "$P"
cd "$P" || exit 1

# --- origin, release 1, on a branch without the product's history
git checkout -q --orphan origin
mkdir -p "$KIT" curso lib/ai/anonymize lib/agenda lib/i18n/traducoes lib/recados/__fixtures__ scripts supabase/migrations docs tests/shell
# Files the product later takes over, plus the two places that used to need a person.
printf 'Guia da origem.\n' > "$KIT/README.md"
printf 'assinado pela origem\n' > lib/recados/__fixtures__/assinado-de-teste.json
printf 'chave publica da origem\n' > lib/recados/__fixtures__/chave-publica-de-teste.txt
printf 'export const CHAVES_EMBUTIDAS: readonly ChaveDeRecados[] = [];\n' > lib/recados/chaves.ts
printf '{\n  "scripts": {\n    "test:shell": "bash tests/shell/a.test.sh && bash tests/shell/guard-hooks-atualizados.test.sh && bash tests/shell/b.test.sh"\n  }\n}\n' > package.json
for t in a b guard-hooks-atualizados; do printf 'true\n' > "tests/shell/$t.test.sh"; done
printf 'REPO_URL="https://github.com/acme-dev/%scommcrm.git"\nset_env_var "$app_env" APP_NAME %scommCRM\n' "$l" "$d" > "$KIT/install.sh"
printf 'export const KIT_HOST = "https://extensoes.%scomm.com.br/catalogo.json";\n' "$l" > "$KIT/extensao.sh"
printf '{"contributors":[{"login":"acme-dev","name":"Zenobio Quartzo"},{"login":"helper-one","name":"Helper One"}]}\n' > .all-contributorsrc
printf 'Obrigado @helper-two.\n' > CHANGELOG.md
printf 'export const NAMES = ["Zenobio", "Ana"];\n' > lib/ai/anonymize/pt-br-first-names.ts
printf 'REPO="${REPO:-SEU_USER/%scommCRM}"\nEMAIL="demo@%scomm.com.br"\nLOGIN="zenobio@empresa.test zenobio12"\n' "$d" "$l" > scripts/relogio.sh
printf 'export const TEXT = "Bem-vindo ao %scommCRM";\nexport const N = 1;\n\n\n\nexport const LAST = 1;\n' "$d" > lib/agenda/texto.ts
printf '{\n  "Olá": "Hello",\n  "Sair": "Leave"\n}\n' > lib/i18n/traducoes/en.json
printf -- "-- %scommCRM\nselect set_config('%scomm.actor_id', '', true);\n" "$d" "$l" > supabase/migrations/20260101000000_0001_a.sql
printf 'export const X = 1;\n' > curso/x.ts
git add -A && git commit -q -m one && one=$(git rev-parse HEAD)

# --- product: the normalised release 1 plus its own work
norm() { python3 "$RAIZ/scripts/upstream/normalize.py" "$P" "$@"; }
first=$(norm "$one"); again=$(norm "$one")
check "the same release gives the same tree twice" test "$first" = "$again"
# The release was adopted before the product took these files over, so its vendor tree carries them.
mkdir "$WORK/older" && cp "$RAIZ"/scripts/upstream/{normalize.py,manifest.json} "$WORK/older/"
python3 - "$WORK/older/manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
m["owned"] = [p for p in m["owned"] if p != "selfhost-kit/README.md" and not p.startswith("lib/recados/")]
json.dump(m, open(sys.argv[1], "w"))
PY
first=$(python3 "$WORK/older/normalize.py" "$P" "$one")
git branch -q vendor "$(printf 'vendor: import upstream one\n\nUpstream-Commit: %s\n' "$one" | git commit-tree "$first")"
git checkout -q -f main 2>/dev/null || git checkout -q -f -B main vendor
cp "$RAIZ"/scripts/upstream/{bring.sh,merge_catalog.py,refresh.py,normalize.py,manifest.json} scripts/upstream/
printf 'lib/i18n/traducoes/*.json merge=arcanex-catalogue\n' > .gitattributes
sed -i.bak 's/N = 1/N = 100/' lib/agenda/texto.ts && rm lib/agenda/texto.ts.bak
printf 'Our guide.\n' > selfhost-kit/README.md
printf 'signed by us\n' > lib/recados/__fixtures__/assinado-de-teste.json
printf '{\n  "Olá": "Hi",\n  "Sair": "Leave",\n  "Nosso": "Ours"\n}\n' > lib/i18n/traducoes/en.json
git add -A && git commit -q -m "product work"

echo "── the four known damages"
check "the list of first names is untouched" grep -q '"Zenobio", "Ana"' lib/ai/anonymize/pt-br-first-names.ts
check "the extension host stays one host" grep -q 'https://extensoes.arcanex.invalid/catalogo.json' selfhost-kit/extensao.sh
check "the repository placeholder has no space" grep -q 'SEU_USER/arcanex-crm}' scripts/relogio.sh
check "the test e-mail is still an e-mail" grep -q 'demo@example.com' scripts/relogio.sh
check "a fixture address on a reserved domain is untouched" grep -q '^LOGIN="zenobio@empresa.test zenobio12"$' scripts/relogio.sh
check "a product name with a space is quoted in shell" grep -q 'APP_NAME "Arcanex CRM"$' selfhost-kit/install.sh
check "an applied migration changes only its transaction key" \
  test "$(cat supabase/migrations/20260101000000_0001_a.sql)" = "-- ${d}commCRM
select set_config('arcanex.actor_id', '', true);"

echo "── counts"
git show "$again:scripts/upstream/counts.json" > "$WORK/now.json"
norm "$one" --expect "$WORK/now.json" > /dev/null 2>&1
check "the recorded counts match" test $? = 0
sed 's/"product": [0-9]*/"product": 99/' "$WORK/now.json" > "$WORK/wrong.json"
norm "$one" --expect "$WORK/wrong.json" > /dev/null 2> "$WORK/err"
check "a different count stops the run" test $? = 1
check "and names the rule" grep -q '^product' "$WORK/err"

release() {  # release <label> <sed on texto.ts>: next origin commit on top of release 1
  git checkout -q -f "$one" && sed -i.bak "$2" lib/agenda/texto.ts && rm lib/agenda/texto.ts.bak
  printf '{\n  "Olá": "Hello there",\n  "Novo": "New"\n}\n' > lib/i18n/traducoes/en.json
  printf 'Guia da origem, revisto.\n' > "$KIT/README.md"
  printf 'assinado de novo pela origem\n' > lib/recados/__fixtures__/assinado-de-teste.json
  printf 'export const CHAVES_EMBUTIDAS: readonly ChaveDeRecados[] = [\n  { id: "R1", papel: "uso", spki: "AAAA" },\n];\nexport const VERIFIES = 2;\n' > lib/recados/chaves.ts
  mkdir -p docs
  printf 'Bancada: `vps-%svoice`. Servico %svoice-agent.\n' "$l" "$l" > docs/voz.md
  printf 'true\n' > tests/shell/c.test.sh
  sed -i.bak 's#b.test.sh"#b.test.sh \&\& bash tests/shell/c.test.sh"#' package.json && rm package.json.bak
  git add -A && git commit -q -m "$1" && git rev-parse HEAD
  git checkout -q -f main
}
bring() {  # bring <label> <origin commit>
  git checkout -q -f -B "proposta/$1" main
  ORIGEM_COMMIT="$2" BASE_ORIGEM="$one" bash scripts/upstream/bring.sh "$P" "$1" > "$WORK/log" 2>&1
}

echo "── a release that merges cleanly"
two=$(release two "s/LAST = 1/LAST = \"Volte ao ${d}commCRM\"/")
bring two "$two"
check "exit 0" test $? = 0
check "the origin's change arrived without its brand" grep -q 'LAST = "Volte ao Arcanex CRM"' lib/agenda/texto.ts
check "the product's change survived" grep -q 'N = 100' lib/agenda/texto.ts
check "catalogue: ours on divergence, additions and removals from both sides" \
  test "$(tr -d ' \n' < lib/i18n/traducoes/en.json)" = '{"Olá":"Hi","Novo":"New","Nosso":"Ours"}'
check "the tree is clean" test -z "$(git status --porcelain)"
check "a file the product takes over keeps its version" test "$(cat selfhost-kit/README.md)" = "Our guide."
check "also when the origin changed it" test "$(cat lib/recados/__fixtures__/assinado-de-teste.json)" = "signed by us"
check "also when the product never changed it" \
  test "$(cat lib/recados/__fixtures__/chave-publica-de-teste.txt)" = "chave publica da origem"
check "no notice key of the origin is embedded" grep -q '^export const CHAVES_EMBUTIDAS: readonly ChaveDeRecados\[\] = \[\];$' lib/recados/chaves.ts
check "and the rest of that file still arrives" grep -q 'VERIFIES = 2' lib/recados/chaves.ts
check "the lowercase voice name is renamed" \
  test "$(cat docs/voz.md)" = 'Bancada: a test server. Servico arcanex-voice-agent.'
check "shell tests: pruned ones leave the chain, new and product ones are in it" \
  grep -q '"bash tests/shell/a.test.sh && bash tests/shell/b.test.sh && bash tests/shell/c.test.sh && bash tests/shell/nomes-legados-do-kit.test.sh && bash tests/shell/i18n-chaves.test.sh && bash tests/shell/upstream-bring.test.sh"' package.json
tip=$(git rev-parse HEAD^2)
bring two "$two"
check "the vendor commit is the same when run again" test "$(git rev-parse HEAD^2)" = "$tip"

echo "── a release that needs a person"
three=$(release three 's/N = 1;/N = 2;/')
bring three "$three"
check "exit 3" test $? = 3
check "the pending list names the file" grep -q '^lib/agenda/texto.ts	' .atualizacao/pendentes.tsv
rm -rf .atualizacao

echo "── a new spelling of the origin brand"
four=$(release four "s/LAST = 1/LAST = \"$l-comm\"/")
bring four "$four"
check "exit 3" test $? = 3
check "the pending list names the line" grep -q 'texto.ts	origin brand left on line' .atualizacao/pendentes.tsv

echo "── an origin address nobody has mapped"
five=$(release five "s#LAST = 1#LAST = \"https://new.${l}comm.com.br/v1 https://ghcr.io/stranger/${l}comm-agent\"#")
bring five "$five"
check "exit 3" test $? = 3
check "both addresses stay visible instead of being guessed" \
  grep -q "https://new.${l}comm.com.br/v1 https://ghcr.io/stranger/${l}comm-agent" lib/agenda/texto.ts
check "the pending list names the line" grep -q 'texto.ts	origin brand left on line' .atualizacao/pendentes.tsv

echo "── code that needs a file the product prunes"
six=$(release six 's#LAST = 1;#LAST = 1; import "@/curso/x";#')
bring six "$six"
check "exit 3" test $? = 3
check "the pending list names the import" \
  grep -q 'texto.ts	imports @/curso/x, which the manifest prunes' .atualizacao/pendentes.tsv

[ "$FAILS" = 0 ] && echo "all good" || { echo "$FAILS failure(s)"; tail -5 "$WORK/log"; exit 1; }
