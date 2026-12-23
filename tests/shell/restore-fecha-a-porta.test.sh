#!/usr/bin/env bash
# A backup never leaves the database open to anonymous visitors: backup.sh writes
# the file closed (fence first, permissions last) and restore.sh refuses to load a
# single row while the schema is still reachable.
# Docker/psql/pg_dump are doubles; gzip, awk and sed are real.
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
KIT_DIR="$ROOT_DIR/selfhost-kit"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILS=0
check() { if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi; }
equals() { [ "$1" = "$2" ] || { printf '    expected [%s], got [%s]\n' "$2" "$1"; return 1; }; }
contains() { grep -qF -- "$2" "$1" || { printf '    [%s] not in %s\n' "$2" "$1"; return 1; }; }
lacks() { ! grep -qF -- "$2" "$1" || { printf '    [%s] showed up in %s\n' "$2" "$1"; return 1; }; }

export DUBLE_LOG="$WORK/docker.log"
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DUBLE_LOG"
case " $* " in
  *" pg_dump "*)
    case " $* " in
      *" --schema-only "*)
        [ -z "${DUBLE_ACL_FAILS:-}" ] || exit 1
        printf '%s\n' '-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -' '' \
          'GRANT USAGE ON SCHEMA public TO anon;'
        [ -n "${DUBLE_NO_SCHEMA_GRANT:-}" ] || printf '%s\n' 'GRANT USAGE ON SCHEMA public TO authenticated;'
        [ -z "${DUBLE_PUBLIC_REVOKED:-}" ] || printf '%s\n' 'REVOKE USAGE ON SCHEMA public FROM PUBLIC;'
        printf '%s\n' '-- Name: FUNCTION f(); Type: ACL; Schema: public; Owner: -' '' \
          'REVOKE ALL ON FUNCTION public.f() FROM PUBLIC;' \
          '-- Name: g(); Type: FUNCTION; Schema: public; Owner: -' '' \
          'GRANT SELECT ON TABLE public.line_inside_a_function_body TO anon;' \
          '-- Name: TABLE contacts; Type: ACL; Schema: public; Owner: -' '' \
          'GRANT SELECT,MAINTAIN ON TABLE public.contacts TO authenticated;' \
          '-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -' '' \
          'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;' ;;
      *) printf '%s\n' '-- dump body' ;;
    esac
    exit 0 ;;
  *" tar czf - "*) exit 1 ;;
  *" psql "*) ;;
  *) exit 0 ;;
esac
case " $* " in
  *"/*conf-porta*/"*) printf '%s\n' "${DUBLE_DOOR:-f}" ;;
  *"/*conf-tabelas*/"*) printf 'public.contacts\n' ;;
  *"/*conf-linhas*/"*) printf 'public.contacts|1\n' ;;
  *"pg_tables"*) printf '0\n' ;;
  *" -f /fecho.sql "*|*" -f /b.sql "*|*"/*conf-acesso*/"*|*"/*sobras*/"*|*"create extension"*) : ;;
  *) if grep -q '^COPY '; then printf 'LOAD\n' >> "$DUBLE_LOG"; fi ;;
esac
exit 0
STUB
chmod +x "$WORK/bin/docker"
export PATH="$WORK/bin:$PATH"

PROJ="$WORK/project"
mkdir -p "$PROJ/supabase" "$PROJ/backups"
: > "$PROJ/supabase/baseline.sql"
: > "$PROJ/docker-compose.prod.yml"
printf '%s\n' 'SUPABASE_DB_URL="postgresql://postgres:x@db.example.supabase.co:5432/postgres"' \
  'NEXT_PUBLIC_SUPABASE_URL="https://example.supabase.co"' > "$PROJ/.env"

run_backup() {  # run_backup <dir> [VAR=1] → rc
  ( cd "$PROJ" && env BACKUP_DIR="$WORK/$1" ${2:+"$2"} bash "$KIT_DIR/backup.sh" ) > "$WORK/$1.log" 2>&1
  printf '%s' "$?"
}
saved() { find "$WORK/$1" -name 'db-*.sql.gz*' -o -name '.db-*' 2>/dev/null | grep -c . || true; }

