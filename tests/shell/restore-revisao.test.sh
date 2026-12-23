#!/usr/bin/env bash
# Findings of the independent review of backup.sh and restore.sh (K1-K22): the
# door stays closed until the checks pass, a cut file is refused, a failure says
# why, and nothing is reported as copied when it was not. Docker/psql/pg_dump are
# doubles; gzip, awk, tar and flock are real.
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
export KIT="${KIT_UNDER_TEST:-$ROOT_DIR/selfhost-kit}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILS=0
check() { if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi; }
contains() { grep -qF -- "$2" "$1" 2>/dev/null || { printf '    [%s] not in %s\n' "$2" "${1##*/}"; return 1; }; }
lacks() { ! grep -qF -- "$2" "$1" 2>/dev/null || { printf '    [%s] showed up in %s\n' "$2" "${1##*/}"; return 1; }; }

export LOG="$WORK/docker.log" OPENED="$WORK/opened.sql" LOADED="$WORK/loaded.sql" SEEN="$WORK/baseline.seen" DATA="$WORK/volume"
export TMPDIR="$WORK/tmp"
mkdir -p "$WORK/bin" "$TMPDIR"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$LOG"
case " $* " in
  *" alpine:"*)
    case " $* " in
      *" czf "*) exit 1 ;;
      *) script=""; for a in "$@"; do [ -z "$script" ] || break; [ "$prev" != -c ] 2>/dev/null || script="$a"; prev="$a"; done
         in_dir=""; for a in "$@"; do case "$a" in *:/in:ro) in_dir="${a%:/in:ro}" ;; esac; done
         name="${!#}"; script="${script//\/data/$DATA}"; script="${script//\/in\//$in_dir/}"
         PATH="${TAR_DOUBLE:-/nowhere}:$PATH" sh -c "$script" _ "$name"; exit $? ;;
    esac ;;
  *" pg_dump "*)
    case " $* " in *" --schema-only "*) printf '%s\n' '-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -' 'GRANT ALL ON SCHEMA public TO authenticated;' ;; *) echo '-- dump body' ;; esac
    exit 0 ;;
  *" psql "*) ;;
  *) exit 0 ;;
esac
case " $* " in
  *" -f /acl.sql "*) printf '%s\n' '-- arcanex-porta: abaixo' 'GRANT ALL ON SCHEMA public TO authenticated;' ;;
  *"/*porta-origem*/"*) echo "${DOOR_SRC:-t}" ;;
  *"/*conf-porta*/"*) echo f ;;
  *"/*conf-aberta*/"*) echo t ;;
  *"/*conf-acesso*/"*) printf '%s' "${ACCESS:-}" ;;
  *"/*conf-tabelas*/"*) echo public.contacts ;;
  *"/*conf-linhas*/"*) echo 'public.contacts|1' ;;
  *"pg_tables"*) [ -z "${PG_ERROR:-}" ] || { echo "psql: error: $PG_ERROR" >&2; exit 2; }; echo 0 ;;
  *sonda_restrita*) cat >/dev/null; exit "${PROBE_RC:-0}" ;;
  *abrir_porta*) cat >> "$OPENED" ;;
  *" -f /b.sql "*) for a in "$@"; do case "$a" in *:/b.sql:ro) cp "${a%:/b.sql:ro}" "$SEEN" ;; esac; done ;;
  *" -f /fecho.sql "*|*"/*sobras*/"*|*"/*nao-declarado*/"*|*"create extension"*|*"/*id-do-banco*/"*) ;;
  *) cat > "$LOADED"
     ! grep -q '^\\!' "$LOADED" || echo 'error: backslash commands are restricted; only \unrestrict is allowed' ;;
esac
exit 0
STUB
chmod +x "$WORK/bin/docker"
. "$(dirname "${BASH_SOURCE[0]}")/_banco-responde.sh"; banco_responde "$WORK/bin"
export PATH="$WORK/bin:$PATH"

PROJ="$WORK/project"; BK="$PROJ/backups"
fresh() {
  rm -rf "$PROJ" "$OPENED" "$LOADED" "$SEEN" "$DATA"; mkdir -p "$PROJ/supabase" "$BK" "$DATA"; : > "$LOG"
  : > "$PROJ/docker-compose.prod.yml"
  printf '%s\n' 'CREATE TABLE public.contacts (id int);' 'GRANT USAGE ON SCHEMA "public" TO "anon";' \
    'GRANT USAGE ON SCHEMA "public" TO "authenticated";' 'GRANT USAGE ON SCHEMA "public" TO "service_role";' > "$PROJ/supabase/baseline.sql"
  printf '%s\n' 'SUPABASE_DB_URL="postgresql://postgres:s3gr%40do@db.example.supabase.co:5432/postgres"' \
    'NEXT_PUBLIC_SUPABASE_URL="https://example.supabase.co"' > "$PROJ/.env"
}
old_dump() {  # old_dump <name> [extra line]
  printf '%s\n' '-- old' ${2:+"$2"} 'COPY public.contacts (id) FROM stdin;' 1 '\.' '--' '-- PostgreSQL database dump complete' '--' | gzip > "$BK/$1"
}
backup() { ( cd "$PROJ" && env "$@" bash "$KIT/backup.sh" ) > "$WORK/backup.log" 2>&1; echo $?; }
restore() {  # restore <name> [VAR=v...]
  ( cd "$PROJ" && printf 'RESTAURAR\n' | env X=1 "${@:2}" bash "$KIT/restore.sh" "backups/$1" ) > "$WORK/restore.log" 2>&1; echo $?; }
