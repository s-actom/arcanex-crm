# shellcheck shell=bash
# The limit of password and second factor attempts, per account (migrations 9791 and 9854): two
# GoTrue hooks that call one database function. With a hook on and the function missing GoTrue
# refuses every sign-in, the right password and code included, so the hooks go on only after the
# database itself says the function is there, and off when a restore took it away.
# Source after _common.sh.

# ligar_limite_de_tentativas: call it once the database is in place. No-op outside
# single-server. Returns non-zero, with the reason on stderr, when it could not decide or
# apply; the setting then stays as it was. Restarts the login service only when it changed.
ligar_limite_de_tentativas() {
  [ "${SINGLE_SERVER:-0}" = "1" ] || return 0
  local env_sb pronto alvo atual
  env_sb="$(dir_do_supabase)/.env"
  [ -f "$env_sb" ] || { c_ylw "$(t "O limite de tentativas de login ficou como estava: não achei o .env do Supabase.")" >&2; return 1; }
  # There, and runnable by the role GoTrue connects with.
  pronto="$(psql_run -tA -c "select to_regclass('public.auth_tentativas') is not null
    and has_schema_privilege('supabase_auth_admin', 'public', 'usage')
    and coalesce(has_function_privilege('supabase_auth_admin', to_regprocedure('public.fn_limite_de_tentativas_do_auth(jsonb)')::oid, 'execute'), false)" 2>/dev/null)" || pronto=""
  case "$(printf '%s' "$pronto" | tr -d '[:space:]')" in
    t) alvo=true ;;
    f) alvo=false ;;
    *) c_ylw "$(t "O limite de tentativas de login ficou como estava: não consegui ler o banco.")" >&2; return 1 ;;
  esac
  atual="$(valor_do_env "$env_sb" LIMITE_DE_TENTATIVAS_NO_AUTH)"
  [ "${atual:-false}" = "$alvo" ] && return 0
  [ "$alvo" = true ] ||
    c_ylw "$(t "O banco não tem o limite de tentativas de login: ele fica desligado. Quem acerta a senha e o código continua entrando.")"
  set_env_var "$env_sb" LIMITE_DE_TENTATIVAS_NO_AUTH "$alvo" || return 1
  if ! dc_supabase up -d --no-deps auth >/dev/null 2>&1; then
    # So the next run tries again.
    set_env_var "$env_sb" LIMITE_DE_TENTATIVAS_NO_AUTH "${atual:-false}"
    c_ylw "$(t "O limite de tentativas de login ficou como estava: não consegui reiniciar o login do Supabase.")" >&2
    return 1
  fi
}
