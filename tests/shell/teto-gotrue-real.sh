#!/usr/bin/env bash
# How many guesses a stranger gets through the public edge, counted against the real GoTrue.
# Not part of `test:shell`: it needs Docker and these images already on the machine (never pulls).
#
#   bash tests/shell/teto-gotrue-real.sh
#   CADDYFILE=<old> OVERRIDE=<old> bash tests/shell/teto-gotrue-real.sh   # to see it fail
#
# Two edges: the kit's Caddy, reached from the host (a small IPv4 bridge network, so the
# source is the Docker gateway), and an nginx with the X-Real-IP line of Nginx Proxy
# Manager's proxy.conf. Traefik writes the same header; it is not run here.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CADDYFILE="${CADDYFILE:-$ROOT/Caddyfile.single-server}"
OVERRIDE="${OVERRIDE:-$ROOT/selfhost-kit/supabase-single-server.override.yml}"
PG="${PG_IMAGE:-mirror.gcr.io/pgvector/pgvector:pg17}"
GOTRUE=supabase/gotrue:v2.196.0
CADDY=caddy:2-alpine
NGINX=nginx:1.30-alpine
for i in "$PG" "$GOTRUE" "$CADDY" "$NGINX"; do
  docker image inspect "$i" >/dev/null 2>&1 || { echo "falta a imagem $i: nada foi medido"; exit 2; }
done
N=exp-teto
tmp="$(mktemp -d)"
limpa() {
  docker rm -fv $N-db $N-auth $N-envoy $N-caddy $N-npm >/dev/null 2>&1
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
docker network create $N >/dev/null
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
[ "$FALHAS" = 0 ] && echo "ok" || { echo "$FALHAS falha(s)"; exit 1; }
