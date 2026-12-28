# shellcheck shell=bash
# Sourced by restore.sh and backup.sh after enter_project: takes the database
# password out of the connection string, so it never shows up in `ps`, and hands
# it to the container through PGPASSWORD (name only on the command line).
# A string this cannot split (unusual characters) is used as it is.
SENHA_DO_BANCO=""
separar_senha_do_banco() {
  local url re='^(postgres(ql)?://[^:/@?#]+):([^@/?#]*)@(.*)$' senha
  url="$(url_do_schema)"
  [[ "$url" =~ $re ]] || return 0
  senha="${BASH_REMATCH[3]}"
  URL_SEM_SENHA="${BASH_REMATCH[1]}@${BASH_REMATCH[4]}"
  senha="${senha//\\/\\\\}"
  printf -v SENHA_DO_BANCO '%b' "${senha//%/\\x}"
  url_do_schema() { printf '%s' "$URL_SEM_SENHA"; }
  eval "$(declare -f pg_container | sed '1s/^pg_container/pg_container_do_kit/')"
  pg_container() { PGPASSWORD="$SENHA_DO_BANCO" pg_container_do_kit -e PGPASSWORD -e PGCONNECT_TIMEOUT=30 "$@"; }
}
separar_senha_do_banco
