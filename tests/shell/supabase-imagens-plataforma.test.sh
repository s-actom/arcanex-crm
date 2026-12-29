#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
cat > "$TMP/compose.yml" <<'YAML'
services:
  studio:
    image: supabase/studio:2026.09.07-sha-7996410
  api-gw:
    image: envoyproxy/envoy:v1.39.1
  auth:
    image: supabase/gotrue:v2.196.0
  rest:
    image: postgrest/postgrest:v14.17
  realtime:
    image: supabase/realtime:v2.134.10
  storage:
    image: supabase/storage-api:v1.74.0
  imgproxy:
    image: darthsim/imgproxy:v3.31.4
  meta:
    image: supabase/postgres-meta:v0.99.0
  functions:
    image: supabase/edge-runtime:v1.76.2
  db:
    image: supabase/postgres:17.6.1.136
  supavisor:
    image: supabase/supavisor:2.9.12
YAML
cp "$TMP/compose.yml" "$TMP/compose-oficial.yml"
cat > "$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *releases/latest*) printf '%s' '{"tag_name":"v1.66.1"}'; exit 0 ;;
  *ghcr.io/token*) printf '%s' '{"token":"teste"}'; exit 0 ;;
  *ghcr.io/v2/*) printf 200; exit 0 ;;
  *raw.githubusercontent.com/supabase/supabase/self-hosted/v0.8.1/docker/docker-compose.yml*) ;;
  *) exit 81 ;;
esac
dest=''
while [ "$#" -gt 0 ]; do
  [ "$1" = -o ] && { shift; dest="$1"; }
  shift
done
[ -n "$dest" ] && cp "$COMPOSE_FIXTURE" "$dest"
STUB
chmod +x "$TMP/bin/curl"
export PATH="$TMP/bin:$PATH" COMPOSE_FIXTURE="$TMP/compose.yml"
source "$ROOT/selfhost-kit/_common.sh"
source "$ROOT/selfhost-kit/_supabase-images.sh"
manifesto_tem_plataforma() {
  printf '%s %s\n' "$1" "$2" >> "$TMP/probes"
  [ "${TEST_BAD_IMAGE:-}" != "$1" ]
}
# As imagens desta máquina não podem decidir o resultado: só TEST_LOCAL conta como já baixada.
docker() {
  if [ "${1:-} ${2:-}" = 'image inspect' ]; then
    [ "${!#}" = "${TEST_LOCAL:-}" ] && printf 'linux/arm64\n'
    return
  fi
  command docker "$@"
}
ok() { local name="$1"; shift; "$@" >"$TMP/out" 2>&1 || { echo "✗ $name: $(<"$TMP/out")"; exit 1; }; echo "✓ $name"; }
reject() { local name="$1"; shift; if "$@" >"$TMP/out" 2>&1; then echo "✗ $name aceito"; exit 1; fi; echo "✓ $name"; }

ok 'as 11 imagens da ref pinada são descobertas do Compose' preflight_supabase_da_ref self-hosted/v0.8.1 linux/arm64
test "$(wc -l < "$TMP/probes")" -eq 11 || { echo '✗ não sondou as 11 imagens'; exit 1; }
grep -q 'supabase/postgres:17.6.1.136 linux/arm64' "$TMP/probes"

: > "$TMP/probes"
TEST_LOCAL=supabase/postgres:17.6.1.136
ok 'imagem já baixada não gasta o limite do registro' preflight_supabase_da_ref self-hosted/v0.8.1 linux/arm64
test "$(wc -l < "$TMP/probes")" -eq 10 || { echo '✗ sondou de novo a imagem local'; exit 1; }
: > "$TMP/probes"
preflight_supabase_da_ref self-hosted/v0.8.1 linux/amd64 && grep -q 'supabase/postgres:17.6.1.136 linux/amd64' "$TMP/probes" \
  || { echo '✗ imagem local de outra plataforma passou sem sonda'; exit 1; }
unset TEST_LOCAL; : > "$TMP/probes"

printf '  adicional:\n    image: exemplo/novo-servico:1.0.0\n' >> "$TMP/compose.yml"
: > "$TMP/probes"
ok 'a 12ª imagem nova é sondada sem lista manual' preflight_supabase_da_ref self-hosted/v0.8.1 linux/arm64
test "$(wc -l < "$TMP/probes")" -eq 12 || { echo '✗ a 12ª imagem ficou de fora'; exit 1; }
grep -q 'exemplo/novo-servico:1.0.0 linux/arm64' "$TMP/probes"

TEST_BAD_IMAGE=exemplo/novo-servico:1.0.0
reject 'nova imagem sem ARM64 bloqueia a ref' preflight_supabase_da_ref self-hosted/v0.8.1 linux/arm64
unset TEST_BAD_IMAGE
printf '  quebrado:\n    image: "bad@@@"\n' >> "$TMP/compose.yml"
reject 'referência de imagem malformada bloqueia' preflight_supabase_da_ref self-hosted/v0.8.1 linux/arm64
reject 'ref não pinada bloqueia' preflight_supabase_da_ref main linux/arm64

# Without the plugin the Compose file is not at fault: the message names what is missing.
printf '#!/bin/sh\nexit 1\n' > "$TMP/bin/docker"; chmod +x "$TMP/bin/docker"
reject 'sem "docker compose" bloqueia' preflight_supabase_da_ref self-hosted/v0.8.1 linux/arm64
grep -q 'Falta o "docker compose"' "$TMP/out" && ! grep -q 'inválido' "$TMP/out" \
  || { echo "✗ a mensagem não diz que falta o docker compose: $(<"$TMP/out")"; exit 1; }
rm "$TMP/bin/docker"

installer="$(<"$ROOT/selfhost-kit/install-single-server.sh")"
before="${installer%%preflight_supabase_da_ref *}"
test "$before" != "$installer" || { echo '✗ instalador não chama pré-voo Supabase'; exit 1; }
case "$before" in
  *'mkdir -p "$RUNTIME_DIR"'*|*'docker network create'*|*'sh "$setup_tmp"'*|*'OWNER_PASSWORD'*'openssl rand'*)
    echo '✗ estado criado antes da sonda'; exit 1 ;;
esac
echo '✓ sonda antecede .runtime, rede e setup oficial'

# Execução real do instalador numa árvore descartável: a 11ª imagem não tem
# ARM64. A recusa deve vir antes de criar .runtime, rede ou credenciais.
mkdir -p "$TMP/instalador/selfhost-kit"
cp "$ROOT/selfhost-kit/install-single-server.sh" \
  "$ROOT/selfhost-kit/_common.sh" \
  "$ROOT/selfhost-kit/_manifestos.sh" \
  "$ROOT/selfhost-kit/_supabase-images.sh" \
  "$ROOT/selfhost-kit/_i18n.sh" "$TMP/instalador/selfhost-kit/"
. "$ROOT/tests/shell/_publicado.sh"; arvore_publicada "$TMP/instalador"
cat > "$TMP/bin/uname" <<'STUB'
#!/usr/bin/env bash
[ "$*" = -m ] && { printf 'aarch64\n'; exit 0; }
exec /usr/bin/uname "$@"
STUB
cat > "$TMP/bin/docker" <<'STUB'
#!/usr/bin/env bash
[ -z "${DOCKER_LOG:-}" ] || printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$1" in
  compose) exec /usr/bin/docker "$@" ;;
  info|ps) exit 0 ;;
esac
if [ "$1 $2 $3" = 'buildx imagetools inspect' ]; then
  case " $* " in
    *' --raw '*) printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}';;
    *' supabase/supavisor:2.9.12 '*) printf 'linux/amd64\n';;
    *) printf 'linux/amd64\nlinux/arm64\n';;
  esac
  exit 0
fi
exit 91
STUB
chmod +x "$TMP/bin/uname" "$TMP/bin/docker"
DOCKER_LOG="$TMP/docker-log" \
  COMPOSE_FIXTURE="$TMP/compose-oficial.yml" \
  ARCANEX_RELEASES_LATEST_URL=https://example.invalid/releases/latest \
  bash "$TMP/instalador/selfhost-kit/install-single-server.sh" \
    --domain crm.example.com >"$TMP/instalador-out" 2>&1 \
  && { echo '✗ instalador aceitou Supabase sem ARM64'; exit 1; }
test ! -e "$TMP/instalador/.runtime" || { echo '✗ criou .runtime antes da recusa'; exit 1; }
test ! -e "$TMP/instalador/.env" || { echo '✗ criou credenciais antes da recusa'; exit 1; }
! grep -Eq 'network create| compose .*up|setup.sh' "$TMP/docker-log" || { echo '✗ alterou Docker antes da recusa'; exit 1; }
grep -q 'Imagens do Supabase incompletas' "$TMP/instalador-out" || { echo '✗ recusa não explicou Supabase'; exit 1; }
echo '✓ instalador recusa em árvore limpa sem criar estado'

# A ref do Supabase é conferida quando ela MUDA (a pinagem exata está em
# single-server-installer.test.sh), nunca na promoção de `stable`: ali uma falha
# de rede ou uma imagem upstream sem arm64 seguraria a release de todos.
workflow="$(<"$ROOT/.github/workflows/publish-image.yml")"
case "$workflow" in
  *'preflight_supabase_da_ref'*) echo '✗ a release depende da sonda de rede do Supabase'; exit 1 ;;
  *) echo '✓ a promoção de stable não depende da sonda do Supabase' ;;
esac
