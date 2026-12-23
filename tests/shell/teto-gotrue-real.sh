#!/usr/bin/env bash
# How many guesses a stranger gets through the public edge, counted against the real GoTrue.
# Not part of `test:shell`: it needs Docker and these images already on the machine (never pulls).
#
#   bash tests/shell/teto-gotrue-real.sh
#   CADDYFILE=<old> OVERRIDE=<old> bash tests/shell/teto-gotrue-real.sh   # to see it fail
#
# Three edges: the kit's Caddy, reached from the host (a small IPv4 bridge network, so the
# source is the Docker gateway); an nginx with the X-Real-IP line of Nginx Proxy Manager's
# proxy.conf; and the real Traefik with the labels the override writes, asked by two
# clients with different addresses, alone and behind another proxy. Traefik reads the
# labels through its file provider (same rule strings), so it never gets the Docker socket.
# No certificate resolver offline: Traefik answers with its default certificate.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CADDYFILE="${CADDYFILE:-$ROOT/Caddyfile.single-server}"
OVERRIDE="${OVERRIDE:-$ROOT/selfhost-kit/supabase-single-server.override.yml}"
PG="${PG_IMAGE:-mirror.gcr.io/pgvector/pgvector:pg17}"
GOTRUE=supabase/gotrue:v2.196.0
CADDY=caddy:2-alpine
NGINX=nginx:1.30-alpine
TRAEFIK="${TRAEFIK_IMAGE:-traefik:v3.3}"
for i in "$PG" "$GOTRUE" "$CADDY" "$NGINX"; do
  docker image inspect "$i" >/dev/null 2>&1 || { echo "falta a imagem $i: nada foi medido"; exit 2; }
done
N=exp-teto
tmp="$(mktemp -d)"
limpa() {
  docker rm -fv $N-db $N-auth $N-envoy $N-caddy $N-npm $N-traefik $N-frente $N-c1 $N-c2 $N-app $N-nuvem >/dev/null 2>&1
  docker network rm $N >/dev/null 2>&1
  rm -rf "$tmp"
}
trap limpa EXIT
limpa; mkdir -p "$tmp"
run() { docker run -d --pull=never --network $N --memory 256m "$@" >/dev/null; }
# Configs go in by `docker cp`: a bind mount from a temp folder is empty on Docker Desktop.
com() { # com <file> <path inside> <docker create args…>
  local arquivo="$1" dentro="$2" id; shift 2
  id="$(docker create --pull=never --network $N --memory 256m "$@")" && docker cp "$arquivo" "$id:$dentro" >/dev/null \
    && docker start "$id" >/dev/null
}

