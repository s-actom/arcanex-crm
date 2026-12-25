#!/usr/bin/env bash
# Emergência: remove o MFA (TOTP) de um usuário que perdeu o autenticador.
# A verificação em duas etapas é OPCIONAL: no próximo login a pessoa entra só
# com a senha e cadastra um autenticador novo em Configurações › Segurança se quiser.
#
# As sessões abertas saem junto: sem fator, uma sessão parada no desafio do
# código passaria a valer como sessão completa.
#
#   bash selfhost-kit/reset-mfa.sh dono@empresa.com
source "$(dirname "$0")/_common.sh"
enter_project
IDIOMA_CLI="${ARCANEX_IDIOMA_CLI:-$(_i18n_idioma_do_env .env || echo pt-BR)}"

EMAIL="${1:-}"
[ -n "$EMAIL" ] || die "$(t "Uso: reset-mfa.sh <email>")"

c_ylw "$(t "Isto remove TODOS os fatores MFA de {1} e encerra as sessões abertas dessa conta." "$EMAIL")"
read -r -p "$(t "Confirmar? (s/N) ")" a; resposta_sim "$a" || die "$(t "Cancelado.")"

step "$(t "Removendo fatores MFA")"
# The e-mail goes in as a psql variable (never into the SQL text) and is compared
# without case: GoTrue stores it in lower case.
# The removal and the check are separate calls: an error here may come after the
# commit, so only the check below says what is left.
# fn_end_user_sessions also refuses the access already issued, from the moment it
# writes down: that moment is what the check looks for.
corte="$(psql_run -q -At -v email="$EMAIL" <<'SQL' | tail -n 1
select to_regproc('public.fn_end_user_sessions') is not null as cuts \gset
begin;
\if :cuts
select public.fn_end_user_sessions(id) from auth.users where lower(email) = lower(:'email');
select ended_at from public.mfa_session_cutoffs where user_id in (select id from auth.users where lower(email) = lower(:'email'));
\endif
delete from public.push_subscriptions where user_id in (select id from auth.users where lower(email) = lower(:'email'));
delete from public.mfa_trusted_devices where user_id in (select id from auth.users where lower(email) = lower(:'email'));
delete from auth.mfa_factors where user_id in (select id from auth.users where lower(email) = lower(:'email'));
delete from auth.sessions where user_id in (select id from auth.users where lower(email) = lower(:'email'));
commit;
SQL
<<<<<<< HEAD
)" || c_ylw "$(t "O banco devolveu um erro na remoção; confiro o que ficou.")"
resultado="$(psql_run -q -At -v email="$EMAIL" -v corte="$corte" <<'SQL'
\set cut 0
select to_regclass('public.mfa_session_cutoffs') is not null as cuts \gset
\if :cuts
select count(*) as cut from public.mfa_session_cutoffs c join auth.users u on u.id = c.user_id
 where lower(u.email) = lower(:'email') and c.ended_at::text = :'corte' \gset
\endif
select count(*)
    || '|' || (select count(*) from auth.mfa_factors f join auth.users u on u.id = f.user_id where lower(u.email) = lower(:'email'))
    || '|' || (select count(*) from auth.sessions s join auth.users u on u.id = s.user_id where lower(u.email) = lower(:'email'))
    || '|' || :cut
  from auth.users where lower(email) = lower(:'email');
SQL
)" || resultado=""

IFS='|' read -r contas fatores sessoes corta <<<"$resultado"
[ -n "${sessoes:-}" ] || die "$(t "O banco não respondeu à conferência: não dá para afirmar se o segundo fator de {1} saiu. Confira rodando de novo: bash selfhost-kit/reset-mfa.sh {1}" "$EMAIL")"
[ "$contas" != 0 ] || die "$(t "Não existe conta com o e-mail {1}: nada foi removido." "$EMAIL")"
[ "$fatores" = 0 ] && [ "$sessoes" = 0 ] \
  || die "$(t "A remoção NÃO terminou: restam {1} fator(es) e {2} sessão(ões) de {3}." "$fatores" "$sessoes" "$EMAIL")"

c_grn "$(t "✓ MFA removido e sessões encerradas. {1} entra só com a senha; cadastra um autenticador novo em Configurações › Segurança se quiser." "$EMAIL")"
# Only what the database recorded in this run is promised.
if [ "${corta:-}" = 1 ]; then
  c_ylw "$(t "O acesso já emitido também termina já. Se suspeitar de invasão, troque também a senha: bash selfhost-kit/reset-password.sh {1}" "$EMAIL")"
else
  c_ylw "$(t "Um acesso já emitido pode valer até expirar (em geral 1 hora). Se suspeitar de invasão, troque também a senha: bash selfhost-kit/reset-password.sh {1}" "$EMAIL")"
fi
=======
# As falhas contadas com o fator removido não seguram o próximo.
psql_run -c "delete from public.auth_tentativas where tipo = 'mfa' and user_id = (select id from auth.users where email = '${EMAIL}')" >/dev/null 2>&1 || true
c_grn "✓ MFA removido. $EMAIL entra só com a senha; cadastra um autenticador novo em Configurações › Segurança se quiser."
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