new_file() { gunzip -c "$BK"/db-2*.sql.gz > "$WORK/file.sql" 2>/dev/null; cat "$WORK/file.sql"; }

echo "K1: the door opens only after the checks"
fresh; old_dump db-a.sql.gz
check "old file restores" test "$(restore db-a.sql.gz)" = 0
check "the baseline is applied without the anon grant" lacks "$SEEN" 'TO "anon"'
check "nor the session grant" lacks "$SEEN" 'TO "authenticated"'
check "the service role keeps its line" contains "$SEEN" 'TO "service_role"'
check "the door is opened by its own step" contains "$OPENED" 'TO "authenticated"'
check "after the access check" test "$(grep -n conf-acesso "$LOG" | cut -d: -f1)" -lt "$(grep -n abrir_porta "$LOG" | cut -d: -f1)"
fresh; old_dump db-a.sql.gz
check "checks fail: exits non-zero" test "$(restore db-a.sql.gz ACCESS=fn_x BASELINE_ESPERA_S=0)" != 0
check "checks fail: the door is never opened" test ! -e "$OPENED"
# Every statement of the real baseline that opens `public` to a visitor or a
# session must be one of the lines restore.sh leaves out.
others="$(sed 's/--.*//' "$ROOT_DIR/supabase/baseline.sql" | tr '\n' ' ' | tr ';' '\n' \
  | grep -iE 'grant[^)]* on +schema +[^ ]*(public|%)[^ ]* +to .*(anon|authenticated|public|%)' \
  | grep -vE '^ *GRANT USAGE ON SCHEMA "public" TO "(anon|authenticated|postgres|service_role)" *$' || true)"
check "the baseline has no other way to open the schema" test -z "$others"

echo "K2: a cut file is refused before anything"
fresh; printf '%s\n' '-- old' 'COPY public.contacts (id) FROM stdin;' 1 '\.' | gzip > "$BK/db-cut.sql.gz"
check "exits non-zero" test "$(restore db-cut.sql.gz)" != 0
check "the database is never called" lacks "$LOG" psql

echo "K3/K4: the source decides, not the dump text"
fresh
check "GRANT ALL ON SCHEMA still copies" test "$(backup X=1)" = 0
fresh
check "closed source: the plain backup refuses" test "$(backup DOOR_SRC=f)" != 0
check "and says the access is closed" contains "$WORK/backup.log" 'fechado'
check "the copy of update.sh is taken" test "$(backup DOOR_SRC=f BACKUP_COM_ACESSO_PENDENTE=1)" = 0
new_file > /dev/null
check "and is marked" contains "$WORK/file.sql" '-- arcanex-porta: fechada'
check "and carries no schema grant" lacks "$WORK/file.sql" 'ON SCHEMA public TO authenticated'
mv "$BK"/db-2*.sql.gz "$BK/db-closed.sql.gz"
{ gunzip -c "$BK/db-closed.sql.gz"; } | sed 's/^-- dump body$/COPY public.contacts (id) FROM stdin;\n1\n\\./' | gzip > "$BK/db-c.sql.gz"
check "restoring it exits non-zero" test "$(restore db-c.sql.gz)" != 0
check "and opens nothing" test ! -e "$OPENED"
check "and says so" contains "$WORK/restore.log" 'não abro nada sozinho'

echo "K10: psql commands in a file"
fresh; old_dump db-a.sql.gz '\! touch /tmp/x'
check "exits non-zero" test "$(restore db-a.sql.gz)" != 0
check "opens nothing" test ! -e "$OPENED"
check "the load runs in restricted mode" contains "$LOADED" '\restrict arcanex'
check "the screen says to restore only trusted files" contains "$WORK/restore.log" 'em que confia'
fresh; old_dump db-a.sql.gz
check "a psql without restricted mode: refused" test "$(restore db-a.sql.gz PROBE_RC=3)" != 0
check "before anything is stopped or loaded" test ! -e "$LOADED"