HEADER="$(sed -n 's/^ *GOTRUE_RATE_LIMIT_HEADER: *"\{0,1\}\([A-Za-z-]*\).*/\1/p' "$OVERRIDE" | head -1)"
# A fixed subnet, so the proxy in front of Traefik can have a known address.
SUBREDE="${SUBREDE:-10.97.83.0/24}"
docker network create --subnet "$SUBREDE" $N >/dev/null || exit 2
run --name $N-db -e POSTGRES_PASSWORD=postgres "$PG"
for _ in $(seq 1 90); do docker exec $N-db psql -h 127.0.0.1 -U postgres -qc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
# GoTrue connects with the role Supabase gives it, so the hook's grants are proven too.
sql() { docker exec -i $N-db psql -U postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
sql <<'SQL' || exit 2
create role anon; create role authenticated; create role service_role;
create role supabase_auth_admin login password 'postgres' createrole;
alter role supabase_auth_admin set search_path = auth;
create schema auth authorization supabase_auth_admin;
SQL
HOOK=()
while IFS= read -r linha; do HOOK+=(-e "$linha"); done < <(
  sed -n 's/^ *\(GOTRUE_HOOK_MFA_VERIFICATION_ATTEMPT_[A-Z]*\): *"\{0,1\}\([^"]*\)"\{0,1\}$/\1=\2/p' "$OVERRIDE")
MIGRACAO="$(ls "$ROOT"/supabase/migrations/*_9846_*.sql 2>/dev/null)"
auth_sobe() {
  local chaves=() par
  for par in ${HOOK[@]+"${HOOK[@]}"}; do
    local chave='${ARCANEX_MFA_BRAKE:-false}'
    chaves+=("${par//"$chave"/${TRAVAO:-false}}")
  done
  docker rm -fv $N-auth >/dev/null 2>&1
  run --name $N-auth -p 127.0.0.1::9999 -e GOTRUE_DB_DRIVER=postgres \
    -e "DATABASE_URL=postgres://supabase_auth_admin:postgres@$N-db:5432/postgres?sslmode=disable" \
    -e GOTRUE_API_HOST=0.0.0.0 -e PORT=9999 -e API_EXTERNAL_URL=http://localhost -e GOTRUE_SITE_URL=http://localhost \
    -e GOTRUE_JWT_SECRET=invented-jwt-secret-for-a-throwaway-container -e GOTRUE_MAILER_AUTOCONFIRM=true \
    -e GOTRUE_MFA_TOTP_ENROLL_ENABLED=true -e GOTRUE_MFA_TOTP_VERIFY_ENABLED=true \
    -e "GOTRUE_RATE_LIMIT_HEADER=$HEADER" ${chaves[@]+"${chaves[@]}"} "$GOTRUE"
  if [ -n "${DIRETO:-}" ]; then espera_auth; fi
}
espera_auth() {
  DIRETO="http://127.0.0.1:$(porta auth 9999/tcp)"
  for _ in $(seq 1 90); do curl -fsS -m 2 "$DIRETO/health" >/dev/null 2>&1 && break; sleep 1; done
}
auth_sobe
# Stands for Envoy: strips the prefix and hands the request to GoTrue, headers untouched.
printf '{\n\tadmin off\n}\n:8000 {\n\thandle /realtime/v1/* {\n\t\trespond "{http.request.header.Connection}|{http.request.header.Upgrade}"\n\t}\n\thandle_path /auth/v1/* {\n\t\treverse_proxy %s-auth:9999\n\t}\n}\n' $N >"$tmp/envoy"
com "$tmp/envoy" /etc/caddy/Caddyfile --name $N-envoy --network-alias supabase-envoy "$CADDY"
com "$CADDYFILE" /etc/caddy/Caddyfile --name $N-caddy -p 127.0.0.1::80 -e ACME_EMAIL=a@example.test -e DOMAIN=:80 "$CADDY"
cat >"$tmp/npm.conf" <<'CONF'
server {
  listen 80;
  location /auth/v1/ {
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_pass http://supabase-envoy:8000;
  }
}
CONF
com "$tmp/npm.conf" /etc/nginx/conf.d/default.conf --name $N-npm -p 127.0.0.1::80 "$NGINX"

# Stands for the CRM: says which address headers reached it.
printf '{\n\tadmin off\n}\n:3000 {\n\trespond "xff={http.request.header.X-Forwarded-For};"\n}\n' >"$tmp/app"
com "$tmp/app" /etc/caddy/Caddyfile --name $N-app --network-alias app "$CADDY"
com "$ROOT/Caddyfile" /etc/caddy/Caddyfile --name $N-nuvem -p 127.0.0.1::80 -e ACME_EMAIL=a@example.test -e DOMAIN=:80 "$CADDY"

porta() { docker port "$N-$1" "$2" | head -1 | sed 's/.*://'; }
DIRETO="http://127.0.0.1:$(porta auth 9999/tcp)"
CADDY_URL="http://127.0.0.1:$(porta caddy 80/tcp)/auth/v1"
NPM_URL="http://127.0.0.1:$(porta npm 80/tcp)/auth/v1"
for _ in $(seq 1 90); do curl -fsS -m 2 "$DIRETO/health" >/dev/null 2>&1 && break; sleep 1; done
sleep 2
# The account brake lives in the CRM's database; it goes in when the override turns it on.
# As in a real update: GoTrue is up with the switch off before the database has the function;
# then the kit's function asks the database and turns it on.
TRAVAO=""
if [ ${#HOOK[@]} -gt 0 ]; then
  sql <"$MIGRACAO" || { echo "a migração do travão não aplicou"; exit 2; }
  mkdir -p "$tmp/supabase"; : >"$tmp/supabase/.env"
  TRAVAO="$(
    # shellcheck disable=SC1091
    source "$ROOT/selfhost-kit/_common.sh"; source "$ROOT/selfhost-kit/_travao-mfa.sh"
    dir_do_supabase() { printf '%s' "$tmp/supabase"; }
    psql_run() { sql "${@: -2}"; }
    dc_supabase() { :; }
    SINGLE_SERVER=1 ligar_travao_do_segundo_fator >&2
    valor_do_env "$tmp/supabase/.env" ARCANEX_MFA_BRAKE
  )"
  [ "$TRAVAO" = true ] || { echo "o kit não ligou o travão com a função na base"; exit 1; }
  auth_sobe
fi
echo "travão por conta: ${TRAVAO:-nenhum}"

# The account under attack, set up the way the CRM server reaches GoTrue: inside, no header.
json() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
post() { curl -sS -m 10 -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} -d "$2" "$DIRETO$1"; }
TOKEN="$(post /signup '{"email":"mfa@example.test","password":"Invented-pass-123"}' | json access_token)"
FACTOR="$(post /factors '{"factor_type":"totp","friendly_name":"t"}' "$TOKEN" | json id)"
CHALLENGE="$(post "/factors/$FACTOR/challenge" '{}' "$TOKEN" | json id)"
[ -n "$TOKEN" ] && [ -n "$FACTOR" ] && [ -n "$CHALLENGE" ] || { echo "a conta de teste não ficou pronta"; exit 2; }

passam() { # passam <base> <path> <body> [token] -> tries answered before the first 429, out of 60
  local n=0 codigo
  while [ $n -lt 60 ]; do
    codigo="$(curl -sS -m 10 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
      -H "X-Real-Ip: 198.51.100.$n" -H "X-Arcanex-Client-Ip: 198.51.100.$n" -H "X-Forwarded-For: 198.51.100.$n" \
      -H "Connection: ${NOMEIA:-X-Real-Ip}" \
      ${4:+-H "Authorization: Bearer $4"} -d "$3" "$1$2")"
    [ "$codigo" = 429 ] && break
    case "$codigo" in 000 | 404 | 5??) echo "erro-$codigo"; return ;; esac
    n=$((n + 1))
  done
  echo $n
}
ROTAS=(
  "segundo-fator|/factors/$FACTOR/verify|{\"challenge_id\":\"$CHALLENGE\",\"code\":\"000000\"}|$TOKEN"
  'senha|/token?grant_type=password|{"email":"mfa@example.test","password":"wrong-one"}|'
  'verify|/verify|{"type":"email","email":"mfa@example.test","token":"000000"}|'
  'otp|/otp|{"email":"no@example.test","create_user":false}|'
  'recover|/recover|{"email":"no@example.test"}|'
)
FALHAS=0
echo "cabeçalho do teto: ${HEADER:-nenhum}"
for borda in "Caddy do kit (ponte)|$CADDY_URL" "como o NPM|$NPM_URL"; do
  for rota in "${ROTAS[@]}"; do
    IFS='|' read -r nome caminho corpo token <<<"$rota"
    SECONDS=0
    n="$(passam "${borda#*|}" "$caminho" "$corpo" "$token")"
    # The bucket holds 30 and gets one back every 2 s, also while this loop is still running.
    teto=$((32 + SECONDS / 2)); [ "$teto" -lt 45 ] || teto=45
    if [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -le "$teto" ]; then marca='✓'; else marca='✗'; FALHAS=$((FALHAS + 1)); fi
    echo "  $marca ${borda%|*}, $nome: passaram $n de 60"
  done
done
# The same trick against the headers the CRM decides by, on both Caddyfiles, and the
# WebSocket upgrade, which needs `Connection` and lives outside /auth/v1.
for par in "single-server|$(porta caddy 80/tcp)" "Supabase na nuvem|$(porta nuvem 80/tcp)"; do
  r="$(curl -sS -m 10 -H 'Connection: X-Forwarded-For, X-Real-Ip' "http://127.0.0.1:${par#*|}/login")"
  if [[ "$r" =~ ^xff=[0-9a-f.:]+\; ]]; then marca='✓'; else marca='✗'; FALHAS=$((FALHAS + 1)); fi
  echo "  $marca Caddyfile ${par%|*}: a app recebe o endereço mesmo com Connection a nomeá-lo ($r)"
done
r="$(curl -sS -m 10 -H 'Connection: Upgrade' -H 'Upgrade: websocket' "http://127.0.0.1:$(porta caddy 80/tcp)/realtime/v1/websocket")"
if [ "$r" = 'Upgrade|websocket' ]; then marca='✓'; else marca='✗'; FALHAS=$((FALHAS + 1)); fi
echo "  $marca WebSocket do realtime mantém Connection e Upgrade ($r)"
# After all that, the CRM server still gets in.
for rota in "${ROTAS[@]:0:2}"; do
  IFS='|' read -r nome caminho corpo token <<<"$rota"
  n="$(passam "$DIRETO" "$caminho" "$corpo" "$token")"
  if [ "$n" = 60 ]; then marca='✓'; else marca='✗'; FALHAS=$((FALHAS + 1)); fi
  echo "  $marca servidor do CRM, por dentro, $nome: passaram $n de 60"
done
# ── The real Traefik ─────────────────────────────────────────────────────────
# GoTrue's limiter lives in memory: a restart gives every scenario empty buckets.
zera() {
  docker restart $N-auth >/dev/null
  espera_auth
}
# The rendered labels of api-gw, as Traefik's file provider takes them (JSON is YAML).
etiquetas() {
  {
    echo 'services:'
    for s in studio api-gw auth rest realtime storage imgproxy meta functions db supavisor; do
      printf '  %s:\n    image: x\n' "$s"
    done
  } >"$tmp/base.yml"
  printf 'TRAEFIK_HOST=crm.example.test\nTRAEFIK_ENABLE=true\nCOMPOSE_PROJECT_NAME=p\nSINGLE_SERVER_NETWORK=%s\n' $N >"$tmp/env"
  docker compose --env-file "$tmp/env" -f "$tmp/base.yml" -f "$OVERRIDE" config --format json | python3 -I -c '
import json, sys
http = {"routers": {}, "services": {}, "middlewares": {}}
for chave, valor in json.load(sys.stdin)["services"]["api-gw"]["labels"].items():
    if not chave.startswith("traefik.http."):
        continue
    _, _, tipo, nome, campo = chave.split(".", 4)
    item = http[tipo].setdefault(nome, {})
    if tipo == "routers" and campo in ("rule", "service"):
        item[campo] = valor
    elif tipo == "routers" and campo == "entrypoints":
        item["entryPoints"] = valor.split(",")
    elif tipo == "routers" and campo == "priority":
        item[campo] = int(valor)
    elif tipo == "routers" and campo == "middlewares":
        item[campo] = valor.split(",")
    elif tipo == "routers" and campo == "tls.certresolver":
        item["tls"] = {}
    elif tipo == "services" and campo == "loadbalancer.server.port":
        item["loadBalancer"] = {"servers": [{"url": "http://supabase-envoy:" + valor}]}
    elif tipo == "middlewares" and campo == "compress":
        item["compress"] = {}
    else:
        sys.exit("etiqueta que este teste não sabe ler: " + chave)
http["routers"]["app"] = {"rule": "Host(`app.example.test`)", "service": "app", "tls": {}}
http["services"]["app"] = {"loadBalancer": {"servers": [{"url": "http://app:3000"}]}}
json.dump({"http": {k: v for k, v in http.items() if v}}, sys.stdout)
'
}
traefik() { # traefik [trusted address] -> (re)starts it
  docker rm -fv $N-traefik >/dev/null 2>&1
  com "$tmp/rotas.yml" /rotas.yml --name $N-traefik "$TRAEFIK" --providers.file.filename=/rotas.yml \
    --entrypoints.websecure.address=:443 ${1:+"--entrypoints.websecure.forwardedheaders.trustedips=$1"}
  for _ in $(seq 1 60); do
    [ "$(docker exec $N-c1 curl -ksS -m 2 -o /dev/null -w '%{http_code}' \
      --connect-to "crm.example.test:443:$N-traefik:443" https://crm.example.test/auth/v1/health 2>/dev/null)" = 200 ] && return 0
    sleep 1
  done
  echo "  ✗ o Traefik não ficou pronto"; docker logs $N-traefik 2>&1 | tail -5; FALHAS=$((FALHAS + 1))
}
frente() { # frente <extra nginx line> -> another proxy in front of Traefik; client headers pass through
  docker rm -fv $N-frente >/dev/null 2>&1
  cat >"$tmp/frente.conf" <<CONF
server {
  listen 80;
  location / {
    proxy_set_header Host crm.example.test;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    $1
    proxy_ssl_server_name on;
    proxy_ssl_name crm.example.test;
    proxy_pass https://$N-traefik:443;
  }
}
CONF
  com "$tmp/frente.conf" /etc/nginx/conf.d/default.conf --name $N-frente --ip "$FRENTE_IP" "$NGINX"
  sleep 1
}
# The burst runs inside the client, so it is faster than the bucket refills.
cat >"$tmp/conta.sh" <<'CONTA'
# conta.sh <url> <body> <clean|forged> [token] -> tries answered before the first 429, out of 60
n=0
while [ $n -lt 60 ]; do
  forjado=""
  [ "$3" = forjado ] && forjado="-H X-Real-Ip:198.51.100.$n -H X-Arcanex-Client-Ip:198.51.100.$n -H X-Forwarded-For:198.51.100.$n -H Connection:X-Real-Ip"
  # shellcheck disable=SC2086
  codigo=$(curl -ksS -m 10 -o /dev/null -w '%{http_code}' --connect-to "crm.example.test:443:$TRAEFIK_HOSTNAME:443" \
    -H 'Content-Type: application/json' $forjado ${4:+-H "Authorization: Bearer $4"} -d "$2" "$1")
  [ "$codigo" = 429 ] && break
  case $codigo in 000 | 404 | 5??) echo "erro-$codigo"; exit ;; esac
  n=$((n + 1))
