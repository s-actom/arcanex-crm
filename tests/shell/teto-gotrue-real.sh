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
  docker rm -fv $N-db $N-auth $N-envoy $N-caddy $N-npm $N-traefik $N-frente $N-c1 $N-c2 >/dev/null 2>&1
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
docker exec $N-db psql -U postgres -qc 'create schema auth'
run --name $N-auth -p 127.0.0.1::9999 -e GOTRUE_DB_DRIVER=postgres \
  -e "DATABASE_URL=postgres://postgres:postgres@$N-db:5432/postgres?sslmode=disable&search_path=auth" \
  -e GOTRUE_API_HOST=0.0.0.0 -e PORT=9999 -e API_EXTERNAL_URL=http://localhost -e GOTRUE_SITE_URL=http://localhost \
  -e GOTRUE_JWT_SECRET=invented-jwt-secret-for-a-throwaway-container -e GOTRUE_MAILER_AUTOCONFIRM=true \
  -e GOTRUE_MFA_TOTP_ENROLL_ENABLED=true -e GOTRUE_MFA_TOTP_VERIFY_ENABLED=true \
  -e "GOTRUE_RATE_LIMIT_HEADER=$HEADER" "$GOTRUE"
# Stands for Envoy: strips the prefix and hands the request to GoTrue, headers untouched.
printf '{\n\tadmin off\n}\n:8000 {\n\thandle_path /auth/v1/* {\n\t\treverse_proxy %s-auth:9999\n\t}\n}\n' $N >"$tmp/envoy"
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

porta() { docker port "$N-$1" "$2" | head -1 | sed 's/.*://'; }
DIRETO="http://127.0.0.1:$(porta auth 9999/tcp)"
CADDY_URL="http://127.0.0.1:$(porta caddy 80/tcp)/auth/v1"
NPM_URL="http://127.0.0.1:$(porta npm 80/tcp)/auth/v1"
for _ in $(seq 1 90); do curl -fsS -m 2 "$DIRETO/health" >/dev/null 2>&1 && break; sleep 1; done
sleep 2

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
    n="$(passam "${borda#*|}" "$caminho" "$corpo" "$token")"
    if [[ "$n" =~ ^[0-9]+$ ]] && [ "$n" -le 32 ]; then marca='✓'; else marca='✗'; FALHAS=$((FALHAS + 1)); fi
    echo "  $marca ${borda%|*}, $nome: passaram $n de 60"
  done
done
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
  DIRETO="http://127.0.0.1:$(porta auth 9999/tcp)"
  for _ in $(seq 1 90); do curl -fsS -m 2 "$DIRETO/health" >/dev/null 2>&1 && break; sleep 1; done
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
  [ "$3" = forjado ] && forjado="-H X-Real-Ip:198.51.100.$n -H X-Arcanex-Client-Ip:198.51.100.$n -H X-Forwarded-For:198.51.100.$n"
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
fi

[ "$FALHAS" = 0 ] && echo "ok$([ -n "$TRAEFIK_MEDIDO" ] || echo ' (Traefik NÃO medido)')" || { echo "$FALHAS falha(s)"; exit 1; }