echo "K11: archive names are arguments, extraction comes before deleting"
fresh; old_dump 'db-a b.sql.gz'; mkdir -p "$WORK/src"; echo new > "$WORK/src/new"; tar czf "$BK/waha-a b.tgz" -C "$WORK/src" new
echo old > "$DATA/old"
check "a name with a space restores" test "$(restore 'db-a b.sql.gz')" = 0
check "the new session is there" test -f "$DATA/new" -a ! -e "$DATA/old"
fresh; old_dump db-a.sql.gz; tar czf "$BK/waha-a.tgz" -C "$WORK/src" new; echo old > "$DATA/old"
mkdir -p "$WORK/tar-fails"; printf '#!/bin/sh\nexit 2\n' > "$WORK/tar-fails/tar"; chmod +x "$WORK/tar-fails/tar"
check "extraction fails: exits non-zero" test "$(restore db-a.sql.gz TAR_DOUBLE="$WORK/tar-fails")" != 0
check "extraction fails: the old session stays" test -f "$DATA/old"

echo "K12/K13/K16/K22"
fresh; old_dump db-a.sql.gz
mkdir -p "$WORK/tee-fails"; printf '#!/bin/sh\ncat\nexit 1\n' > "$WORK/tee-fails/tee"; chmod +x "$WORK/tee-fails/tee"
check "K12: a log that cannot be written does not blame psql" test "$(restore db-a.sql.gz PATH="$WORK/tee-fails:$PATH")" = 0
fresh; old_dump db-a.sql.gz
restore db-a.sql.gz PG_ERROR='password authentication failed' >/dev/null
check "K13: the reason is on the screen" contains "$WORK/restore.log" 'password authentication failed'
fresh; old_dump db-a.sql.gz; restore db-a.sql.gz >/dev/null; backup X=1 >/dev/null
check "K16: no password in any command line" lacks "$LOG" 's3gr'
fresh; old_dump db-a.sql.gz
stale="$TMPDIR/restore-$(printf '%s' "$(cd "$PROJ" && pwd)" | cksum | cut -d' ' -f1).conf.killed"; mkdir -p "$stale"
restore db-a.sql.gz >/dev/null
check "K22: leftovers of a killed run go away" test ! -e "$stale"

echo "a dump that does not end is never published"
fresh; mkdir -p "$WORK/gzip-cuts"; real_gzip="$(command -v gzip)"
printf '#!/bin/sh\ncase "$1" in -*) exec %s "$@" ;; esac\n{ head -n 2; cat >/dev/null; } | %s\n' "$real_gzip" "$real_gzip" > "$WORK/gzip-cuts/gzip"; chmod +x "$WORK/gzip-cuts/gzip"
check "exits non-zero" test "$(backup PATH="$WORK/gzip-cuts:$PATH")" != 0
check "leaves no dump" test -z "$(find "$BK" -name '*db-*')"
check "update.sh asks for the closed-door copy" contains "$KIT/update.sh" 'BACKUP_COM_ACESSO_PENDENTE=1 BACKUP_ESPERA_LOCK=300 bash "$KIT_DIR/backup.sh"'

if command -v flock >/dev/null 2>&1; then
  echo "K9/K19: busy lock"
  fresh; old_dump db-a.sql.gz
  echo restauro > "$BK/.backup.lock"; flock "$BK/.backup.lock" sleep 3 & sleep 0.3
  check "K19: a copy during a restore exits non-zero" test "$(backup X=1)" != 0
  check "K19: and says no copy was made" contains "$WORK/backup.log" 'NÃO fiz o backup'
  check "K9: a restore says it is waiting, and for how long" test "$(restore db-a.sql.gz RESTORE_ESPERA_BACKUP=30)" = 0
  check "K9: with the maximum" contains "$WORK/restore.log" 'espero até 30s'
  wait
  fresh; echo copia > "$BK/.backup.lock"; flock "$BK/.backup.lock" sleep 2 & sleep 0.3
  check "another copy running still exits 0" test "$(backup X=1)" = 0
  wait
  if [ -f "$KIT/scheduled-backup.sh" ]; then
    fresh; echo copia > "$BK/.backup.lock"; flock "$BK/.backup.lock" sleep 2 & sleep 0.3
    cp -R "$KIT" "$PROJ/selfhost-kit"
    ( cd "$PROJ" && bash selfhost-kit/scheduled-backup.sh ) > "$WORK/sched.log" 2>&1; rc=$?
    check "the scheduled copy waits for the lock" test "$rc" = 0 -a -n "$(find "$BK" -name 'db-2*')"
    wait
  fi
else
  echo "K9/K19 skipped: flock does not exist on this system"
fi

[ "$FAILS" -eq 0 ] || { echo "✖ $FAILS failure(s)" >&2; exit 1; }
echo "ok: review findings of backup and restore"
