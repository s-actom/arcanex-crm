#!/usr/bin/env bash
# Emergência: redefine a senha de um usuário (ex: o dono se trancou pra fora).
# Não há reset por e-mail sem SMTP, então isto usa a admin API do Supabase.
#
#   bash selfhost-kit/reset-password.sh dono@empresa.com
source "$(dirname "$0")/_common.sh"
enter_project

EMAIL="${1:-}"
[ -n "$EMAIL" ] || die "Uso: reset-password.sh <email>"

uid="$(owner_id_by_email "$EMAIL")"
[ -n "$uid" ] || die "Usuário '$EMAIL' não encontrado."

read -r -s -p "Nova senha para $EMAIL: " pw; echo
[ -n "$pw" ] || die "Senha vazia."

step "Redefinindo senha"
curl -fsS -X PUT "${NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users/${uid}" \
  -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" \
  -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" \
  -H "Content-Type: application/json" \
  -d "{\"password\":\"${pw}\"}" >/dev/null \
  && c_grn "✓ senha redefinida para $EMAIL" \
  || die "Falha ao redefinir. Confira a service_role key."

# The sessions end, and with them the access already issued to whoever knew the old password.
psql_run <<SQL || c_ylw "As sessões abertas não foram encerradas: use «Sair de todos os aparelhos»."
select public.fn_end_user_sessions('${uid}');
SQL

# Senha nova: nenhum navegador continua dispensado do código.
curl -fsS -X DELETE "${NEXT_PUBLIC_SUPABASE_URL}/rest/v1/mfa_trusted_devices?user_id=eq.${uid}" \
  -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" \
  -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" >/dev/null \
  || c_ylw "Os aparelhos confiáveis não foram esquecidos: remova-os em Configurações › Segurança."
