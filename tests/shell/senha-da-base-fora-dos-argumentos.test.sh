#!/usr/bin/env bash
# The database password reaches the throwaway psql/pg_dump containers through the
# environment, never as an argument any `ps` on the server can read.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
FALHAS=0
ok() { local d="$1"; shift; if "$@"; then printf '  ✓ %s\n' "$d"; else printf '  ✗ %s\n' "$d"; FALHAS=$((FALHAS + 1)); fi; }
nao() { ! "$@"; }
mkdir -p "$tmp/bin"
cat > "$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" >> "$ARGS"
printf '%s\n' "${PGPASSWORD-<sem>}" >> "$SENHAS"
STUB
chmod +x "$tmp/bin/docker"
export ARGS="$tmp/args" SENHAS="$tmp/senhas" PATH="$tmp/bin:$PATH"
correr() { # correr <connection string> <kit code>
  : > "$ARGS"; : > "$SENHAS"
  env -u PGPASSWORD SUPABASE_DB_URL="$1" bash -c 'source "$1/selfhost-kit/_common.sh"; eval "$2"' _ "$ROOT" "$2" </dev/null >/dev/null 2>&1
}
caso() { # caso <descrição> <senha na URL> <senha verdadeira> <destino na URL sem senha>
  local url="postgresql://postgres.ref:$2@db.example:5432/postgres?sslmode=require"
  for chamada in 'psql_run -c "select 1"' 'pg_container postgres:17-alpine pg_dump "$(url_do_schema)"'; do
    correr "$url" "$chamada"
    ok "$1: fora dos argumentos (${chamada%% *})" nao grep -qF -e "$2" "$ARGS"
    ok "$1: vai no ambiente" grep -qxF -e "$3" "$SENHAS"
    ok "$1: e o resto da ligação fica" grep -qxF 'postgresql://postgres.ref@db.example:5432/postgres?sslmode=require' "$ARGS"
    ok "$1: o contentor recebe a variável pelo nome" grep -qxF 'PGPASSWORD' "$ARGS"
  done
}
caso "senha simples" 'S3gr3doSimples' 'S3gr3doSimples'
caso "senha codificada" 'p%40ss%3Aw%2Frd%25' 'p@ss:w/rd%'
caso "senha com @ cru" 'ab@cd' 'ab@cd'
correr 'postgresql://postgres@db.example/postgres' 'psql_run -c "select 1"'
ok "sem senha na URL: nada muda" grep -qxF '<sem>' "$SENHAS"

# The provisioning script probes the pooler before _common.sh applies to it.
ok "supabase-provision não passa a senha nos argumentos" nao grep -qE '"postgresql://[^"]*:\$\{DB_PASS\}@[^"]*" -c|psql "\$cand"' "$ROOT/selfhost-kit/supabase-provision.sh"

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo ok
