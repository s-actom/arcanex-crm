# shellcheck shell=bash
# The kit asks whether a session of an earlier run is still alive, applies the baseline by
# stdin, and believes only the database's own answer. A test that puts a double in the place
# of `docker` calls `banco_responde <bin folder>` after writing it: the double still gets the
# baseline, with the same input, and when it accepts it the database answers that this
# transaction was committed. With BANCO_RECUSA it answers that error instead, and BANCO_DIZ
# is a file of lines it says on the way. A double that fails stays failed.
banco_responde() {
  mv "$1/docker" "$1/docker.duble"
  cat > "$1/docker" <<'STUB'
#!/usr/bin/env bash
case " $* " in
  *"/*sessao-do-banco*/"*pg_xact_status*) echo committed; exit ;;
  *"/*sessao-do-banco*/"*) echo nenhuma; exit ;;
  *" psql "*" -qtA -f - ") ;;
  *) exec "$0.duble" "$@" ;;
esac
sql="$(mktemp)"; trap 'rm -f "$sql"' EXIT
cat > "$sql"
[ -z "${BANCO_SQL:-}" ] || cp "$sql" "$BANCO_SQL"
[ -z "${BANCO_RECUSA:-}" ] || { rm -f "$sql"; printf 'psql:<stdin>:1: ERROR:  P0001: %s\n' "$BANCO_RECUSA" >&2; exit 3; }
# The double sees the plain `psql <url> ...`: the ` exec ` of the script is not a `compose exec`.
args=()
while [ $# -gt 0 ]; do
  if [ "$1" = sh ]; then
    [ "${2:-}|${3:-}|${4:-}" = '-c|exec psql "$@" 2>&1|psql' ] || { echo "unexpected script: $*" >&2; exit 99; }
    shift 3
  else args+=("$1"); shift; fi
done
"$0.duble" "${args[@]}" < "$sql" || exit
marca="$(sed -n "s/^.set arcanex '\(.*\)'$/\1/p;/^begin;/q" "$sql")"
printf '%s xid 1\n%s trancas\n' "$marca" "$marca"
[ -z "${BANCO_DIZ:-}" ] || sed "s/^/$marca /" "$BANCO_DIZ"
printf '%s fecho\n' "$marca"
STUB
  chmod +x "$1/docker"
}
