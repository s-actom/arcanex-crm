#!/usr/bin/env bash
# A scheduled backup never copies a database that restore.sh is rebuilding, a
# restore never starts over a running backup, and retention never deletes the
# last copy that reached its end. Docker is a double; flock and gzip are real.
set -uo pipefail

command -v flock >/dev/null 2>&1 || { echo "skipped: flock does not exist on this system"; exit 0; }
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
KIT_DIR="$ROOT_DIR/selfhost-kit"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILS=0
check() { if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi; }
contains() { grep -qF -- "$2" "$1" || { printf '    [%s] not in %s\n' "$2" "$1"; return 1; }; }
lacks() { ! grep -qF -- "$2" "$1" || { printf '    [%s] showed up in %s\n' "$2" "$1"; return 1; }; }

export DUBLE_LOG="$WORK/docker.log" GATE="$WORK/release" LOADING="$WORK/loading"
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DUBLE_LOG"
case " $* " in
  *" pg_dump "*|*" -f /acl.sql "*) printf '%s\n' '-- arcanex-porta: abaixo' 'GRANT USAGE ON SCHEMA public TO authenticated;'; exit 0 ;;
  *" tar czf - "*) exit 1 ;;
  *" psql "*) ;;
  *) exit 0 ;;
esac
case " $* " in
  *"/*conf-porta*/"*) echo f ;;
  *"/*conf-tabelas*/"*) echo public.contacts ;;
  *"/*conf-linhas*/"*) echo 'public.contacts|1' ;;
  *"/*tabelas-nossas*/"*) printf '1\n' ;;   # backup.sh: the database it copies has the CRM
  *"pg_tables"*) echo 0 ;;
  *"/*id-do-banco*/"*) echo '1/postgres' ;;
  *" -f /fecho.sql "*|*" -f /b.sql "*|*"/*conf-acesso*/"*|*"/*sobras*/"*|*"create extension"*) ;;
  *) if grep -q '^COPY ' && [ -n "${HOLD_LOAD:-}" ]; then
       : > "$LOADING"; for _ in $(seq 200); do [ -e "$GATE" ] && break; sleep 0.05; done
     fi ;;
esac
exit 0
STUB
chmod +x "$WORK/bin/docker"
. "$(dirname "${BASH_SOURCE[0]}")/_banco-responde.sh"; banco_responde "$WORK/bin"
export PATH="$WORK/bin:$PATH"

PROJ="$WORK/project"; BK="$PROJ/backups"
fresh() {
  rm -rf "$PROJ" "$GATE" "$LOADING"; mkdir -p "$PROJ/supabase" "$BK" "$WORK/dump"
  echo 'select 1;' > "$PROJ/supabase/baseline.sql"; : > "$PROJ/docker-compose.prod.yml"; : > "$DUBLE_LOG"
  printf '%s\n' 'SUPABASE_DB_URL="postgresql://postgres:x@db.example.supabase.co:5432/postgres"' \
    'NEXT_PUBLIC_SUPABASE_URL="https://example.supabase.co"' > "$PROJ/.env"
  printf '%s\n' 'COPY public.contacts (id) FROM stdin;' 1 '\.' '-- PostgreSQL database dump complete' | gzip > "$WORK/dump/db-old.sql.gz"
}
backup() { ( cd "$PROJ" && env "$@" bash "$KIT_DIR/backup.sh" ) > "$WORK/backup.log" 2>&1; }
restore() { ( cd "$PROJ" && printf 'RESTAURAR\n' | env "$@" bash "$KIT_DIR/restore.sh" "$WORK/dump/db-old.sql.gz" ) > "$WORK/restore.log" 2>&1; }
dumps() { find "$BK" -name 'db-*.sql.gz' | grep -c . || true; }
good() { printf '%s\n' '-- x' '-- arcanex-acl: fim' | gzip > "$BK/$1"; }

echo "restore in progress: the backup does not run"
fresh
restore HOLD_LOAD=1 & bg=$!
for _ in $(seq 200); do [ -e "$LOADING" ] && break; sleep 0.05; done
check "the restore reached the load" test -e "$LOADING"
check "a plain backup that cannot copy exits non-zero" test "$(backup X=1; echo $?)" -ne 0
check "and says why" contains "$WORK/backup.log" 'restauração'
check "and dumps nothing" test "$(dumps)" -eq 0
check "a backup that waits and gives up exits non-zero" test "$(backup BACKUP_ESPERA_LOCK=1; echo $?)" -ne 0
: > "$GATE"; wait "$bg"
check "the backup after the restore runs" backup X=1
check "and publishes its dump" test "$(dumps)" -eq 1

echo "backup in progress: the restore stops before touching anything"
fresh
flock "$BK/.backup.lock" sleep 30 & holder=$!
sleep 0.3
check "the restore exits non-zero" test "$(restore RESTORE_ESPERA_BACKUP=1; echo $?)" -ne 0
check "the database is never called" lacks "$DUBLE_LOG" 'psql'
check "no container is stopped" lacks "$DUBLE_LOG" 'stop'
kill -9 "$holder" 2>/dev/null; pkill -9 -f 'sleep 30' 2>/dev/null; wait "$holder" 2>/dev/null
check "a dead holder does not block the next restore" restore RESTORE_ESPERA_BACKUP=1

echo "a restore that did not finish: no new copy, nothing pruned"
fresh
printf '%s\n' quem=repor etapa=carga endereco=db.example.supabase.co:5432/postgres identidade=1/postgres > "$PROJ/.arcanex-em-curso"
good db-20260101-000000.sql.gz; touch -d '2026-01-01' "$BK/db-20260101-000000.sql.gz"
check "the backup exits non-zero" test "$(backup BACKUP_KEEP=1; echo $?)" -ne 0
check "and dumps nothing" test "$(dumps)" -eq 1
check "the safety copy of update.sh still runs" backup BACKUP_COM_ACESSO_PENDENTE=1 BACKUP_KEEP=1
check "but prunes nothing" test -f "$BK/db-20260101-000000.sql.gz"

echo "retention never deletes the last copy that reached its end"
fresh
good db-20260101-000000.sql.gz; touch -d '2026-01-01' "$BK/db-20260101-000000.sql.gz"
printf 'cut' > "$BK/db-20260201-000000.sql.gz"
( cd "$PROJ" && BACKUP_KEEP=1 bash "$KIT_DIR/backup.sh" --podar ) > "$WORK/podar.log" 2>&1
check "the complete copy survives a newer broken one" test -f "$BK/db-20260101-000000.sql.gz"

[ "$FAILS" -eq 0 ] || { echo "✖ $FAILS failure(s)" >&2; exit 1; }
echo "ok: backup and restore exclude each other"
