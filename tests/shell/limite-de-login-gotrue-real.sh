#!/usr/bin/env bash
# The per-account limit of password and second factor attempts (9791, 9854), against the real GoTrue:
# a stranger's wrong passwords hold the account, and the owner still gets in from a network the
# account already used.
# Not part of `test:shell`: it needs Docker and both images already on the machine (never pulls).
#
#   bash tests/shell/limite-de-login-gotrue-real.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG="${PG_IMAGE:-mirror.gcr.io/pgvector/pgvector:pg17}"
GOTRUE=supabase/gotrue:v2.196.0
for i in "$PG" "$GOTRUE"; do
  docker image inspect "$i" >/dev/null 2>&1 || { echo "falta a imagem $i: nada foi medido"; exit 2; }
done
N=exp-limite
limpa() { docker rm -fv $N-db $N-auth >/dev/null 2>&1; docker network rm $N >/dev/null 2>&1; }
trap limpa EXIT
limpa
FALHAS=0
diz() { if [ "$1" = "$2" ]; then echo "  ✓ $3"; else echo "  ✗ $3: esperava $2, veio $1"; FALHAS=$((FALHAS + 1)); fi; }
sql() { docker exec -i $N-db psql -U postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
docker network create $N >/dev/null || exit 2
docker run -d --pull=never --network $N --name $N-db --memory 256m -e POSTGRES_PASSWORD=postgres "$PG" >/dev/null || exit 2
for _ in $(seq 1 90); do docker exec $N-db psql -h 127.0.0.1 -U postgres -qc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
sql <<'SQL' || exit 2
create role anon; create role authenticated; create role service_role;
create role supabase_auth_admin login password 'postgres' createrole;
alter role supabase_auth_admin set search_path = auth;
create schema auth authorization supabase_auth_admin;
create table public.user_organizations (user_id uuid, revoked_at timestamptz);
SQL
# The two hooks exactly as the kit writes them, with its switch on or off.
auth_sobe() { # auth_sobe <true|false>
  local chaves=() linha
  while IFS= read -r linha; do
    chaves+=(-e "${linha/'${LIMITE_DE_TENTATIVAS_NO_AUTH:-false}'/$1}")
  done < <(sed -n 's/^ *\(GOTRUE_HOOK_[A-Z_]*\): *"\{0,1\}\([^"]*\)"\{0,1\}$/\1=\2/p' "$ROOT/selfhost-kit/supabase-single-server.override.yml")
  [ "${#chaves[@]}" = 8 ] || { echo "o kit devia escrever dois ganchos (4 chaves)"; exit 1; }
  docker rm -fv $N-auth >/dev/null 2>&1
  docker run -d --pull=never --network $N --memory 256m --name $N-auth -p 127.0.0.1::9999 -e GOTRUE_DB_DRIVER=postgres \
    -e "DATABASE_URL=postgres://supabase_auth_admin:postgres@$N-db:5432/postgres?sslmode=disable" \
    -e GOTRUE_API_HOST=0.0.0.0 -e PORT=9999 -e API_EXTERNAL_URL=http://localhost -e GOTRUE_SITE_URL=http://localhost \
    -e GOTRUE_JWT_SECRET=invented-jwt-secret-for-a-throwaway-container -e GOTRUE_MAILER_AUTOCONFIRM=true \
    -e GOTRUE_MFA_TOTP_ENROLL_ENABLED=true -e GOTRUE_MFA_TOTP_VERIFY_ENABLED=true "${chaves[@]}" "$GOTRUE" >/dev/null
  U="http://127.0.0.1:$(docker port $N-auth 9999/tcp | head -1 | sed 's/.*://')"
  for _ in $(seq 1 90); do curl -fsS -m 2 "$U/health" >/dev/null 2>&1 && return; sleep 1; done
  echo "o GoTrue não subiu"; exit 2
}
auth_sobe false
for m in 9791 9843 9854; do sql <"$(ls "$ROOT"/supabase/migrations/*_"${m}"_*.sql)" >/dev/null || { echo "a migração $m não aplicou"; exit 2; }; done
auth_sobe true

json() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p"; }
post() { curl -sS -m 10 -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} -d "$2" "$U$1"; }
http() { curl -sS -m 10 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} -d "$2" "$U$1"; }
entra() { http '/token?grant_type=password' "{\"email\":\"$1@example.test\",\"password\":\"$2\"}"; }
CERTA=Invented-pass-123
for quem in dono outro; do post /signup "{\"email\":\"$quem@example.test\",\"password\":\"$CERTA\"}" >/dev/null; done
diz "$(entra dono $CERTA)" 200 "ganchos ligados: a senha certa entra"
sql -c "select public.fn_remember_network(id, 'rede-de-casa') from auth.users where email = 'dono@example.test'" >/dev/null
for _ in 1 2 3 4 5; do entra dono errada-Aa1 >/dev/null; done
diz "$(entra dono $CERTA)" 400 "cinco senhas erradas de um estranho: a conta fica presa, mesmo com a senha certa"
diz "$(entra outro $CERTA)" 200 "a outra conta não sente"
sql -c "select public.fn_let_known_network_in('dono@example.test', 'rede-de-estranho')" >/dev/null
diz "$(entra dono $CERTA)" 400 "uma rede que a conta nunca usou não abre nada"
sql -c "select public.fn_let_known_network_in('dono@example.test', 'rede-de-casa')" >/dev/null
diz "$(entra dono errada-Aa1)" 400 "da rede conhecida, a senha errada continua errada"
diz "$(entra dono $CERTA)" 200 "da rede conhecida, o dono entra enquanto a conta está presa"
sql -c "update public.auth_tentativas set passe_ate = now()" >/dev/null
diz "$(entra dono $CERTA)" 400 "acabado o passe, a conta volta a estar presa"

