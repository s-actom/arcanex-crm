#!/usr/bin/env bash
# A new installation runs a PUBLISHED version: code, baseline and the five images
# of the same release. The installer used to leave the code on main while pinning
# the images of the last tag.
#
# The repository is a local one reached by file://; docker, curl, apt-get, crontab,
# sudo and uname are doubles. No container, no network, nothing outside the sandbox.
#
#   bash tests/shell/instalacao-versao-publicada.test.sh
set -uo pipefail

unset $(git rev-parse --local-env-vars)
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
NS="$(sed -n 's/^IMG_NS="\(.*\)"$/\1/p' "$REPO_ROOT/selfhost-kit/_common.sh")"
WORK="$(cd "$(mktemp -d)" && pwd -P)"
[ -n "$WORK" ] && [ -d "$WORK" ] && [ "$WORK" != / ] || { echo "abortado: sem sandbox" >&2; exit 1; }
trap '[ "${DK_KEEP:-0}" = 1 ] || rm -rf "$WORK"' EXIT

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export GIT_CONFIG_GLOBAL="$WORK/gitconfig" GIT_CONFIG_NOSYSTEM=1
printf '[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n' > "$GIT_CONFIG_GLOBAL"
unset APP_IMAGE WACALLS_IMAGE REPO_URL REPO_DIR ARCANEX_BUILD_LOCAL ARCANEX_IDIOMA_CLI SUPABASE_ACCESS_TOKEN \
  NEXT_PUBLIC_SUPABASE_URL WAHA_IMAGE REVERSE_PROXY ARCANEX_PACOTES_INSTALADOS ARCANEX_RELEASES_LATEST_URL

FAILS=0
check() {  # check <description> <command...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else
    printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1))
    [ -f "${OUT:-}" ] && tail -15 "$OUT" | sed 's/^/      | /'
  fi
}
nao() { ! "$@"; }

# ── Doubles ──────────────────────────────────────────────────────────────────
REAL_UNAME="$(command -v uname)"
REAL_CURL="$(command -v curl)"
BIN="$WORK/bin"; mkdir -p "$BIN"
cat > "$BIN/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "${1:-}" in
  info) [ "${DOCKER_SEM_DAEMON:-0}" = 1 ] || [ "${DOCKER_MUDO:-0}" = 1 ] && exit 1; exit 0 ;;
  ps) [ "${DOCKER_MUDO:-0}" = 1 ] && exit 1
    # CONTENTORES_APOS only exist once something ran `up` (SUBIU is the trace of it).
    [ ! -f "${SUBIU:-/nao-ha}" ] || CONTENTORES_DE="${CONTENTORES_APOS:-}"
    [ -z "${CONTENTORES_DE:-}" ] || case "$*" in *compose.project=*) printf '%s\n' "$CONTENTORES_DE" ;; esac; exit 0 ;;
  image) printf 'registry.local/app@sha256:abc\n'; exit 0 ;;
  buildx) exit 0 ;;
esac
case "$*" in *compose*" up "*) [ -z "${SUBIU:-}" ] || : > "$SUBIU" ;; esac
case "$*" in
  *LC_MESSAGES=C*) [ "${FALHA_BASELINE:-0}" = 1 ] && exit 1; exit 0 ;;
  *baseline.sql*) exit 0 ;;
  *pg_dump*|*" -f /acl.sql"*) printf '%s\n' '-- arcanex-porta: abaixo' 'GRANT USAGE ON SCHEMA public TO authenticated;'; exit 0 ;;
  *psql*)
    if [ "${FALHA_BOOTSTRAP:-0}" = 1 ] && grep -q 'declare v_org' 2>/dev/null; then exit 1; fi
    exit 0 ;;
esac
case "${1:-}" in
  compose) case "$*" in *" exec "*) printf 'healthy\n{"data":{"status":"healthy"}}\n' ;; esac ;;
esac
exit 0
STUB
# FALTA="<image>:<code>" makes one of the five images answer something else than 200, in every
# version; FALTA_EM="<version>:<image>:<code> ..." does it for one version only.
cat > "$BIN/curl" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CURL_LOG"
case "$*" in
  *ghcr.io/token*) printf '{"token":"duble"}' ;;
  *ghcr.io/v2/*)
    url="${*##* }"; img="${url#*/v2/*/}"; img="${img%%/manifests/*}"
    ver="${url##*/}"; ver="${ver#v}"
    for f in ${FALTA_EM:-}; do
      case "$f" in "$ver:$img:"*) printf '%s' "${f##*:}"; [ "${f##*:}" != 000 ] || exit 7; exit 0 ;; esac
    done
    if [ "${url##*/}" = "${FALTA_TAG:-}" ]; then printf 404
    elif [ "${FALTA%%:*}" = "$img" ]; then printf '%s' "${FALTA##*:}"; [ "${FALTA##*:}" != 000 ] || exit 7
    else printf 200; fi ;;
  *api.github.com*) exit 22 ;;
  *releases*) cat "${RELEASE_JSON:-/dev/null}" ;;
  */auth/v1/verify*) printf '{"msg":"Verify requires a verification type"}\n400' ;;
  *) printf 200 ;;
esac
STUB
cat > "$BIN/apt-get" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$APT_LOG"; exit 0
STUB
cat > "$BIN/sudo" <<'STUB'
#!/usr/bin/env bash
exit 1
STUB
cat > "$BIN/crontab" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in
  -l) [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB"; exit 0 ;;
  -)  cat > "$FAKE_CRONTAB" ;;
