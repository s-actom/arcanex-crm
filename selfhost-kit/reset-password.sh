#!/usr/bin/env bash
# Emergência: redefine a senha de um usuário (ex: o dono se trancou pra fora).
# Não há reset por e-mail sem SMTP, então isto usa a admin API do Supabase.
#
#   bash selfhost-kit/reset-password.sh dono@empresa.com
source "$(dirname "$0")/_common.sh"
enter_project
IDIOMA_CLI="${ARCANEX_IDIOMA_CLI:-$(_i18n_idioma_do_env .env || echo pt-BR)}"

EMAIL="${1:-}"
[ -n "$EMAIL" ] || die "$(t "Uso: reset-password.sh <email>")"

uid="$(owner_id_by_email "$EMAIL")"
[ -n "$uid" ] || die "$(t "Não encontrei a conta {1}. Confira o e-mail e se o Supabase responde em {2}: nada mudou." "$EMAIL" "$NEXT_PUBLIC_SUPABASE_URL")"

# IFS= keeps the spaces and tabs at both ends: without it another password is stored.
IFS= read -r -s -p "$(t "Nova senha para {1}: " "$EMAIL")" pw; echo
[ -n "$pw" ] || die "$(t "Senha vazia: nada mudou.")"
[ "$(printf '%s' "$pw" | wc -c)" -le 72 ] \
  || die "$(t "A senha tem mais de 72 bytes, o máximo que o Supabase guarda: nada mudou. Escolha outra, mais curta, e rode de novo.")"

<<<<<<< HEAD
step "$(t "Redefinindo senha")"
# A quote or a backslash typed in the password would break the JSON, or store another
# password without a word: both are escaped. The body goes by stdin and the key by a
# file descriptor, because an argument shows in the process list.
codigo="$(printf '{"password":"%s"}' "$(texto_em_json "$pw")" \
  | curl -sS -o /dev/null -w '%{http_code}' -X PUT "$(url_admin_user "$uid")" \
      -H @<(printf '%s\n' "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}") \
      -H "Content-Type: application/json" --data-binary @-)" || codigo=000
case "$codigo" in
  2??) c_grn "$(t "✓ senha redefinida para {1}" "$EMAIL")" ;;
  400|422) die "$(t "O Supabase recusou esta senha (curta ou fácil demais): nada mudou. Escolha outra, com 8 ou mais caracteres, e rode de novo.")" ;;
  401|403) die "$(t "O Supabase recusou a chave: nada mudou. Confira SUPABASE_SERVICE_ROLE_KEY no .env e rode de novo.")" ;;
  *) die "$(t "O Supabase não confirmou a troca (resposta: {1}). Tente entrar com a senha nova; se não der, rode de novo." "$codigo")" ;;
esac

# The sessions end, and with them the access already issued to whoever knew the old password.
psql_run >/dev/null <<SQL || c_ylw "$(t "As sessões abertas não foram encerradas: use «Sair de todos os aparelhos».")"
select public.fn_end_user_sessions('${uid}');
SQL

# Senha nova: nenhum navegador continua dispensado do código.
curl -fsS -X DELETE "${NEXT_PUBLIC_SUPABASE_URL}/rest/v1/mfa_trusted_devices?user_id=eq.${uid}" \
  -H @<(printf '%s\n' "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}") >/dev/null \
  || c_ylw "$(t "Os aparelhos confiáveis não foram esquecidos: remova-os em Configurações › Segurança.")"
=======
step "Redefinindo senha"
curl -fsS -X PUT "${NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users/${uid}" \
  -H "apikey: ${SUPABASE_SERVICE_ROLE_KEY}" \
  -H "Authorization: Bearer ${SUPABASE_SERVICE_ROLE_KEY}" \
  -H "Content-Type: application/json" \
  -d "{\"password\":\"${pw}\"}" >/dev/null \
  && c_grn "✓ senha redefinida para $EMAIL" \
  || die "Falha ao redefinir. Confira a service_role key."
# As falhas contadas com a senha antiga não seguram a nova.
psql_run -c "delete from public.auth_tentativas where user_id = '${uid}' and tipo = 'senha'" >/dev/null 2>&1 || true
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