TOKEN="$(post '/token?grant_type=password' "{\"email\":\"outro@example.test\",\"password\":\"$CERTA\"}" | json access_token)"
FATOR_JSON="$(post /factors '{"factor_type":"totp","friendly_name":"x"}' "$TOKEN")"
FATOR="$(printf '%s' "$FATOR_JSON" | json id)"; SEGREDO="$(printf '%s' "$FATOR_JSON" | json secret)"
totp() {
  python3 -I -c 'import base64,hmac,struct,sys,time
k=base64.b32decode(sys.argv[1]+"="*(-len(sys.argv[1])%8))
h=hmac.new(k,struct.pack(">Q",int(time.time())//30),"sha1").digest(); o=h[-1]&15
print("%06d"%((struct.unpack(">I",h[o:o+4])[0]&0x7fffffff)%1000000))' "$SEGREDO"
}
codigo() { http "/factors/$FATOR/verify" "{\"challenge_id\":\"$DESAFIO\",\"code\":\"$1\"}" "$TOKEN"; }
DESAFIO="$(post "/factors/$FATOR/challenge" '{}' "$TOKEN" | json id)"
for _ in 1 2 3; do codigo 000000 >/dev/null; done
diz "$(codigo "$(totp)")" 429 "três códigos errados: nem o certo passa"
diz "$(curl -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$U/user")" 200 "e a sessão que já existia continua viva"
sql -c "update public.auth_tentativas set bloqueado_ate = now() where tipo = 'mfa'" >/dev/null
diz "$(codigo "$(totp)")" 200 "passado o minuto, o código certo entra"
sql -c 'drop function public.fn_limite_de_tentativas_do_auth(jsonb)' >/dev/null
diz "$(entra outro $CERTA)" 500 "gancho ligado sem a função: ninguém entra (por isso o kit pergunta primeiro)"
[ "$FALHAS" = 0 ] && echo ok || { echo "$FALHAS falha(s)"; exit 1; }