echo "backup.sh: fence first, permissions last"
check "exits 0" equals "$(run_backup ok)" 0
gunzip -c "$WORK"/ok/db-*.sql.gz > "$WORK/file.sql" 2>/dev/null
line() { grep -nF -- "$1" "$WORK/file.sql" | head -n 1 | cut -d: -f1; }
check "first line is the fence mark" equals "$(head -n 1 "$WORK/file.sql")" '-- arcanex-fecho: 1'
check "last line is the end mark" equals "$(tail -n 1 "$WORK/file.sql")" '-- arcanex-acl: fim'
check "the fence revokes the schema door" contains "$WORK/file.sql" 'revoke usage on schema public'
check "the dump body sits between fence and permissions" test "$(line '-- dump body')" -lt "$(line '-- arcanex-acl: 1')"
check "schema grants are the last statements" equals \
  "$(tail -n 4 "$WORK/file.sql" | grep -c ' ON SCHEMA public ')" 3
check "PUBLIC gets USAGE back when the source never revoked it" contains "$WORK/file.sql" 'GRANT USAGE ON SCHEMA public TO PUBLIC;'
check "MAINTAIN is stripped (Postgres 15 targets)" contains "$WORK/file.sql" 'GRANT SELECT ON TABLE public.contacts TO authenticated;'
check "only ACL sections are copied, never a line from a function body" lacks "$WORK/file.sql" 'line_inside_a_function_body'
check "default privileges travel" contains "$WORK/file.sql" 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres'
run_backup revoked DUBLE_PUBLIC_REVOKED=1 >/dev/null
gunzip -c "$WORK"/revoked/db-*.sql.gz > "$WORK/revoked.sql" 2>/dev/null
check "a source that revoked PUBLIC stays revoked" lacks "$WORK/revoked.sql" 'TO PUBLIC;'

echo "backup.sh: never save a file that closes and does not reopen"
for fault in DUBLE_ACL_FAILS=1 DUBLE_NO_SCHEMA_GRANT=1; do
  check "$fault: exits non-zero" test "$(run_backup "$fault" "$fault")" -ne 0
  check "$fault: leaves no dump behind" equals "$(saved "$fault")" 0
done

dump() {  # dump <file> <first line> <last line>
  { printf '%s\n' "$2" 'COPY public.contacts (id) FROM stdin;' '1' '\.' "$3"; } | gzip > "$PROJ/backups/$1"
}
dump db-new.sql.gz '-- arcanex-fecho: 1' '-- arcanex-acl: fim'
dump db-cut.sql.gz '-- arcanex-fecho: 1' 'GRANT USAGE ON SCHEMA public TO anon;'
dump db-old.sql.gz '-- old dump' '-- PostgreSQL database dump complete'
run_restore() {  # run_restore <file> [door] → rc
  : > "$DUBLE_LOG"
  ( cd "$PROJ" && printf 'RESTAURAR\n' | DUBLE_DOOR="${2:-f}" bash "$KIT_DIR/restore.sh" "backups/$1" ) > "$WORK/restore.log" 2>&1
  printf '%s' "$?"
}
at() { grep -nE -- "$1" "$DUBLE_LOG" | head -n 1 | cut -d: -f1; }

echo "restore.sh: the door closes before the first row"
for kind in new old; do
  check "$kind: exits 0" equals "$(run_restore "db-$kind.sql.gz")" 0
  check "$kind: fence, door check, then load" test "$(at 'f /fecho.sql')" -lt "$(at conf-porta)" -a "$(at conf-porta)" -lt "$(at '^LOAD')"
done
check "old: uses the fence for files without permissions" contains "$DUBLE_LOG" '_fecho-do-restauro-antigo.sql:/fecho.sql'
check "old: revokes what the product did not declare" contains "$DUBLE_LOG" '/*sobras*/'
run_restore db-new.sql.gz >/dev/null
check "new: uses the plain fence" contains "$DUBLE_LOG" '_fecho-do-restauro.sql:/fecho.sql'
check "new: leaves the source's own objects alone" lacks "$DUBLE_LOG" '/*sobras*/'

echo "restore.sh: refuses before touching anything"
check "door still open: exits non-zero" test "$(run_restore db-new.sql.gz t)" -ne 0
check "door still open: nothing is loaded" lacks "$DUBLE_LOG" 'LOAD'
check "file cut short: exits non-zero" test "$(run_restore db-cut.sql.gz)" -ne 0
check "file cut short: not even the database is called" equals "$(grep -c psql "$DUBLE_LOG")" 0

[ "$FAILS" -eq 0 ] || { echo "✖ $FAILS failure(s)" >&2; exit 1; }
echo "ok: backups travel closed and restore only loads behind a closed door"