done
echo $n
CONTA
conta() { # conta <client> <base> <route> <clean|forged>
  local nome caminho corpo token
  IFS='|' read -r nome caminho corpo token <<<"$3"
  docker exec -e TRAEFIK_HOSTNAME=$N-traefik "$N-$1" sh /tmp/conta.sh "$2$caminho" "$corpo" "$4" "$token"
}
entra() { # entra <client> <base> -> status of a sign-in with the right password
  docker exec "$N-$1" curl -ksS -m 10 -o /dev/null -w '%{http_code}' --connect-to "crm.example.test:443:$N-traefik:443" \
    -H 'Content-Type: application/json' -d '{"email":"mfa@example.test","password":"Invented-pass-123"}' \
    "$2/token?grant_type=password"
}
diz() { # diz <got> <expected: teto|200|-> <text>
  local marca='·'
  case $2 in
    teto) if [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -le 32 ]; then marca='✓'; else marca='✗'; FALHAS=$((FALHAS + 1)); fi ;;
    200) if [ "$1" = 200 ]; then marca='✓'; else marca='✗'; FALHAS=$((FALHAS + 1)); fi ;;
  esac
  echo "  $marca $3"
}

TRAEFIK_MEDIDO=""
if ! docker image inspect "$TRAEFIK" >/dev/null 2>&1; then
  echo "  AVISO: falta a imagem $TRAEFIK nesta máquina: o Traefik NÃO foi medido (nada é descarregado)"