esac
exit 0
STUB
cat > "$BIN/sleep" <<'STUB'
#!/bin/sh
exit 0
STUB
cat > "$BIN/uname" <<STUB
#!/usr/bin/env bash
[ "\$*" = "-m" ] && { printf '%s\n' "\${ARQ:-x86_64}"; exit 0; }
[ "\$*" = "-s" ] && { printf 'Linux\n'; exit 0; }
exec "$REAL_UNAME" "\$@"
STUB
# CORTAR=falha|mata|termina: the checkout of a tag stops halfway, leaving what a killed git
# leaves (lock, one file of the new version cut short), and the .env files seen at that moment.
REAL_GIT="$(command -v git)"
cat > "$BIN/git" <<STUB
#!/usr/bin/env bash
if [ -n "\${CORTAR:-}" ]; then
  case "\$*" in *" checkout "*refs/tags/*)
    d="\$2"; ref="\${@: -1}"
    : > "\$d/.git/index.lock"
    "$REAL_GIT" -C "\$d" show "\$ref:supabase/baseline.sql" | head -c 9 > "\$d/supabase/baseline.sql"
    [ -z "\${VISTOS:-}" ] || ls -l "\$d"/.env* > "\$VISTOS" 2>/dev/null
    case "\$CORTAR" in mata) kill -9 \$PPID ;; termina) kill -TERM \$PPID ;; esac
    echo 'fatal: cut short' >&2; exit 128 ;;
  esac
fi
exec "$REAL_GIT" "\$@"
STUB
# Single-server reads the RAM from /proc/meminfo: the same answer on any host.
REAL_AWK="$(command -v awk)"
cat > "$BIN/awk" <<STUB
#!/usr/bin/env bash
case "\$*" in */proc/meminfo*) echo 8000000 ;; *) exec "$REAL_AWK" "\$@" ;; esac
STUB
chmod +x "$BIN"/*
. "$REPO_ROOT/tests/shell/_banco-responde.sh"; banco_responde "$BIN"

mkjwt() {
  local payload; payload="$(printf '{"iss":"supabase","ref":"abcdefghijklmnop","role":"%s"}' "$1" \
    | base64 | tr -d '\n' | tr '+/' '-_' | tr -d '=')"
  printf 'eyJhbGciOiJIUzI1NiJ9.%s.assinatura' "$payload"
}
config_env() {  # the answers of an unattended installation, without any image
  cat <<ENV
DOMAIN='crm.exemplo.com.br'
ACME_EMAIL='eu@exemplo.com.br'
NEXT_PUBLIC_SUPABASE_URL='https://abcdefghijklmnop.supabase.co'
NEXT_PUBLIC_SUPABASE_ANON_KEY='$(mkjwt anon)'
SUPABASE_SERVICE_ROLE_KEY='$(mkjwt service_role)'
SUPABASE_DB_URL='postgresql://postgres.abcdefghijklmnop:x@aws-1-sa-east-1.pooler.supabase.com:5432/postgres'
ANTHROPIC_API_KEY='sk-ant-teste'
OWNER_EMAIL='eu@exemplo.com.br'
OWNER_PASSWORD='senha12345'
ENV
}

# ── Repositories ─────────────────────────────────────────────────────────────
kit_atual() {  # <dir>: the kit of this working tree
  rm -rf "$1/selfhost-kit"; cp -R "$REPO_ROOT/selfhost-kit" "$1/selfhost-kit"
}
kit_duplo() {  # <dir>: a kit that only records who was called, with what
  local s
  rm -rf "$1/selfhost-kit"; mkdir -p "$1/selfhost-kit"
  for s in install.sh install-single-server.sh; do
    cat > "$1/selfhost-kit/$s" <<'DUPLO'
#!/usr/bin/env bash
{ printf 'script=%s\nargs=%s\nbase=%s\n' "$(basename "$0")" "$*" "$(cat supabase/baseline.sql)"
  printf 'idioma=%s\nrelease=%s\n' "${ARCANEX_IDIOMA_CLI:-}" "${ARCANEX_RELEASES_LATEST_URL:-}"; } > "$REC"
DUPLO
  done
}
publicar() {  # <work> <tag> <baseline> <atual|duplo>
  "kit_$4" "$1"
  echo "$3" > "$1/supabase/baseline.sql"
  git -C "$1" add -A && git -C "$1" commit --allow-empty -qm "$2" && git -C "$1" tag "$2"
  git -C "$1" push -q origin main --tags
}
# origin_novo <name>: v1.2.0, v1.3.3 (double kits), two test tags, main ahead with this kit.
origin_novo() {
  ORIGIN="$WORK/$1/origin.git"; SEMENTE="$WORK/$1/semente"
  mkdir -p "$WORK/$1"
  git init -q --bare "$ORIGIN"
  git clone -q "$ORIGIN" "$SEMENTE" 2>/dev/null
  mkdir -p "$SEMENTE/supabase"; : > "$SEMENTE/docker-compose.prod.yml"
  printf '.env*\n' > "$SEMENTE/.gitignore"
  publicar "$SEMENTE" v1.2.0 "select '1.2.0';" duplo
  publicar "$SEMENTE" v1.3.3 "select '1.3.3';" duplo
  git -C "$SEMENTE" tag v9.9.9-teste; git -C "$SEMENTE" tag v1.4.0-rc1
  git -C "$SEMENTE" push -q origin --tags
  kit_atual "$SEMENTE"; echo "select 'main';" > "$SEMENTE/supabase/baseline.sql"
  git -C "$SEMENTE" add -A && git -C "$SEMENTE" commit -qm ahead && git -C "$SEMENTE" push -q origin main
}
clonar() {  # <name> [git clone options...]
  CASO="$WORK/$1"; CRM="$CASO/crm"; shift
  mkdir -p "$CASO"
  git clone -q "$@" "file://$ORIGIN" "$CRM" 2>/dev/null
}

# rodar <dir> <script> [VAR=value...] [-- args...]  → OUT, RC, DOCKERLOG
rodar() {
  local dir="$1" script="$2"; shift 2
  local -a vars=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do vars+=("$1"); shift; done
  [ $# -eq 0 ] || shift
  OUT="$CASO/saida.txt"; DOCKERLOG="$CASO/docker.log"; APTLOG="$CASO/apt.log"; CURLLOG="$CASO/curl.log"; REC="$CASO/rec"
  rm -f "$DOCKERLOG" "$APTLOG" "$CURLLOG" "$REC"; : > "$DOCKERLOG"; : > "$APTLOG"; : > "$CURLLOG"
  RC=0
  ( cd "$dir" && env PATH="$BIN:$PATH" DOCKER_LOG="$DOCKERLOG" APT_LOG="$APTLOG" CURL_LOG="$CURLLOG" \
      REC="$REC" FAKE_CRONTAB="$CASO/crontab" ${vars[@]+"${vars[@]}"} \
      bash "$script" "$@" ) < /dev/null > "$CASO/bruto.txt" 2>&1 || RC=$?
  sed -E $'s/\x1b\\[[0-9;]*m//g' "$CASO/bruto.txt" > "$OUT"
}
valor() { sed -n "s/^$1=//p" "$CRM/.env" 2>/dev/null | tail -1 | tr -d "\"'"; }
cabeca() { git -C "$CRM" rev-parse HEAD; }
na_etiqueta() { [ "$(cabeca)" = "$(git -C "$CRM" rev-parse "$1^{commit}" 2>/dev/null)" ]; }
cinco_em() {  # <X.Y.Z>
  [ "$(valor APP_IMAGE)" = "$NS/arcanexcrm:$1" ] \
  && [ "$(valor WORKER_IMAGE)" = "$NS/arcanexcrm-worker:$1" ] \
  && [ "$(valor SCHEDULER_IMAGE)" = "$NS/arcanexcrm-scheduler:$1" ] \
  && [ "$(valor VOICE_AGENT_IMAGE)" = "$NS/arcanexcrm-voice-agent:$1" ] \
  && [ "$(valor WACALLS_IMAGE)" = "$NS/arcanexcrm-wacalls:v$1" ]
}
modo600() { [ "$(ls -l "$1" | cut -c1-10)" = "-rw-------" ]; }
sem_efeitos_docker() { ! grep -qE '(^| )(up|run|create|pull|build|exec|down|rm|volume|network)( |$)' "$DOCKERLOG"; }
# Nothing of ours was created: no .env, .runtime, partial answers, docker or apt effect.
nada_criado() {
  [ ! -e "$CRM/.env" ] && [ ! -e "$CRM/.env.partial" ] && [ ! -e "$CRM/.runtime" ] \
  && sem_efeitos_docker && [ ! -s "$APTLOG" ] && ! grep -q 'api.supabase' "$CURLLOG"
}
# The three parts of every stop: what failed, that nothing was created, how to repeat.
tres_partes() {  # <what failed> <"criado"|"alterado"> <script>
  grep -q "✖.*$1" "$OUT" && grep -q "Nada foi $2" "$OUT" && grep -q "^  cd .* && .*bash .*$3" "$OUT"
}

# ═════════════════════════════════════════════════════════════════════════════
origin_novo base

echo "── main à frente: os dois instaladores passam para a versão publicada"
clonar ahead
rodar "$CRM" selfhost-kit/install.sh ARCANEX_IDIOMA_CLI=es -- --yes
check "sai com 0" [ "$RC" -eq 0 ]
check "o código está na v1.3.3 (não em main, nem nas etiquetas de teste)" na_etiqueta v1.3.3
check "quem continuou foi o install.sh da etiqueta, com os mesmos argumentos" grep -qx 'args=--yes' "$REC"
check "a base é a da etiqueta" grep -qx "base=select '1.3.3';" "$REC"
check "o idioma escolhido não se perde no salto" grep -qx 'idioma=es' "$REC"
check "as cinco imagens são as da versão" cinco_em 1.3.3
check "o .env fica com 600" modo600 "$CRM/.env"

clonar ahead-ss
rodar "$CRM" selfhost-kit/install-single-server.sh -- --domain crm.exemplo.com.br
check "single-server: sai com 0" [ "$RC" -eq 0 ]
check "single-server: código na v1.3.3 antes de qualquer efeito" na_etiqueta v1.3.3
check "single-server: mesmo script, mesmos argumentos" grep -qx 'args=--domain crm.exemplo.com.br' "$REC"
check "single-server: cinco imagens" cinco_em 1.3.3
check "single-server: nada de .runtime nem efeitos no Docker" nao test -e "$CRM/.runtime"
check "single-server: Docker intocado" sem_efeitos_docker

clonar raso --depth 1
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "clone raso: também passa para a v1.3.3" na_etiqueta v1.3.3

echo "── fora do repositório: o clone já nasce na etiqueta"
CASO="$WORK/fora"; CRM="$CASO/cwd/arcanex-crm"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=file://$ORIGIN" -- --yes
check "sai com 0" [ "$RC" -eq 0 ]
check "clonou na v1.3.3" na_etiqueta v1.3.3
check "continuou o kit da etiqueta" grep -qx 'script=install.sh' "$REC"
check "cinco imagens no clone" cinco_em 1.3.3

echo "── GitHub inacessível"
clonar offline
git -C "$CRM" remote set-url origin "file://$WORK/nao-existe.git"
antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "install.sh sai com 1" [ "$RC" -eq 1 ]
check "nada foi criado" nada_criado
check "o código não mudou" [ "$(cabeca)" = "$antes" ]
check "três partes na mensagem" tres_partes "versões publicadas" criado 'install.sh --yes'
rodar "$CRM" selfhost-kit/install-single-server.sh -- --domain crm.exemplo.com.br
check "single-server sai com 1 sem criar nada" eval '[ "$RC" -eq 1 ] && nada_criado'
check "single-server: três partes" tres_partes "versões publicadas" criado 'install-single-server.sh --domain'

# v1.4.0 is the newest release; 1.3.3 is the one before it; the test tags stay around.
origin_novo recuo
git -C "$SEMENTE" checkout -q v1.3.3; publicar_fora() { echo "select '$1';" > "$SEMENTE/supabase/baseline.sql"; git -C "$SEMENTE" commit -qam "$1"; git -C "$SEMENTE" tag "v$1"; git -C "$SEMENTE" push -q origin "v$1"; }
publicar_fora 1.4.0; git -C "$SEMENTE" checkout -q main
limpa() { [ -z "$(git -C "$CRM" status --porcelain --untracked-files=no)" ]; }
medidas() { grep -c "ghcr.io/v2/.*/arcanexcrm/manifests/$1\$" "$CURLLOG"; }

