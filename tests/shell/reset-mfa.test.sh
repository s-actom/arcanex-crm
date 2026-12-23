#!/usr/bin/env bash
# reset-mfa.sh says "removed" only when the database confirms that the factors and
# the sign-in sessions are gone. The SQL itself runs against a real database in
# tests/invariants/reset-mfa-kit-script.test.ts.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
FALHAS=0
passa() { printf '  ✓ %s\n' "$1"; }
falha() { printf '  ✗ %s\n' "$1"; FALHAS=$((FALHAS + 1)); }

cp "$ROOT/selfhost-kit/reset-mfa.sh" "$tmp/reset-mfa.sh"
cp "$ROOT/selfhost-kit/_i18n.sh" "$tmp/_i18n.sh"
# Only the transport is replaced: psql_run answers with what $RESPOSTA says.
cat > "$tmp/_common.sh" <<'STUB'
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_i18n.sh"
enter_project() { :; }
die() { echo "ERRO: $*"; exit 1; }
c_ylw() { echo "$*"; }; c_grn() { echo "$*"; }; step() { echo "== $*"; }
resposta_sim() { [ "$1" = s ]; }
psql_run() { printf '%s\n' "$@" > "$ARGS"; cat > "$SQL"; [ "${PSQL_RC:-0}" = 0 ] || return "$PSQL_RC"; printf '%s\n' "$RESPOSTA"; }
STUB

correr() { # correr <resposta: contas|fatores que restam|sessões que restam> [rc do psql]
  saida="$(printf 's\n' | ARGS="$tmp/args" SQL="$tmp/sql" RESPOSTA="$1" PSQL_RC="${2:-0}" bash "$tmp/reset-mfa.sh" "Dono@Empresa.example" 2>&1)"
  rc=$?
}
afirmou_remocao() { grep -q '✓' <<<"$saida"; }

correr '1|0|0'
{ [ "$rc" = 0 ] && afirmou_remocao; } && passa "tudo saiu: sucesso" || falha "tudo saiu: esperava sucesso (rc=$rc: $saida)"
correr '0|0|0'
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "conta inexistente: erro" || falha "conta inexistente: disse sucesso (rc=$rc)"
correr '1|1|0'
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "fator ficou: erro" || falha "fator ficou: disse sucesso (rc=$rc)"
correr '1|0|2'
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "sessão ficou: erro" || falha "sessão ficou: disse sucesso (rc=$rc)"
correr '1|0|0' 3
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "base recusou: erro" || falha "base recusou: disse sucesso (rc=$rc)"
correr ''
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "base sem resposta: erro" || falha "base sem resposta: disse sucesso (rc=$rc)"

correr '1|0|0'
grep -qi 'dono@empresa' "$tmp/sql" && falha "o e-mail entrou no texto do SQL" || passa "o e-mail não entra no texto do SQL"
grep -qF 'Dono@Empresa.example' "$tmp/args" && passa "o e-mail vai como variável do psql" || falha "o e-mail não foi como variável do psql"

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo "ok"