else
  TRAEFIK_MEDIDO=sim
  etiquetas >"$tmp/rotas.yml" || { echo "  ✗ não consegui ler as etiquetas"; exit 2; }
  for c in c1 c2; do
    run --name $N-$c --entrypoint sleep "$NGINX" 3600
    docker cp "$tmp/conta.sh" $N-$c:/tmp/conta.sh >/dev/null
  done
  # A fixed address for the front proxy, high in the subnet, so it can be trusted before it exists.
  FRENTE_IP="${SUBREDE%.0/24}.250"
  T=https://crm.example.test/auth/v1
  for modo in limpo forjado; do
    zera; traefik
    for rota in "${ROTAS[@]}"; do
      n="$(conta c1 "$T" "$rota" $modo)"
      diz "$n" teto "Traefik, cliente 1, cabeçalhos ${modo/limpo/normais}, ${rota%%|*}: passaram $n de 60"
    done
  done
  r="$(docker exec $N-c1 curl -ksS -m 10 -H 'Connection: X-Forwarded-For, X-Real-Ip' \
    --connect-to "app.example.test:443:$N-traefik:443" https://app.example.test/login)"
  diz "$([[ "$r" =~ ^xff=[0-9a-f.:]+\; ]] && echo 200)" 200 "Traefik: a app recebe o endereço mesmo com Connection a nomeá-lo ($r)"
  c="$(entra c2 "$T")"; diz "$c" 200 "Traefik, com o cliente 1 esgotado, o cliente 2 entra: HTTP $c"

  F="http://$N-frente/auth/v1"
  senha="${ROTAS[1]}"
  atras() { # atras <label> <trusted> <front line> <expect for c1> <expect for c2>
    zera; traefik "$2"; frente "$3"
    local n c
    n="$(conta c1 "$F" "$senha" limpo)"; diz "$n" "$4" "atrás de outro proxy, $1: cliente 1, passaram $n de 60"
    c="$(entra c2 "$F")"; diz "$c" "$5" "atrás de outro proxy, $1: cliente 2 entra a seguir? HTTP $c"
    n="$(conta c1 "$F" "$senha" forjado)"; diz "$n" "$4" "atrás de outro proxy, $1: cliente 1 a inventar cabeçalhos, passaram mais $n"
  }
  atras "sem endereços confiáveis" "" "" teto -
  atras "confiável e a escrever X-Real-IP" "$FRENTE_IP" 'proxy_set_header X-Real-IP $remote_addr;' teto 200
  atras "confiável mas só com X-Forwarded-For" "$FRENTE_IP" "" - -

  # ── Second factor, in that same design: whoever has the password, one account ──
  # GoTrue only judges a code when challenge and verify come from the same address, so both
  # go through the edge, and what counts is the codes JUDGED, not the requests sent.
  SEGREDO="$(post /factors '{"factor_type":"totp","friendly_name":"dono"}' "$TOKEN" | tee "$tmp/fator.json" | json secret)"
  FATOR="$(json id <"$tmp/fator.json")"
  totp() {
    python3 -I -c 'import base64,hmac,struct,sys,time
k=base64.b32decode(sys.argv[1]+"="*(-len(sys.argv[1])%8))
h=hmac.new(k,struct.pack(">Q",int(time.time())//30),"sha1").digest(); o=h[-1]&15
print("%06d"%((struct.unpack(">I",h[o:o+4])[0]&0x7fffffff)%1000000))' "$SEGREDO"
  }
  DESAFIO="$(post "/factors/$FATOR/challenge" '{}' "$TOKEN" | json id)"
  DONO="$(post "/factors/$FATOR/verify" "{\"challenge_id\":\"$DESAFIO\",\"code\":\"$(totp)\"}" "$TOKEN" | json access_token)"
  [ -n "$DONO" ] || { echo "  ✗ o dono não entrou com o segundo fator"; exit 1; }
  limpa_travao() { if [ ${#HOOK[@]} -gt 0 ]; then sql -c 'delete from public.auth_mfa_attempts'; fi; }
  cat >"$tmp/codigos.sh" <<'CODIGOS'
# codigos.sh <url> <token> <challenge> <n> <code> -> prints one status per try; X-Real-Ip forged
curl -ksS -m 10 -o /tmp/r.$4 -w '%{http_code}' --connect-to "crm.example.test:443:$TRAEFIK_HOSTNAME:443" \
  -H "Host: crm.example.test" -H "X-Real-Ip: 198.51.100.$4" -H "Connection: X-Real-Ip" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $2" -d "{\"challenge_id\":\"$3\",\"code\":\"$5\"}" "$1"
grep -q mfa_verification_failed /tmp/r.$4 && echo " avaliado" || echo " recusado"
CODIGOS
  docker cp "$tmp/codigos.sh" $N-c1:/tmp/codigos.sh >/dev/null
  zera; traefik "$FRENTE_IP"; frente ""
  ATACANTE="$(post '/token?grant_type=password' '{"email":"mfa@example.test","password":"Invented-pass-123"}' | json access_token)"
  pede() { docker exec -e TRAEFIK_HOSTNAME=$N-traefik $N-c1 curl -ksS -m 10 -H 'Content-Type: application/json' \
    ${3:+-H "Authorization: Bearer $3"} -d "$2" "$F$1"; }
  DESAFIO="$(pede "/factors/$FATOR/challenge" '{}' "$ATACANTE" | json id)"
  # 000000 stands for a wrong guess.
  rajada() { # rajada <parallel> -> codes judged out of 60
    docker exec -e TRAEFIK_HOSTNAME=$N-traefik $N-c1 sh -c \
      "seq 1 60 | xargs -P $1 -I{} sh /tmp/codigos.sh '$F/factors/$FATOR/verify' '$ATACANTE' '$DESAFIO' {} 000000" |
      grep -c avaliado
  }
  for par in 1 10; do
    limpa_travao; zera
    n="$(rajada $par)"
    marca='✗'; if [ "$n" -ge 1 ] && [ "$n" -le 5 ]; then marca='✓'; else FALHAS=$((FALHAS + 1)); fi
    echo "  $marca segundo fator, X-Real-Ip novo a cada pedido, $par de cada vez: $n códigos avaliados em 60"
  done
  certo() { docker exec -e TRAEFIK_HOSTNAME=$N-traefik $N-c1 sh /tmp/codigos.sh \
    "$F/factors/$FATOR/verify" "$ATACANTE" "$DESAFIO" 7 "$(totp)" | cut -d' ' -f1; }
  c="$(certo)"; diz "$([ "$c" = 429 ] && echo 200)" 200 "travado, nem o código certo passa: HTTP $c"
  c="$(curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $DONO" "$DIRETO/user")"
  diz "$c" 200 "a sessão que o dono já tinha continua viva: HTTP $c"
  antes="$(sql -c 'select coalesce(sum(failures),0) from public.auth_mfa_attempts' 2>/dev/null)"
  c="$(pede "/factors/$FATOR/verify" "{\"challenge_id\":\"$DESAFIO\",\"code\":\"000000\"}" | grep -o '"code":[0-9]*' | cut -d: -f2)"
  depois="$(sql -c 'select coalesce(sum(failures),0) from public.auth_mfa_attempts' 2>/dev/null)"
  diz "$([ "$c" = 401 ] && [ "$antes" = "$depois" ] && echo 200)" 200 "sem a senha (sem sessão): HTTP $c e o contador não mexe"
  sql -c "update public.auth_mfa_attempts set window_started_at = now() - interval '5 minutes'" 2>/dev/null
  zera
  c="$(certo)"; diz "$c" 200 "passados os 5 minutos, o código certo entra: HTTP $c"
  sql -c 'drop function if exists public.fn_mfa_verification_attempt(jsonb)' 2>/dev/null
  zera
  # The sign-in above dropped every aal1 session: a new one, and a new challenge.
  ATACANTE="$(post '/token?grant_type=password' '{"email":"mfa@example.test","password":"Invented-pass-123"}' | json access_token)"
  DESAFIO="$(pede "/factors/$FATOR/challenge" '{}' "$ATACANTE" | json id)"
  c="$(certo)"; diz "$([ "$c" = 500 ] && echo 200)" 200 "sem a função na base nem o código certo passa (falha fechada): HTTP $c"
fi

[ "$FALHAS" = 0 ] && echo "ok$([ -n "$TRAEFIK_MEDIDO" ] || echo ' (Traefik NÃO medido)')" || { echo "$FALHAS falha(s)"; exit 1; }
