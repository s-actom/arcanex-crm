#!/usr/bin/env bash
# Which database a connection leads to, and what the .env cannot decide for good.
#
#   bash tests/shell/env-e-endereco-do-banco.test.sh
#
# Behind the pooler every project of a region has the same server, port and database. The kit
# compares addresses to know whether a restore that stopped halfway is about this database, so a
# project left out makes it refuse a good one.
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
KIT="$RAIZ/selfhost-kit/_common.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

FAILS=0
is() {  # is <description> <found> <expected>
  if [ "$2" = "$3" ]; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s: %s\n' "$1" "$2"; FAILS=$((FAILS + 1)); fi
}
kit() { (cd "$WORK" && env -i PATH="$PATH" HOME="$WORK" "$1" bash -c "set -euo pipefail; source '$KIT'; $2"); }

POOLER=aws-0-eu-west-1.pooler.supabase.com:5432/postgres
while IFS='|' read -r what url expected; do
  is "$what" "$(kit "SUPABASE_DB_URL=$url" endereco_do_banco)" "$expected"
done <<T
the project in the account|postgresql://postgres.abc:x@$POOLER|abc@$POOLER
the project in the options|postgresql://postgres:x@$POOLER?options=reference%3Dabc|abc@$POOLER
in the options, among others|postgresql://postgres:x@$POOLER?sslmode=require&options=-c%20a%3Db%20reference=abc&x=1|abc@$POOLER
in both, the account decides|postgresql://postgres.abc:x@$POOLER?options=reference%3Dzzz|abc@$POOLER
no project|postgresql://postgres:x@db.example.com/postgres?sslmode=require|db.example.com/postgres
T

printf 'ARCANEX_SEM_ARQUIVOS=1\nARCANEX_PODA_IMAGENS=0\n' > "$WORK/.env"
is "going on without the files of a copy is never a setting" \
  "$(kit A=1 'load_env .env; printf "%s %s" "${ARCANEX_SEM_ARQUIVOS:-off}" "$ARCANEX_PODA_IMAGENS"')" "off 0"
is "it is an answer given with the command" \
  "$(kit ARCANEX_SEM_ARQUIVOS=1 'load_env .env; printf %s "${ARCANEX_SEM_ARQUIVOS:-off}"')" 1

[ "$FAILS" -eq 0 ] || { echo "FALHOU: $FAILS"; exit 1; }
echo "OK"
