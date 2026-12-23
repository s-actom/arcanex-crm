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
psql_run() {
  printf '%s\n' "$@" > "$ARGS"; cat > "$SQL"
  if grep -q '^delete' "$SQL"; then cp "$SQL" "$APAGOU"; return "${APAGAR_RC:-0}"; fi
  [ "${PSQL_RC:-0}" = 0 ] || return "$PSQL_RC"; printf '%s\n' "$RESPOSTA"
}
STUB

correr() { # correr <resposta: contas|fatores que restam|sessões que restam> [rc da conferência] [rc da remoção]
  saida="$(printf 's\n' | ARGS="$tmp/args" SQL="$tmp/sql" APAGOU="$tmp/apagou" APAGAR_RC="${3:-0}" RESPOSTA="$1" PSQL_RC="${2:-0}" bash "$tmp/reset-mfa.sh" "Dono@Empresa.example" 2>&1)"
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
correr '1|1|1' 0 3
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "base recusou: erro" || falha "base recusou: disse sucesso (rc=$rc)"
correr '1|0|0' 3
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "conferência falhou: erro" || falha "conferência falhou: disse sucesso (rc=$rc)"
{ grep -qi 'não dá para afirmar' <<<"$saida" && ! grep -q 'CONTINUA como estava' <<<"$saida"; } \
  && passa "conferência falhou: não afirma que ficou como estava" || falha "conferência falhou: afirmou o que não sabe: $saida"
correr '1|0|0' 0 3
{ [ "$rc" = 0 ] && afirmou_remocao; } && passa "erro depois do commit, conferência limpa: sucesso" || falha "erro depois do commit com tudo removido (rc=$rc: $saida)"
correr ''
{ [ "$rc" != 0 ] && ! afirmou_remocao; } && passa "base sem resposta: erro" || falha "base sem resposta: disse sucesso (rc=$rc)"

correr '1|0|0'
grep -qi 'dono@empresa' "$tmp/sql" && falha "o e-mail entrou no texto do SQL" || passa "o e-mail não entra no texto do SQL"
grep -q 'select public.fn_end_user_sessions(id) from auth.users ' "$tmp/apagou" && passa "encerra as sessões e o acesso já emitido" || falha "não encerra as sessões"
for tabela in public.push_subscriptions public.mfa_trusted_devices auth.mfa_factors; do
  grep -q "delete from $tabela " "$tmp/apagou" && passa "apaga $tabela" || falha "não apaga $tabela"
done
grep -qF 'Dono@Empresa.example' "$tmp/args" && passa "o e-mail vai como variável do psql" || falha "o e-mail não foi como variável do psql"

# The sessions end with the access already issued, in the same transaction as the rest.
awk '/^begin;/{d=1} /^commit;/{d=0} d && /fn_end_user_sessions\(id\)/{f=1} END{exit !f}' "$tmp/apagou" \
  && passa "corta o acesso já emitido dentro da transação" || falha "não chama fn_end_user_sessions dentro da transação"
# The check asks for the cut this run wrote down, not for the function being there.
grep -q "ended_at::text = :'corte'" "$tmp/sql" && passa "confere o corte gravado" || falha "não confere o corte gravado"

# The warning follows what the database recorded.
correr '1|0|0|1'
{ grep -q 'também termina já' <<<"$saida" && ! grep -q '1 hora' <<<"$saida"; } && passa "corte gravado: o acesso termina já" || falha "corte gravado: aviso errado: $saida"
correr '1|0|0|0'
grep -q '1 hora' <<<"$saida" && passa "sem corte gravado: pode valer até 1 hora" || falha "sem corte gravado: aviso errado: $saida"

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo "ok"
