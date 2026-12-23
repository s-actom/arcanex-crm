#!/usr/bin/env bash
# reset-password.sh stores exactly the password typed, says "done" only when Supabase
# answers so, and leaves neither the password nor the service key in the process list.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
FALHAS=0
ok() { local d="$1"; shift; if "$@"; then printf '  ✓ %s\n' "$d"; else printf '  ✗ %s\n' "$d"; FALHAS=$((FALHAS + 1)); fi; }
nao() { ! "$@"; }
mkdir -p "$tmp/bin" "$tmp/crm/selfhost-kit"
cp "$ROOT"/selfhost-kit/*.sh "$tmp/crm/selfhost-kit/"; : > "$tmp/crm/docker-compose.prod.yml"
printf '%s\n' "NEXT_PUBLIC_SUPABASE_URL='https://base.example'" "SUPABASE_SERVICE_ROLE_KEY='chave.muito-secreta'" > "$tmp/crm/.env"
cat > "$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" >> "$ARGS"
put=""
while [ $# -gt 0 ]; do
  case "$1" in @*) cat "${1#@}" >> "$CABECALHOS" ;; PUT) put=1 ;; --data-binary) cat > "$CORPO"; shift ;; esac; shift
done
if [ -n "$put" ]; then printf '%s' "$HTTP"; exit "${CURL_RC:-0}"; fi
printf '{"users":[{"id":"11111111-1111-4111-8111-111111111111","aud":"a","role":"a","email":"dono@empresa.example"}]}'
STUB
chmod +x "$tmp/bin/curl"
export ARGS="$tmp/args" CORPO="$tmp/corpo" CABECALHOS="$tmp/cabecalhos" PATH="$tmp/bin:$PATH"
trocar() { # trocar <senha> <resposta HTTP> [rc do curl]
  : > "$ARGS"; : > "$CORPO"; : > "$CABECALHOS"
  saida="$(cd "$tmp/crm" && printf '%s\n' "$1" | HTTP="$2" CURL_RC="${3:-0}" bash selfhost-kit/reset-password.sh dono@empresa.example 2>&1)"; rc=$?
}
gravada() { python3 -I -c 'import json,sys; sys.stdout.write(json.load(open(sys.argv[1]))["password"])' "$CORPO"; }
for senha in 'simples123' 'com"aspa' 'senha\tcomprida' 'fim\' $'com\ttabulação' 'çã€ 100% $HOME `x`'; do
  trocar "$senha" 200
  ok "grava exatamente: $(printf '%q' "$senha")" test "$(gravada 2>/dev/null)" = "$senha"
  ok "  e diz que redefiniu" grep -q '✓' <<<"$saida"
  ok "  fora dos argumentos" nao grep -qF -e "$senha" "$ARGS"
done
ok "a chave vai no cabeçalho" grep -qxF 'apikey: chave.muito-secreta' "$CABECALHOS"
ok "e não nos argumentos" nao grep -qF 'muito-secreta' "$ARGS"
for caso in 422 401 500 '000 7'; do
  # shellcheck disable=SC2086
  trocar 'simples123' $caso
  ok "resposta $caso: falha e não diz que redefiniu" test "$rc" != 0 -a -z "$(grep '✓' <<<"$saida")"
done
# The rest of the kit follows the same rule.
ok "nenhum guião passa uma chave secreta ao curl por argumento" nao grep -nE \
  -- '-H +"(apikey|Authorization): [^"]*\$(\{?(SUPABASE_|SECRET|INTERNAL_SECRET)|key|1)' "$ROOT"/selfhost-kit/{_common,agent,change-email,install,marca-emails,reset-password,supabase-provision}.sh

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo ok