echo "── cada uma das cinco imagens em falta na mais nova: instala a anterior"
for img in arcanexcrm arcanexcrm-worker arcanexcrm-scheduler arcanexcrm-voice-agent arcanexcrm-wacalls; do
  clonar "falta-$img"
  rodar "$CRM" selfhost-kit/install.sh "FALTA_EM=1.4.0:$img:404" -- --yes
  check "$img (404): instala a 1.3.3, código e as cinco imagens dela" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3 && cinco_em 1.3.3 && grep -qx "base=select '\''1.3.3'\'';" "$REC"'
  check "$img: diz a versão, a razão e a imagem" eval 'grep -q "Vou instalar a v1.3.3 porque a v1.4.0 ainda não tem todas as imagens.*selfhost-kit/update.sh desta instalação" "$OUT" && grep -q "$NS/$img:v\?1.4.0 (404)" "$OUT"'
done
check "nenhuma versão é medida duas vezes" eval '[ "$(medidas 1.4.0)" = 1 ] && [ "$(medidas 1.3.3)" = 1 ]'
check "etiqueta de teste nunca é candidata" nao grep -qE 'manifests/v?[0-9.]+-(rc|teste)' "$CURLLOG"

echo "── sem um 404 confirmado, para: não recua"
for falta in arcanexcrm:403 arcanexcrm-worker:000 arcanexcrm-scheduler:429 arcanexcrm-voice-agent:500 arcanexcrm-wacalls:401; do
  img="${falta%%:*}"; cod="${falta##*:}"
  clonar "erro-$cod"; antes="$(cabeca)"
  rodar "$CRM" selfhost-kit/install.sh "FALTA_EM=1.4.0:$falta" -- --yes
  check "$cod: para sem criar nada e sem mudar o código" eval '[ "$RC" -eq 1 ] && nada_criado && [ "$(cabeca)" = "$antes" ] && [ "$(medidas 1.3.3)" = 0 ]'
  check "$cod: nomeia a imagem, três partes" tres_partes "$NS/$img:v\?1.4.0 ($cod)" criado 'install.sh --yes'
done
clonar misto; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh "FALTA_EM=1.4.0:arcanexcrm:404 1.4.0:arcanexcrm-wacalls:000" -- --yes
check "404 com 000: para" eval '[ "$RC" -eq 1 ] && nada_criado && [ "$(cabeca)" = "$antes" ] && [ "$(medidas 1.3.3)" = 0 ]'
clonar anterior-000; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh "FALTA_EM=1.4.0:arcanexcrm:404 1.3.3:arcanexcrm:000" -- --yes
check "404 na mais nova e 000 na anterior: para, não salta para a 1.2.0" eval '[ "$RC" -eq 1 ] && nada_criado && [ "$(cabeca)" = "$antes" ] && [ "$(medidas 1.2.0)" = 0 ]'
check "três partes" tres_partes "1.3.3 (000)" criado 'install.sh --yes'

clonar duas
rodar "$CRM" selfhost-kit/install.sh "FALTA_EM=1.4.0:arcanexcrm:404 1.3.3:arcanexcrm-worker:404" -- --yes
check "duas incompletas: instala a terceira" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.2.0 && cinco_em 1.2.0'
check "avisa de cada uma e diz uma vez qual instala" eval 'grep -q "arcanexcrm:1.4.0 (404)" "$OUT" && grep -q "arcanexcrm-worker:1.3.3 (404)" "$OUT" && [ "$(grep -c "Vou instalar a v1.2.0 porque a v1.4.0" "$OUT")" = 1 ]'

clonar nenhuma; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh FALTA=arcanexcrm:404 -- --yes
check "nenhuma completa: para sem criar nada" eval '[ "$RC" -eq 1 ] && nada_criado && [ "$(cabeca)" = "$antes" ]'
check "três partes, com as versões que viu" tres_partes "v1.4.0, v1.3.3, v1.2.0" criado 'install.sh --yes'

echo "── uma versão escolhida à mão nunca é trocada"
F='FALTA_EM=1.4.0:arcanexcrm-worker:404'
escolhida() {  # <description>
  check "$1: para sem trocar" eval '[ "$RC" -eq 1 ] && sem_efeitos_docker && [ "$(cabeca)" = "$antes" ] && [ "$(medidas 1.3.3)" = 0 ]'
  check "$1: explica que é a pedida" grep -q '✖.*v1.4.0 é a pedida.*não a troco.*arcanexcrm-worker:1.4.0' "$OUT"
}
clonar mao-exp; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh "$F" "APP_IMAGE=$NS/arcanexcrm:1.4.0" -- --yes
escolhida "APP_IMAGE exportada"
clonar mao-env; { config_env; echo "APP_IMAGE=$NS/arcanexcrm:1.4.0"; } > "$CRM/.env"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh "$F" -- --yes
escolhida "APP_IMAGE no .env"
clonar mao-rascunho; config_env > "$CRM/.env"; echo "APP_IMAGE=\"$NS/arcanexcrm:1.4.0\"" > "$CRM/.env.partial"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh "$F" -- --yes
escolhida "APP_IMAGE no rascunho"
clonar mao-tag; git -C "$CRM" checkout -q v1.4.0; antes="$(cabeca)"
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" "$F" -- --yes
escolhida "HEAD destacada na etiqueta"

echo "── main no commit de uma etiqueta: ninguém escolheu, vale a mais nova completa"
na_main() {  # <case> <tag>
  clonar "$1"; git -C "$CRM" reset -q --hard "$2"; config_env > "$CRM/.env"
}
na_main main-133 v1.3.3
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" -- --yes
check "main na 1.3.3, 1.4.0 completa: instala a 1.4.0" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.4.0 && cinco_em 1.4.0'
na_main main-133-inc v1.3.3
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" FALTA_EM=1.3.3:arcanexcrm:404 -- --yes
check "main na 1.3.3 incompleta, 1.4.0 completa: instala a 1.4.0" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.4.0 && cinco_em 1.4.0'
na_main main-120 v1.2.0
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" "FALTA_EM=1.4.0:arcanexcrm:404 1.2.0:arcanexcrm:404" -- --yes
check "main na 1.2.0 incompleta, 1.3.3 completa: instala a 1.3.3" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3 && cinco_em 1.3.3'
na_main main-exp v1.3.3
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" "APP_IMAGE=$NS/arcanexcrm:1.2.0" -- --yes
check "APP_IMAGE exportada com a main noutra etiqueta: vale a exportada" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.2.0 && cinco_em 1.2.0'
na_main main-rasc v1.3.3; echo "APP_IMAGE=\"$NS/arcanexcrm:1.2.0\"" > "$CRM/.env.partial"
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" -- --yes
check "APP_IMAGE no rascunho com a main noutra etiqueta: vale a do rascunho" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.2.0 && cinco_em 1.2.0'

echo "── ARM64: o kit antigo recebe a versão do recuo como a última"
release_dada() { sed -n 's/^release=//p' "$REC"; }
diz_a_release() { [ -n "$(release_dada)" ] && "$REAL_CURL" -fsS "$(release_dada)" | grep -qx "{\"tag_name\":\"$1\"}"; }
clonar arm-recuo
rodar "$CRM" selfhost-kit/install.sh ARQ=aarch64 FALTA_EM=1.4.0:arcanexcrm:404 -- --yes
check "recuo: a variável aponta para a versão do recuo, num ficheiro dentro de .git" eval 'diz_a_release v1.3.3 && release_dada | grep -q "/crm/\.git/" && limpa'
CASO="$WORK/arm fora #1"; CRM="$CASO/cwd/arcanex-crm"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=file://$ORIGIN" ARQ=aarch64 FALTA_EM=1.4.0:arcanexcrm:404 -- --yes
check "fora do repositório, caminho com espaço e #: idem" diz_a_release v1.3.3
clonar arm-sem-recuo
rodar "$CRM" selfhost-kit/install.sh ARQ=aarch64 -- --yes
check "sem recuo: a variável não é tocada" grep -qx 'release=' "$REC"
rodar "$CASO/crm" selfhost-kit/install.sh ARCANEX_RELEASES_LATEST_URL=file:///meu.json DOCKER_SEM_DAEMON=1 -- --yes
check "sem recuo: a do operador fica" grep -qx 'release=file:///meu.json' "$REC"

echo "── o aviso do recuo espera por Enter quando há terminal"
cat > "$WORK/pty.py" <<'PTY'
# Runs a command on a pseudo-terminal; when it asks, runs $AO_PERGUNTAR and then types $TECLA.
import os, pty, subprocess, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
seen, answered = b"", False
while True:
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    sys.stdout.buffer.write(data)
    seen += data
    if not answered and b"sigo sozinho" in seen:
        subprocess.run(["bash", "-c", os.environ.get("AO_PERGUNTAR", ":")])
        os.write(fd, os.environ.get("TECLA", "\n").encode())
        answered = True
