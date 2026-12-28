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
for senha in 'simples123' 'com"aspa' 'senha\tcomprida' 'fim\' $'com\ttabulação' 'çã€ 100% $HOME `x`' \
  '  começa com espaços' 'acaba com espaços  ' $'\tentre tabulações\t'; do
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
# Supabase stores at most 72 bytes: longer is refused here, by name, before any request.
trocar "$(printf 'é%.0s' {1..37})" 200
ok "74 bytes: falha e diz o limite" test "$rc" != 0 -a -n "$(grep '72 bytes' <<<"$saida")"
ok "  sem pedir a troca" nao grep -qx 'PUT' "$ARGS"

# ── No script of the kit hands a secret to curl or docker as an argument ────
# Every argument of both is recorded while each path that holds a secret runs.
mkdir -p "$tmp/bin2" "$tmp/varre"
cp "$ROOT"/selfhost-kit/*.sh "$tmp/crm/selfhost-kit/"
cat > "$tmp/bin2/curl" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "curl $*" >> "$ARGS"
for a in "$@"; do [ "$a" = "@-" ] && cat >/dev/null; done
case "$*" in
  *"-X PUT"*"/admin/users/"*) printf 200 ;;
  *api-keys*) printf '[{"name":"anon","api_key":"anon-da-nuvem"},{"name":"service_role","api_key":"service-da-nuvem"}]' ;;
  */organizations*) printf '[{"id":"org1","name":"o"}]' ;;
  */projects*) printf '{"ref":"refdeteste","id":"refdeteste","status":"ACTIVE_HEALTHY"}' ;;
  */admin/users*) printf '{"users":[{"id":"11111111-1111-4111-8111-111111111111","aud":"a","role":"a","email":"dono@empresa.example"}]}' ;;
  *) printf 200 ;;
esac
STUB
cat > "$tmp/bin2/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "docker $*" >> "$ARGS"
case " $* " in *" -i "*) cat >> "$ENTRADA"; echo '1|0|0|1' ;; esac
STUB
chmod +x "$tmp/bin2/curl" "$tmp/bin2/docker"
printf '%s\n' "NEXT_PUBLIC_SUPABASE_URL='https://base.example'" "SUPABASE_SERVICE_ROLE_KEY='chave.muito-secreta'" \
  "SUPABASE_DB_URL='postgresql://postgres:segredo-da-base@banco.example:5432/postgres'" > "$tmp/crm/.env"
ARGS="$tmp/varredura"; export ENTRADA="$tmp/entrada"; : > "$ARGS"; : > "$ENTRADA"
funcao() { awk "/^$2\\(\\) *\\{/,/^}/" "$ROOT/selfhost-kit/$1"; }
(
  export PATH="$tmp/bin2:$PATH" ARGS
  cd "$tmp/crm" || exit 1
  printf 'senha-nova-inventada\n' | bash selfhost-kit/reset-password.sh dono@empresa.example
  printf 's\n' | bash selfhost-kit/reset-mfa.sh dono@empresa.example
  bash selfhost-kit/change-email.sh dono@empresa.example outro@empresa.example
  SUPABASE_ACCESS_TOKEN=token-pessoal-secreto SUPABASE_DB_PASS=senha-do-projeto-secreta \
    SUPABASE_PROVISION_STATE="$tmp/varre/estado" bash selfhost-kit/supabase-provision.sh Projeto
) > "$tmp/varre/guioes" 2>&1
(
  export PATH="$tmp/bin2:$PATH" ARGS
  t() { printf '%s' "$1"; }; c_ylw() { :; }; c_grn() { :; }
  eval "$(funcao install.sh v_sb_key; funcao install.sh v_anthropic; funcao install.sh v_openrouter; funcao install.sh v_openai)"
  eval "$(funcao marca-emails.sh api; funcao agent.sh post | sed 's/^post()/agente_post()/')"
  v_sb_key chave-publica-inventada anon https://base.example
  v_sb_key chave-servico-secreta service_role https://base.example
  v_anthropic sk-ant-inventada-secreta
  v_openrouter sk-or-inventada-secreta
  v_openai sk-inventada-secreta
  API=https://api.example SUPABASE_ACCESS_TOKEN=token-da-marca-secreto api GET /x
  API=https://agente.example SECRET=segredo-do-agente agente_post '{}'
  OWNER_EMAIL=dono@empresa.example OWNER_PASSWORD=senha-do-dono-secreta \
    SUPABASE_SERVICE_ROLE_KEY=chave.muito-secreta NEXT_PUBLIC_SUPABASE_URL=https://base.example
  eval "$(funcao _common.sh texto_em_json; funcao install.sh criar_conta_do_dono)"; criar_conta_do_dono
) > "$tmp/varre/funcoes" 2>&1
(
  export PATH="$tmp/bin2:$PATH" ARGS
  cd "$tmp/crm" || exit 1
  export NUVEMSHOP_OAUTH_ENCRYPTION_KEY=cifra-da-loja-secreta-com-32-letras CPF_ENCRYPTION_KEY=cifra-do-cpf-secreta-com-32-letras
  # shellcheck disable=SC1091
  source selfhost-kit/_common.sh; enter_project; ensure_encryption_key .env
) > "$tmp/varre/cifras" 2>&1
# A path that never reached its call would pass for free.
for rasto in 'admin/users/11111111' 'postgres:17-alpine psql' 'api.supabase.com/v1/projects' 'api-keys' 'api.anthropic.com' \
  'openrouter.ai' 'api.openai.com' 'agente.example' 'api.example/x' 'auth/v1/admin/users -'; do
  ok "a varredura passou por: $rasto" grep -q -- "$rasto" "$ARGS"
done
for segredo in chave.muito-secreta segredo-da-base senha-nova-inventada token-pessoal-secreto senha-do-projeto-secreta \
  chave-servico-secreta sk-ant-inventada-secreta sk-or-inventada-secreta sk-inventada-secreta token-da-marca-secreto \
  segredo-do-agente senha-do-dono-secreta; do
  ok "fora dos argumentos de curl e docker: $segredo" nao grep -qF -e "$segredo" "$ARGS"
done
for segredo in cifra-da-loja-secreta-com-32-letras cifra-do-cpf-secreta-com-32-letras; do
  ok "chega à base pela entrada do psql: $segredo" grep -q "app_secrets .*bind .*'$segredo'" "$ENTRADA"
  ok "fora dos argumentos (_common.sh, ensure_encryption_key): $segredo" nao grep -qF -e "$segredo" "$ARGS"
done

# The rest of the kit follows the same rule.
ok "nenhum guião passa uma chave secreta ao curl por argumento" nao grep -nE \
  -- '-H +"(apikey|Authorization): [^"]*\$(\{?(SUPABASE_|SECRET|INTERNAL_SECRET)|key|1)' "$ROOT"/selfhost-kit/{_common,agent,change-email,install,marca-emails,reset-password,supabase-provision}.sh

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo ok
