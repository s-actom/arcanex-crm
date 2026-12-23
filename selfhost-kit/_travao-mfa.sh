# shellcheck shell=bash
# The second factor brake (migration 9846) is a GoTrue hook that calls a database function.
# With the hook on and the function missing GoTrue refuses every code, the right one included,
# so the hook is turned on only after the database itself says the function is there.
# Source after _common.sh.

# ligar_travao_do_segundo_fator: call it once the database is in place. No-op outside
# single-server. Returns non-zero, with the reason on stderr, when it could not decide or
# apply; the setting then stays as it was.
ligar_travao_do_segundo_fator() {
  [ "${SINGLE_SERVER:-0}" = "1" ] || return 0
  local env_sb pronto alvo atual
  env_sb="$(dir_do_supabase)/.env"
  [ -f "$env_sb" ] || { c_ylw "$(t "O limite de tentativas do segundo fator ficou como estava: não achei o .env do Supabase.")" >&2; return 1; }
  # There, and runnable by the role GoTrue connects with.
  pronto="$(psql_run -tA -c "select case when to_regprocedure('public.fn_mfa_verification_attempt(jsonb)') is null then 'f' when to_regclass('public.auth_mfa_attempts') is null then 'f' when has_function_privilege('supabase_auth_admin', 'public.fn_mfa_verification_attempt(jsonb)', 'execute') then 't' else 'f' end" 2>/dev/null)" || pronto=""
  case "$(printf '%s' "$pronto" | tr -d '[:space:]')" in
    t) alvo=true ;;
    f) alvo=false ;;
    *) c_ylw "$(t "O limite de tentativas do segundo fator ficou como estava: não consegui ler o banco.")" >&2; return 1 ;;
  esac
  atual="$(valor_do_env "$env_sb" ARCANEX_MFA_BRAKE)"
  [ "$alvo" = false ] &&
    c_ylw "$(t "O banco não tem o limite de tentativas do segundo fator: ele fica desligado. Os códigos certos continuam entrando.")"
  [ "${atual:-false}" = "$alvo" ] && return 0
  set_env_var "$env_sb" ARCANEX_MFA_BRAKE "$alvo" || return 1
  if ! dc_supabase up -d --no-deps auth >/dev/null 2>&1; then
    # So the next run tries again.
    set_env_var "$env_sb" ARCANEX_MFA_BRAKE "${atual:-false}"
    c_ylw "$(t "O limite de tentativas do segundo fator ficou como estava: não consegui reiniciar o login do Supabase.")" >&2
    return 1
  fi
}