code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
sys.exit(code if code >= 0 else 128 - code)
PTY
no_terminal() {  # <dir> <script> [VAR=value...] [-- args...]
  local dir="$1" script="$2"; shift 2
  local -a vars=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do vars+=("$1"); shift; done
  [ $# -eq 0 ] || shift
  OUT="$CASO/saida.txt"; REC="$CASO/rec"; CURLLOG="$CASO/curl.log"; DOCKERLOG="$CASO/docker.log"; rm -f "$REC" "$CASO/antes"
  RC=0
  ( cd "$dir" && env PATH="$BIN:$PATH" DOCKER_LOG="$DOCKERLOG" APT_LOG="$CASO/apt.log" CURL_LOG="$CURLLOG" \
      REC="$REC" FAKE_CRONTAB="$CASO/crontab" ARCANEX_IDIOMA_CLI=pt-BR FALTA_EM=1.4.0:arcanexcrm:404 \
      "AO_PERGUNTAR={ [ ! -e '$CRM/.env' ] && [ ! -e '$REC' ] && { [ ! -d '$CRM' ] || git -C '$CRM' symbolic-ref -q HEAD; }; } >/dev/null && : > '$CASO/antes'" \
      ${vars[@]+"${vars[@]}"} python3 -I "$WORK/pty.py" bash "$script" "$@" ) > "$CASO/bruto.txt" 2>&1 || RC=$?
  sed -E $'s/\x1b\\[[0-9;]*m//g' "$CASO/bruto.txt" | tr -d '\r' > "$OUT"
}
if command -v python3 >/dev/null 2>&1; then
  clonar tty
  no_terminal "$CRM" selfhost-kit/install.sh
  check "espera antes de qualquer alteração e Enter continua" eval '[ "$RC" -eq 0 ] && [ -e "$CASO/antes" ] && na_etiqueta v1.3.3 && grep -q "Ctrl+C" "$OUT"'
  clonar tty-c; antes="$(cabeca)"
  no_terminal "$CRM" selfhost-kit/install.sh TECLA=$'\003'
  check "Ctrl+C: sai sem criar nada" eval '[ "$RC" -ne 0 ] && [ -e "$CASO/antes" ] && [ ! -e "$CRM/.env" ] && [ ! -e "$REC" ] && [ "$(cabeca)" = "$antes" ]'
  CASO="$WORK/tty-fora"; CRM="$CASO/cwd/arcanex-crm"; mkdir -p "$CASO/cwd"
  no_terminal "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=file://$ORIGIN"
  check "fora do repositório: espera antes de clonar" eval '[ "$RC" -eq 0 ] && [ -e "$CASO/antes" ] && na_etiqueta v1.3.3'
  clonar tty-yes
  no_terminal "$CRM" selfhost-kit/install.sh -- --yes
  check "com --yes não espera" eval '[ "$RC" -eq 0 ] && ! grep -q "sigo sozinho" "$OUT"'
else
  printf '  ⚠ pulado: sem python3 não há pseudo-terminal\n'
fi
clonar sem-tty
rodar "$CRM" selfhost-kit/install.sh FALTA_EM=1.4.0:arcanexcrm:404
check "sem terminal não espera" eval '[ "$RC" -eq 0 ] && ! grep -q "sigo sozinho" "$OUT"'

echo "── recuo: fora do repositório, single-server, alterações locais e corte a meio"
CASO="$WORK/recuo-fora"; CRM="$CASO/cwd/arcanex-crm"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=file://$ORIGIN" FALTA_EM=1.4.0:arcanexcrm:404 -- --yes
check "o clone nasce na 1.3.3" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3 && cinco_em 1.3.3'
clonar recuo-ss
rodar "$CRM" selfhost-kit/install-single-server.sh FALTA_EM=1.4.0:arcanexcrm:404 -- --domain crm.exemplo.com.br
check "single-server: recua para a 1.3.3" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3 && cinco_em 1.3.3 && grep -qx "script=install-single-server.sh" "$REC"'
clonar recuo-suja; echo "-- minha" >> "$CRM/supabase/baseline.sql"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh FALTA_EM=1.4.0:arcanexcrm:404 -- --yes
check "alterações locais: para sem tocar" eval '[ "$RC" -eq 1 ] && nada_criado && [ "$(cabeca)" = "$antes" ] && grep -qx -- "-- minha" "$CRM/supabase/baseline.sql"'
check "três partes" tres_partes "alterações" criado 'install.sh --yes'
clonar recuo-corte; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh FALTA_EM=1.4.0:arcanexcrm:404 CORTAR=mata -- --yes
check "recuo cortado a meio: a 1.3.3 já está no .env" cinco_em 1.3.3
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "repetir fica na versão do recuo" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3 && cinco_em 1.3.3'

echo "── dia da release: main no mesmo commit da etiqueta nova"
origin_novo dia
publicar "$SEMENTE" v2.0.0 "select '2.0.0';" atual
for tipo in completo raso; do
  if [ "$tipo" = raso ]; then clonar "dia-$tipo" --depth 1; else clonar "dia-$tipo"; fi
  rodar "$CRM" selfhost-kit/install.sh FALTA_EM=2.0.0:arcanexcrm-voice-agent:404 -- --yes
  check "$tipo, 404: recua para a 1.3.3" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3 && cinco_em 1.3.3'
  check "$tipo: diz porquê" grep -q 'Vou instalar a v1.3.3 porque a v2.0.0' "$OUT"
  check "$tipo: não mede a 2.0.0 duas vezes" [ "$(medidas 2.0.0)" = 1 ]
done
clonar dia-ok; config_env > "$CRM/.env"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "completa: fica na 2.0.0, no mesmo commit e no ramo" eval '[ "$RC" -eq 0 ] && cinco_em 2.0.0 && [ "$(cabeca)" = "$antes" ] && git -C "$CRM" symbolic-ref -q HEAD >/dev/null'
clonar dia-corte; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh FALTA_EM=2.0.0:arcanexcrm:404 CORTAR=mata -- --yes
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "recuo cortado no dia da release: repetir conclui na 1.3.3" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3 && cinco_em 1.3.3'

origin_novo escolha

echo "── escolha à mão"
clonar antiga; git -C "$CRM" checkout -q v1.2.0; git -C "$CRM" remote set-url origin "file://$WORK/nao-existe.git"
config_env > "$CRM/.env"
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" -- --yes
check "árvore em v1.2.0: imagens 1.2.0, sem consultar etiquetas" eval '[ "$RC" -eq 0 ] && cinco_em 1.2.0' 
check "árvore em v1.2.0: o código não mexe" na_etiqueta v1.2.0

clonar numerica
rodar "$CRM" selfhost-kit/install.sh APP_IMAGE=$NS/arcanexcrm:1.2.0 -- --yes
check "APP_IMAGE numérica: o código vai para v1.2.0" na_etiqueta v1.2.0
check "APP_IMAGE numérica: cinco imagens 1.2.0" cinco_em 1.2.0

for ref in "$NS/arcanexcrm@sha256:0123abc" "$NS/arcanexcrm:latest" "registry.example:5000/fork/crm:1.0.0"; do
  clonar "outra-${ref##*[/:@]}"; antes="$(cabeca)"
  rodar "$CRM" selfhost-kit/install.sh "APP_IMAGE=$ref" DOCKER_SEM_DAEMON=1 -- --yes
  check "$ref: mantém o código, avisa e segue" eval '[ "$(cabeca)" = "$antes" ] && grep -q "podem não coincidir" "$OUT"'
done

clonar build; antes="$(cabeca)"; curto="$(git -C "$CRM" rev-parse --short HEAD)"
rodar "$CRM" selfhost-kit/install.sh ARCANEX_BUILD_LOCAL=1 DOCKER_SEM_DAEMON=1 -- --yes
check "ARCANEX_BUILD_LOCAL=1: código da pasta" [ "$(cabeca)" = "$antes" ]
check "ARCANEX_BUILD_LOCAL=1: imagem local-<commit>" [ "$(valor APP_IMAGE)" = "$NS/arcanexcrm:local-$curto" ]
check "ARCANEX_BUILD_LOCAL=1: avisa" grep -q 'construir aqui as imagens' "$OUT"

echo "── o :stable do .env.selfhost.example"
clonar stable
{ config_env; grep -E '^(APP|WORKER|SCHEDULER|VOICE_AGENT|WACALLS)_IMAGE=' "$REPO_ROOT/.env.selfhost.example"; } > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "vindo do ficheiro não é escolha: passa a 1.3.3" eval 'na_etiqueta v1.3.3 && cinco_em 1.3.3'
check "e avisa" grep -q ':stable.*exemplo' "$OUT"
check "o resto do .env sobrevive" [ "$(valor DOMAIN)" = crm.exemplo.com.br ]

clonar stable-env; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh APP_IMAGE=$NS/arcanexcrm:stable DOCKER_SEM_DAEMON=1 -- --yes
check "exportado no ambiente é escolha: mantém o código" [ "$(cabeca)" = "$antes" ]

echo "── contradição e árvores que não se movem"
clonar contra; git -C "$CRM" checkout -q v1.2.0
rodar "$CRM" "$REPO_ROOT/selfhost-kit/install.sh" APP_IMAGE=$NS/arcanexcrm:1.3.3 -- --yes
check "APP_IMAGE 1.3.3 numa árvore v1.2.0: para sem criar nada" eval '[ "$RC" -eq 1 ] && nada_criado && na_etiqueta v1.2.0'
check "três partes" tres_partes "v1.2.0" criado 'install.sh --yes'

clonar suja; echo "-- minha" >> "$CRM/supabase/baseline.sql"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "alterações locais: para" [ "$RC" -eq 1 ]
check "alterações locais: intactas" eval 'grep -qx -- "-- minha" "$CRM/supabase/baseline.sql" && [ "$(cabeca)" = "$antes" ] && nada_criado'
check "três partes" tres_partes "alterações" criado 'install.sh --yes'

clonar ramo; git -C "$CRM" checkout -q -b meu
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "outro ramo: para sem criar nada" eval '[ "$RC" -eq 1 ] && nada_criado && [ "$(git -C "$CRM" symbolic-ref --short HEAD)" = meu ]'

clonar commits; git -C "$CRM" commit -q --allow-empty -m meu; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "commits locais: para sem criar nada" eval '[ "$RC" -eq 1 ] && nada_criado && [ "$(cabeca)" = "$antes" ]'

clonar semgit; rm -rf "$CRM/.git"
rodar "$CRM" selfhost-kit/install.sh "REPO_URL=file://$ORIGIN" -- --yes
check "pasta sem git: para sem criar nada" eval '[ "$RC" -eq 1 ] && nada_criado'
check "três partes" tres_partes "git" criado 'install.sh --yes'

clonar colide; git -C "$CRM" checkout -q main
# An untracked file that the tag would overwrite makes git refuse the checkout.
git -C "$SEMENTE" checkout -q v1.3.3; echo x > "$SEMENTE/so-na-1.3.3"; git -C "$SEMENTE" add so-na-1.3.3
git -C "$SEMENTE" commit -qm col; git -C "$SEMENTE" tag v1.3.4; git -C "$SEMENTE" push -q origin v1.3.4; git -C "$SEMENTE" checkout -q main
echo meu > "$CRM/so-na-1.3.3"; config_env > "$CRM/.env"; cp "$CRM/.env" "$CASO/env.antes"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "checkout recusado: para" [ "$RC" -eq 1 ]
check "checkout recusado: o .env volta ao que era" cmp -s "$CRM/.env" "$CASO/env.antes"
check "checkout recusado: ficheiro intacto e código igual" eval '[ "$(cat "$CRM/so-na-1.3.3")" = meu ] && [ "$(cabeca)" = "$antes" ]'
check "três partes (já havia .env: nada foi alterado)" tres_partes "v1.3.4" alterado 'install.sh --yes'

echo "── instalação existente nunca muda de versão"
clonar existente; git -C "$CRM" checkout -q v1.2.0; git -C "$CRM" checkout -q main
git -C "$CRM" remote set-url origin "file://$WORK/nao-existe.git"
{ echo '# Gerado por install.sh — NÃO comitar. Contém segredos.'; config_env; echo "APP_IMAGE=$NS/arcanexcrm:1.2.0"; } > "$CRM/.env"
antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh DOCKER_SEM_DAEMON=1 -- --yes
check "não muda o código nem consulta etiquetas" eval '[ "$(cabeca)" = "$antes" ] && ! grep -q "ghcr.io" "$CURLLOG"'
check "a APP_IMAGE fica" [ "$(valor APP_IMAGE)" = $NS/arcanexcrm:1.2.0 ]
check "avisa que o código não é o da imagem e manda usar o update.sh" grep -q 'update.sh' "$OUT"
grep -v '^APP_IMAGE=' "$CRM/.env" > "$CASO/env" && cp "$CASO/env" "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "existente sem APP_IMAGE: para" eval '[ "$RC" -eq 1 ] && sem_efeitos_docker && [ "$(cabeca)" = "$antes" ]'
check "três partes" tres_partes "APP_IMAGE" alterado 'install.sh --yes'

echo "── contentores: só os criados a partir desta pasta fazem dela uma instalação"
clonar cont; { config_env; echo "APP_IMAGE=$NS/arcanexcrm:1.2.0"; } > "$CRM/.env"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh "CONTENTORES_DE=$CRM/.runtime/supabase" DOCKER_SEM_DAEMON=1 -- --yes
check "interrompida depois da base: não muda o código nem consulta" eval '[ "$(cabeca)" = "$antes" ] && ! grep -q ghcr.io "$CURLLOG"'
rodar "$CRM" selfhost-kit/install.sh CONTENTORES_DE=/outra/copia -- --yes
check "contentores de outra cópia: continua a ser instalação nova" grep -qx 'script=install.sh' "$REC"

# ═════════════════════════════════════════════════════════════════════════════
echo "── interrupções, com o kit desta árvore publicado como v2.0.0"
origin_novo real
publicar "$SEMENTE" v2.0.0 "select '2.0.0';" atual
echo adiante > "$SEMENTE/adiante"; git -C "$SEMENTE" add adiante; git -C "$SEMENTE" commit -qm ahead; git -C "$SEMENTE" push -q origin main

# (i) cut after the code changed: the tree is on the tag, nothing else was written.
clonar corte-codigo; git -C "$CRM" checkout -q v2.0.0; config_env > "$CASO/env"; cp "$CASO/env" "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "(i) depois de mudar o código: repetir conclui na 2.0.0" eval '[ "$RC" -eq 0 ] && na_etiqueta v2.0.0 && cinco_em 2.0.0'
# cut between .env and checkout: the version already in .env wins over a newer one.
clonar corte-env; { config_env; echo "APP_IMAGE=$NS/arcanexcrm:1.3.3"; } > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "corte antes do checkout: repetir vai para a versão do .env, não para a mais nova" eval 'na_etiqueta v1.3.3 && cinco_em 1.3.3'

# (ii) fails after the definitive .env; (iii) fails after the database was created.
for falha in FALHA_BASELINE FALHA_BOOTSTRAP; do
  clonar "corte-$falha"; config_env > "$CRM/.env"
  rodar "$CRM" selfhost-kit/install.sh "$falha=1" -- --yes
  check "$falha: a primeira tentativa falha já na 2.0.0, com o .env gravado" eval '[ "$RC" -ne 0 ] && na_etiqueta v2.0.0 && cinco_em 2.0.0 && grep -q "^# Gerado por install.sh" "$CRM/.env"'
  git -C "$SEMENTE" tag -f v2.0.1 >/dev/null; git -C "$SEMENTE" push -qf origin v2.0.1
  rodar "$CRM" selfhost-kit/install.sh -- --yes
  check "$falha: repetir conclui, na mesma versão apesar de haver 2.0.1" eval '[ "$RC" -eq 0 ] && na_etiqueta v2.0.0 && cinco_em 2.0.0'
  git -C "$SEMENTE" tag -d v2.0.1 >/dev/null; git -C "$SEMENTE" push -q origin :refs/tags/v2.0.1
done

echo "── depois de uma instalação nova, o update.sh funciona"
for tipo in completo raso; do
  if [ "$tipo" = raso ]; then clonar "upd-$tipo" --depth 1; else clonar "upd-$tipo"; fi
  config_env > "$CRM/.env"
  rodar "$CRM" selfhost-kit/install.sh -- --yes
  check "$tipo: instalação nova na 2.0.0, HEAD destacada" eval '[ "$RC" -eq 0 ] && na_etiqueta v2.0.0 && ! git -C "$CRM" symbolic-ref -q HEAD >/dev/null'
  printf '{"tag_name":"v2.0.0"}' > "$CASO/release.json"
  rodar "$CRM" selfhost-kit/update.sh "RELEASE_JSON=$CASO/release.json" "ARCANEX_RELEASES_LATEST_URL=file://releases"
  check "$tipo: sem versão nova, «já está na mais recente»" eval '[ "$RC" -eq 0 ] && grep -q "já está na versão mais recente" "$OUT"'
  publicar "$SEMENTE" v2.0.1 "select '2.0.1';" atual
  printf '{"tag_name":"v2.0.1"}' > "$CASO/release.json"
  rodar "$CRM" selfhost-kit/update.sh "RELEASE_JSON=$CASO/release.json" "ARCANEX_RELEASES_LATEST_URL=file://releases"
  check "$tipo: com versão nova, atualiza o código e as cinco imagens" eval '[ "$RC" -eq 0 ] && na_etiqueta v2.0.1 && cinco_em 2.0.1'
  git -C "$SEMENTE" tag -d v2.0.1 >/dev/null; git -C "$SEMENTE" push -q origin :refs/tags/v2.0.1
done

echo "── gravar_imagens: WaCalls só muda quando é a nossa imagem numerada"
for par in "arcanexcrm-wacalls:v1.0.0|$NS/arcanexcrm-wacalls:v2.0.0" \
           "arcanexcrm-wacalls:stable|$NS/arcanexcrm-wacalls:stable"; do
  f="$WORK/wac.env"; printf 'WACALLS_IMAGE=%s/%s\n' "$NS" "${par%%|*}" > "$f"
  bash -c '. "$1/selfhost-kit/_common.sh"; gravar_imagens "$2" 2.0.0' _ "$REPO_ROOT" "$f" >/dev/null 2>&1
  check "${par%%|*} → ${par##*/}" grep -qx "WACALLS_IMAGE=${par##*|}" "$f"
done
printf 'WACALLS_IMAGE=registry.example/meu/wacalls:v1.0.0\n' > "$WORK/wac.env"
bash -c '. "$1/selfhost-kit/_common.sh"; gravar_imagens "$2" 2.0.0' _ "$REPO_ROOT" "$WORK/wac.env" >/dev/null 2>&1
check "imagem escolhida pelo dono não se toca" grep -qx 'WACALLS_IMAGE=registry.example/meu/wacalls:v1.0.0' "$WORK/wac.env"

# ═════════════════════════════════════════════════════════════════════════════
# Review round: one block per point.
sem_sobras() { [ -z "$(cd "$CRM" && ls -a | grep -E '^\.env\..*(porta|tmp|bak)' || true)" ]; }
diz() { grep -q -- "$1" "$OUT"; }
nao_diz() { ! grep -q -- "$1" "$OUT"; }
repetir_tem() { grep -q -- "^  .*$1" <(sed -n '/Para repetir/{n;p;}' "$OUT"); }
chave_local() {  # a self-hosted key names no cloud project
  printf 'eyJhbGciOiJIUzI1NiJ9.%s.assinatura' "$(printf '{"iss":"supabase","role":"%s"}' "$1" | base64 | tr -d '\n' | tr '+/' '-_' | tr -d '=')"
}
semear_supabase() {  # <project dir>: the official setup already ran, nothing is up yet
  local d="$1/.runtime/supabase"; mkdir -p "$d"
  : > "$d/docker-compose.yml"
  printf 'ANON_KEY=%s\nSERVICE_ROLE_KEY=%s\nPOSTGRES_PASSWORD=x\nAPI_GW_HTTP_PORT=8000\n' \
    "$(chave_local anon)" "$(chave_local service_role)" > "$d/.env"
}

echo "── A1: servidor único com o código já na etiqueta (scripts reais)"
origin_novo ss
printf '.env*\n.runtime/\n.arcanex*\n' > "$SEMENTE/.gitignore"
publicar "$SEMENTE" v3.0.0 "select '3.0.0';" atual
servidor_unico() {  # <case> <main|destacada> [VAR=value...]
  clonar "$1"; [ "$2" != destacada ] || git -C "$CRM" checkout -q v3.0.0
  semear_supabase "$CRM"; shift 2
  rodar "$CRM" selfhost-kit/install-single-server.sh "SUBIU=$CASO/subiu" "CONTENTORES_APOS=$CRM/.runtime/supabase" "$@" -- --domain crm.exemplo.com.br
}
repetir_unico() {
  rodar "$CRM" selfhost-kit/install-single-server.sh "SUBIU=$CASO/subiu" "CONTENTORES_APOS=$CRM/.runtime/supabase" -- --domain crm.exemplo.com.br
}
for estado in main destacada; do
  servidor_unico "ss-$estado" "$estado"
  check "$estado = v3.0.0: conclui" [ "$RC" -eq 0 ]
  check "$estado = v3.0.0: cinco imagens no .env" cinco_em 3.0.0
  servidor_unico "ss-corte-$estado" "$estado" FALHA_BASELINE=1
  check "$estado: corte depois do Supabase falha com a versão gravada" eval '[ "$RC" -ne 0 ] && cinco_em 3.0.0'
  repetir_unico
  check "$estado: repetir conclui na 3.0.0" eval '[ "$RC" -eq 0 ] && na_etiqueta v3.0.0 && cinco_em 3.0.0'
done
echo adiante > "$SEMENTE/adiante"; echo "select 'main';" > "$SEMENTE/supabase/baseline.sql"
git -C "$SEMENTE" add -A; git -C "$SEMENTE" commit -qm ahead; git -C "$SEMENTE" push -q origin main
servidor_unico ss-adiante main FALHA_BASELINE=1
check "main à frente: corte depois do Supabase, já na 3.0.0" eval '[ "$RC" -ne 0 ] && na_etiqueta v3.0.0 && cinco_em 3.0.0'
repetir_unico
check "main à frente: repetir conclui" eval '[ "$RC" -eq 0 ] && cinco_em 3.0.0'

echo "── A2: checkout interrompido"
clonar corta-falha; config_env > "$CRM/.env"; cp "$CRM/.env" "$CASO/env.antes"; antes="$(cabeca)"
rodar "$CRM" selfhost-kit/install.sh CORTAR=falha -- --yes
check "falha a meio: para, repõe o código e o .env" eval '[ "$RC" -eq 1 ] && [ "$(cabeca)" = "$antes" ] && limpa && cmp -s "$CRM/.env" "$CASO/env.antes" && [ ! -e "$CRM/.git/index.lock" ]'
check "não diz que há alterações do utilizador nem sugere construir aqui" eval 'nao_diz "alterações locais" && nao_diz ARCANEX_BUILD_LOCAL'
clonar corta-mata; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh CORTAR=mata -- --yes
check "morto a meio: ficam ficheiros misturados" nao limpa
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "repetir repara e conclui na 3.0.0" eval '[ "$RC" -eq 0 ] && na_etiqueta v3.0.0 && cinco_em 3.0.0'
clonar corta-meu; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh CORTAR=mata -- --yes
echo minha >> "$CRM/docker-compose.prod.yml"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "alteração que não veio da troca fica, e para" eval '[ "$RC" -eq 1 ] && grep -qx minha "$CRM/docker-compose.prod.yml"'

echo "── A3: Docker que não responde"
manual() {  # <case> <image tag>: .env written by hand, no marker, no header
  clonar "$1"; { config_env; echo "APP_IMAGE=$NS/arcanexcrm:$2"; } > "$CRM/.env"; cp "$CRM/.env" "$CASO/env.antes"; antes="$(cabeca)"
}
for tag in stable 3.0.0; do
  manual "mudo-$tag" "$tag"
  rodar "$CRM" selfhost-kit/install.sh DOCKER_MUDO=1 -- --yes
  check "$tag: com .env e código por mudar, para sem mexer" eval '[ "$RC" -eq 1 ] && [ "$(cabeca)" = "$antes" ] && cmp -s "$CRM/.env" "$CASO/env.antes" && diz "Docker não respondeu"'
done
clonar mudo-novo
rodar "$CRM" selfhost-kit/install.sh DOCKER_MUDO=1 -- --yes
check "sem .env: não para por causa do Docker" na_etiqueta v3.0.0
clonar mudo-parado; git -C "$CRM" checkout -q v3.0.0; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh DOCKER_MUDO=1 -- --yes
check "nada ia mudar: não para por causa do Docker" nao_diz "Docker não respondeu"

echo "── A4: o rascunho não desfaz a versão decidida"
for velha in stable latest; do
  clonar "rascunho-$velha"; config_env > "$CRM/.env"
  echo "APP_IMAGE=\"$NS/arcanexcrm:$velha\"" > "$CRM/.env.partial"
  rodar "$CRM" selfhost-kit/install.sh -- --yes
  check ":$velha no rascunho: instala a 3.0.0" eval '[ "$RC" -eq 0 ] && na_etiqueta v3.0.0 && [ "$(valor APP_IMAGE)" = "$NS/arcanexcrm:3.0.0" ]'
done

echo "── A5: o comando para repetir"
clonar rep; git -C "$CRM" remote set-url origin "file://$WORK/nao-existe.git"
rodar "$CRM" selfhost-kit/install.sh CRM_LOCAL_PORT=3999 WAHA_IMAGE=reg.local/waha:1 -- --yes
check "leva as variáveis exportadas que mudam o resultado" eval 'repetir_tem CRM_LOCAL_PORT=3999 && repetir_tem WAHA_IMAGE=reg.local/waha:1'
rodar "$CRM" selfhost-kit/install.sh "ARCANEX_COMANDO_REPETIR=bash no-anfitriao.sh \$(touch $CASO/correu)" -- --yes
check "o comando do anfitrião é mostrado tal como veio" repetir_tem 'no-anfitriao.sh $(touch'
check "e nunca executado" nao test -e "$CASO/correu"
mkdir -p "$WORK/raiz-bin"; printf '#!/bin/sh\n[ "$*" = -u ] && { echo 0; exit 0; }\nexec /usr/bin/id "$@"\n' > "$WORK/raiz-bin/id"; chmod +x "$WORK/raiz-bin/id"
rodar "$CRM" selfhost-kit/install.sh SUDO_USER=ana "PATH=$WORK/raiz-bin:$BIN:$PATH" -- --yes
check "por sudo: o comando leva sudo" repetir_tem 'sudo '

echo "── 6: o .env a meio"
clonar sinal-env; VISTOS="$CASO/vistos"; config_env > "$CRM/.env"; cp "$CRM/.env" "$CASO/env.antes"
rodar "$CRM" selfhost-kit/install.sh CORTAR=termina "VISTOS=$VISTOS" -- --yes
check "cópia ao lado do .env, com 600" grep -qE -- '^-rw-------.*/\.env\.porta' "$VISTOS"
check "sinal: o .env volta ao que era, sem sobras" eval 'cmp -s "$CRM/.env" "$CASO/env.antes" && sem_sobras'
clonar sinal
rodar "$CRM" selfhost-kit/install.sh CORTAR=termina -- --yes
check "sinal: o .env que não existia deixa de existir, sem sobras" eval '[ ! -e "$CRM/.env" ] && sem_sobras'
clonar semsobras; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "sucesso: sem sobras" sem_sobras

echo "── 7: ARCANEX_BUILD_LOCAL=1 numa etiqueta limpa"
clonar local-tag; git -C "$CRM" checkout -q v3.0.0; config_env > "$CRM/.env"; curto="$(git -C "$CRM" rev-parse --short HEAD)"
rodar "$CRM" selfhost-kit/install.sh ARCANEX_BUILD_LOCAL=1 DOCKER_SEM_DAEMON=1 -- --yes
check "constrói da pasta" [ "$(valor APP_IMAGE)" = "$NS/arcanexcrm:local-$curto" ]
check "sem exigir imagens publicadas" nao grep -q ghcr.io/v2 "$CURLLOG"

echo "── 9: APP_IMAGE na entrevista"
clonar entrev; git -C "$CRM" checkout -q v3.0.0
pergunta() {  # <current value> <answers...>: the real ask_one and validator
  local atual="$1"; shift
  printf '%s\n' "$@" | ( cd "$CRM" && PARTIAL_FILE="$CASO/rascunho" bash -c '
    INSTALL_SH_LIB=1 . "$1/selfhost-kit/install.sh" >/dev/null; . "$1/selfhost-kit/_common.sh"
    PROJECT_DIR="$PWD"; NONINTERACTIVE=0; APP_IMAGE="$2"
    ask_one APP_IMAGE Imagem "$IMG_APP:3.0.0" v_app_image >/dev/null 2>&1; echo "$APP_IMAGE"' _ "$REPO_ROOT" "$atual" )
}
check "versão que contradiz o código: volta a perguntar" [ "$(pergunta "" "$NS/arcanexcrm:1.2.0" "$NS/arcanexcrm:3.0.0")" = "$NS/arcanexcrm:3.0.0" ]
check "o valor errado nunca chega ao rascunho" nao grep -q ':1.2.0' "$CASO/rascunho"
check "valor errado vindo do rascunho: pergunta outra vez" [ "$(pergunta "$NS/arcanexcrm:1.2.0" "")" = "$NS/arcanexcrm:3.0.0" ]
check "referência com espaços: recusada" [ "$(pergunta "" "a b" "reg.local/x:1")" = reg.local/x:1 ]

echo "── 10: APP_IMAGE exportada diferente da do .env"
manual difere 3.0.0
rodar "$CRM" selfhost-kit/install.sh "APP_IMAGE=$NS/arcanexcrm:1.3.3" -- --yes
check "instalação nova: para sem mexer" eval '[ "$RC" -eq 1 ] && [ "$(cabeca)" = "$antes" ] && cmp -s "$CRM/.env" "$CASO/env.antes"'
check "diz os dois valores" eval 'grep "✖" "$OUT" | grep -q "arcanexcrm:1.3.3.*arcanexcrm:3.0.0"'
clonar difere-ex; { echo '# Gerado por install.sh — x'; config_env; echo "APP_IMAGE=$NS/arcanexcrm:1.2.0"; } > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh "APP_IMAGE=$NS/arcanexcrm:1.3.3" DOCKER_SEM_DAEMON=1 -- --yes
check "instalação existente: avisa que fica a instalada" eval 'diz "fica a instalada" && [ "$(valor APP_IMAGE)" = "$NS/arcanexcrm:1.2.0" ]'

echo "── 11: paragens de ARM64"
clonar arm; rodar "$CRM" selfhost-kit/install.sh ARQ=aarch64 -- --yes
check "install.sh: três partes" eval '[ "$RC" -eq 1 ] && diz "✖.*ARM64" && diz "Nada " && diz "Para repetir"'
clonar arm-outra; rodar "$CRM" selfhost-kit/install.sh ARQ=aarch64 APP_IMAGE=reg.local/x:1 -- --yes
check "imagem própria em ARM64: três partes" eval '[ "$RC" -eq 1 ] && diz "✖.*ARM64" && diz "Para repetir"'
servidor_unico arm-ss destacada ARQ=aarch64
check "single-server: três partes" eval '[ "$RC" -eq 1 ] && diz "✖.*linux/arm64" && diz "Para repetir" && sem_efeitos_docker && [ ! -e "$CRM/.env" ]'

echo "── 12: credenciais no URL"
git config --file "$GIT_CONFIG_GLOBAL" "url.file://$WORK/ss/.insteadOf" 'https://eu:SEGREDO@git.invalid/'
CASO="$WORK/cred"; CRM="$CASO/cwd/arcanex-crm"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" REPO_URL=https://eu:SEGREDO@git.invalid/origin.git -- --yes
check "clona sem mostrar a credencial" eval 'diz "Clonando" && nao_diz SEGREDO'
git config --file "$GIT_CONFIG_GLOBAL" --remove-section "url.file://$WORK/ss/"
CASO="$WORK/cred2"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" REPO_URL=https://eu:SEGREDO@127.0.0.1:1/x.git -- --yes
check "falha: sem credencial no erro nem no comando, e di-lo" eval '[ "$RC" -eq 1 ] && nao_diz SEGREDO && diz "REPO_URL.*credenciais"'
clonar cred3; git -C "$CRM" remote set-url origin https://eu:SEGREDO@127.0.0.1:1/x.git
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "pasta existente: idem" eval '[ "$RC" -eq 1 ] && nao_diz SEGREDO'

echo "── 13: ramo com o nome da etiqueta"
git -C "$SEMENTE" push -q origin main:refs/heads/v3.0.0
CASO="$WORK/ramo-tag"; CRM="$CASO/cwd/arcanex-crm"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=file://$ORIGIN" -- --yes
check "não instala o ramo: para e apaga o clone" eval '[ "$RC" -eq 1 ] && [ ! -e "$CRM" ] && diz "Nada foi criado"'
git -C "$SEMENTE" push -q origin :refs/heads/v3.0.0

echo "── 14: na etiqueta com alterações locais"
clonar suja-tag; git -C "$CRM" checkout -q v3.0.0; echo minha >> "$CRM/docker-compose.prod.yml"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "para sem criar nada" eval '[ "$RC" -eq 1 ] && nada_criado && diz "alterações locais"'
clonar indice; git -C "$CRM" checkout -q v3.0.0; echo lixo > "$CRM/.git/index"
rodar "$CRM" selfhost-kit/install.sh -- --yes
check "git status com erro: para, não é «limpo»" eval '[ "$RC" -eq 1 ] && nada_criado'

echo "── 15: curl em falta"
mkdir -p "$WORK/sem-curl"; printf '#!/bin/sh\nexit 1\n' > "$WORK/sem-curl/apt-get"; cp "$WORK/sem-curl/apt-get" "$WORK/sem-curl/sudo"; chmod +x "$WORK/sem-curl/"*
for c in id printf sed; do ln -sf "$(command -v $c)" "$WORK/sem-curl/$c" 2>/dev/null; done
bash -c '. "$1/selfhost-kit/_common.sh"; PATH="$2"; PORTA_DIR=/nao PORTA_REPETIR=x
  trap "echo pacotes=\${ARCANEX_PACOTES_INSTALADOS:-}" EXIT
  c_red() { echo "$*"; }; c_ylw() { echo "$*"; }
  porta_conferir_imagens 1.0.0 2>&1; true' _ "$REPO_ROOT" "$WORK/sem-curl" > "$WORK/curl.txt" 2>&1
check "avisa antes do apt" eval 'sed -n 1p "$WORK/curl.txt" | grep -q "apt-get"'
check "apt falhado: não diz que instalou pacotes" nao grep -q "só pacotes" "$WORK/curl.txt"

echo "── 16: REPO_DIR absoluto"
CASO="$WORK/abs"; CRM="$CASO/destino"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=file://$ORIGIN" "REPO_DIR=$CRM" -- --yes
check "clona no caminho pedido" eval 'na_etiqueta v3.0.0 && [ ! -e "$CASO/cwd/$CRM" ]'
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_DIR=$CRM" DOCKER_SEM_DAEMON=1 -- --yes
check "repetir encontra-o" nao_diz "não é o CRM"

echo "── 17: URL que parece opção, e o erro do git"
CASO="$WORK/opc"; mkdir -p "$CASO/cwd"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=--upload-pack=touch $CASO/correu" -- --yes
check "não é executado" nao test -e "$CASO/correu"
rodar "$CASO/cwd" "$REPO_ROOT/selfhost-kit/install.sh" "REPO_URL=file://$WORK/nao-existe.git" -- --yes
check "mostra a última linha do erro do git" diz "git: .*"

echo "── 18: :stable exportado não é «o do ficheiro»"
clonar stable-exp; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh "APP_IMAGE=$NS/arcanexcrm:stable" DOCKER_SEM_DAEMON=1 -- --yes
check "um só aviso, o da escolha" eval 'nao_diz "arquivo de exemplo" && diz "podem não coincidir"'

echo "── 21: mac.sh com um limactl de duplo"
MAC="$WORK/mac"; mkdir -p "$MAC/bin" "$MAC/home/.arcanex/lima-2.3.1/bin" "$MAC/home/.arcanex/vm/arcanex-crm" "$MAC/home/Desktop"
echo 3090 > "$MAC/home/.arcanex/arcanex-crm.port"
printf '#!/bin/sh\necho null\n' > "$MAC/bin/ps"
printf '#!/bin/sh\necho 14.0\n' > "$MAC/bin/sw_vers"
printf '#!/bin/sh\n[ "$*" = -s ] && echo Darwin || echo x86_64\n' > "$MAC/bin/uname"
printf '#!/bin/sh\ncase "$*" in *memsize*) echo 17179869184 ;; *) echo 0 ;; esac\n' > "$MAC/bin/sysctl"
printf '#!/bin/sh\nexit 0\n' > "$MAC/bin/curl"; cp "$MAC/bin/curl" "$MAC/bin/dscacheutil"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "$LIMA_LOG"\ncase "$*" in *" test -f "*) exit 1 ;; esac\n' > "$MAC/home/.arcanex/lima-2.3.1/bin/limactl"
chmod +x "$MAC/bin/"* "$MAC/home/.arcanex/lima-2.3.1/bin/limactl"
clonar mactag; git -C "$CRM" checkout -q v3.0.0
mac() {  # [VAR=value...] -- <path to mac.sh>
  local -a v=(); while [ "$1" != -- ]; do v+=("$1"); shift; done; shift
  : > "$MAC/log"; MRC=0; OUT="$MAC/out"
  ( cd "$CRM" && env HOME="$MAC/home" PATH="$MAC/bin:$PATH" LIMA_LOG="$MAC/log" ARCANEX_NO_OPEN=1 ${v[@]+"${v[@]}"} bash "$@" ) > "$MAC/out" 2>&1 < /dev/null || MRC=$?
}
mac APP_IMAGE=reg.local/x:1 -- selfhost-kit/mac.sh
check "APP_IMAGE válida entra na máquina" grep -q 'APP_IMAGE=reg.local/x:1 CRM_LOCAL_PORT=3090 bash' "$MAC/log"
check "o comando para repetir do anfitrião entra também" grep -q 'ARCANEX_COMANDO_REPETIR=.*APP_IMAGE=reg.local/x:1.*mac.sh' "$MAC/log"
mac 'APP_IMAGE=x;touch' -- selfhost-kit/mac.sh
check "APP_IMAGE inválida: para antes de tocar na máquina" eval '[ "$MRC" -ne 0 ] && [ ! -s "$MAC/log" ]'
mac -- selfhost-kit/mac.sh
check "de um checkout numa etiqueta: deduz a versão" grep -q "APP_IMAGE=$NS/arcanexcrm:3.0.0 " "$MAC/log"
mac -- -c 'bash < selfhost-kit/mac.sh'
check "por pipe: não inventa versão" nao grep -q 'APP_IMAGE=' "$MAC/log"
clonar macmain; git -C "$CRM" tag v3.0.1
mac -- selfhost-kit/mac.sh
check "no ramo principal com etiqueta: ninguém escolheu a versão" eval 'grep -q "CRM_LOCAL_PORT=3090 bash" "$MAC/log" && ! grep -q "APP_IMAGE=" "$MAC/log"'
mkdir -p "$MAC/sem-git"; printf '#!/bin/sh\necho "fatal: detected dubious ownership" >&2; exit 128\n' > "$MAC/sem-git/git"; chmod +x "$MAC/sem-git/git"
mac "PATH=$MAC/sem-git:$MAC/bin:$PATH" -- selfhost-kit/mac.sh
check "git que não lê a pasta: para sem tocar na máquina" eval '[ "$MRC" -ne 0 ] && [ ! -s "$MAC/log" ] && grep -q "APP_IMAGE" "$OUT"'
mac "PATH=$MAC/sem-git:$MAC/bin:$PATH" APP_IMAGE=reg.local/x:1 -- selfhost-kit/mac.sh
check "com APP_IMAGE dada não lê nada" grep -q 'APP_IMAGE=reg.local/x:1 CRM_LOCAL_PORT=3090 bash' "$MAC/log"
# windows.ps1 has no interpreter here: what it builds is read, not executed.
ps1="$REPO_ROOT/selfhost-kit/windows.ps1"
check "windows.ps1 (texto): deduz a etiqueta do checkout" eval 'grep -q "tag --points-at HEAD" "$ps1" && grep -q PSScriptRoot "$ps1"'
check "windows.ps1 (texto): só com a HEAD destacada" grep -q 'if ($detached -and $tag)' "$ps1"
check "windows.ps1 (texto): git que não lê a pasta para" grep -q 'if (-not $readable) { Stop-Here' "$ps1"
check "windows.ps1 (texto): passa o comando do anfitrião para o Linux" grep -q 'ARCANEX_COMANDO_REPETIR=' "$ps1"
check "ubuntu (texto): passa o comando do anfitrião" grep -q 'ARCANEX_COMANDO_REPETIR=' "$REPO_ROOT/ubuntu-production-installer.sh"

# ═════════════════════════════════════════════════════════════════════════════
echo "── salto para o install.sh REAL da v1.3.3, sem GitHub depois do salto"
V133="$WORK/v133"
if git -C "$REPO_ROOT" rev-parse -q --verify 'v1.3.3^{commit}' >/dev/null 2>&1; then
  mkdir -p "$V133"; git -C "$REPO_ROOT" archive v1.3.3 selfhost-kit | tar -x -C "$V133"
else
  # CI checks out without tags.
  git clone -q --depth 1 --branch v1.3.3 https://github.com/s-actom/arcanexcrm.git "$V133"
fi
check "o kit real da v1.3.3 está disponível" test -f "$V133/selfhost-kit/install.sh"
origin_novo salto
git -C "$SEMENTE" checkout -q v1.3.3
rm -rf "$SEMENTE/selfhost-kit"; cp -R "$V133/selfhost-kit" "$SEMENTE/selfhost-kit"
git -C "$SEMENTE" add -A; git -C "$SEMENTE" commit -qm real; git -C "$SEMENTE" tag -f v1.3.3 >/dev/null
git -C "$SEMENTE" push -qf origin v1.3.3; git -C "$SEMENTE" checkout -q main
clonar salto1; config_env > "$CRM/.env"
# REPO_URL is where v1.3.3 asks for the latest tag: unreachable after the jump.
rodar "$CRM" selfhost-kit/install.sh "REPO_URL=file://$WORK/nao-existe.git" -- --yes
check "a v1.3.3 conclui a instalação" eval '[ "$RC" -eq 0 ] && na_etiqueta v1.3.3'
check "confirma que ela não conseguiu ler a última versão (cai no canal dela)" grep -q "canal 'stable'" "$OUT"
check "e mesmo assim as cinco imagens são as exatas" cinco_em 1.3.3
rodar "$CRM" selfhost-kit/install.sh "REPO_URL=file://$WORK/nao-existe.git" -- --yes
check "repetir (sem variáveis exportadas) mantém as cinco" cinco_em 1.3.3
clonar salto2; config_env > "$CRM/.env"
rodar "$CRM" selfhost-kit/install.sh "REPO_URL=file://$WORK/nao-existe.git" FALTA_TAG=stable -- --yes
# v1.3.3 still calls it the 'latest' channel on screen; what it installs are the exact images.
check "sem GitHub e sem 'stable': não cai na latest" eval 'cinco_em 1.3.3 && ! grep -q "arcanexcrm[a-z-]*:latest" "$CRM/.env" "$DOCKERLOG"'

echo
if [ "$FAILS" -eq 0 ]; then echo "OK — instalação nova sempre de uma versão publicada."; else echo "FALHOU — $FAILS prova(s)."; fi
exit $((FAILS > 0))
