#!/usr/bin/env bash
# A restore that stopped before the access rules: update.sh finishes it, and turns the CRM
# and the API on only when the database accepted the rules, whatever the connection in the
# .env is by then.
#
#   bash tests/shell/regras-isolamento-sem-modulo.test.sh
#
# Which rules are asked for (tables that exist, rules written on two lines or inside the
# function of a module) is measured on a real Postgres, in the transaction that applies
# them: tests/invariants/kit-database-step.test.ts.
#
# Nada aqui toca a máquina de quem roda: `docker`, `crontab`, `flock`, `curl` e
# `uname` são dublês, nenhum container sobe, nenhum crontab real é escrito, e o
# repositório git é descartável (mktemp).
set -uo pipefail
# Isolamento do git: um GIT_DIR herdado (suíte rodada de dentro de um hook ou de
# um `rebase --exec`) manda por cima de todo `cd`/`git -C` dos repositórios
# descartáveis abaixo, e init/commit/config caem no repositório de quem roda.
# Zera o ambiente local do git e dá a identidade por ambiente: nenhum teste
# aqui mede o autor.
unset $(git rev-parse --local-env-vars)
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t.t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t.t

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# O namespace das imagens publicadas, lido da FONTE (selfhost-kit/_common.sh)
# em vez de repetido aqui: o que está sob prova aqui independe de quem publica.
NS="$(sed -n 's/^IMG_NS=\"\(.*\)\"$/\1/p' "$REPO_ROOT/selfhost-kit/_common.sh" | head -1)"
[ -n "$NS" ] || { echo "não consegui ler IMG_NS de _common.sh"; exit 1; }
export NS

WORK="$(mktemp -d)"
# Guarda de raio de ação: com TMPDIR apontando para diretório inexistente o
# `mktemp` acima falha e WORK fica VAZIA — aí "$WORK/bin/docker" vira /bin/docker
# e os dublês abaixo sobrescrevem os binários da máquina de quem roda.
if [ -z "$WORK" ] || [ ! -d "$WORK" ] || [ "$WORK" = / ]; then
  echo "abortado: mktemp -d não devolveu um sandbox (WORK='$WORK') — TMPDIR inválido?" >&2
  exit 1
fi
trap 'rm -rf "$WORK"' EXIT

REAL_UNAME="$(command -v uname)"

FAILS=0
check() {  # check <descrição> <comando de verificação...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
nao_contem() { ! grep -q -- "$1" "$2"; }  # nao_contem <texto> <arquivo>

# ── Dublês ───────────────────────────────────────────────────────────────────
mkdir -p "$WORK/bin"
# O `docker` não sobe nada.
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
case "$* " in
  # Healthcheck do update.sh: o app responde o que ele RESPONDE DE VERDADE
  # (status geral + corpo em JSON), capturado de uma instalação real.
  *" exec "*) printf 'healthy\n{"data":{"status":"healthy","version":"0.1.0","checks":{"supabase":{"status":"ok","latency_ms":268}}}}\n' ;;
  # Imagem em execução, que o agent.sh guarda para poder voltar.
  *" images "*) printf 'sha256:deadbeef\n' ;;
  *" image inspect "*) printf 'x@sha256:aaa\n' ;;
  *" imagetools inspect --raw "*) printf '%s' '{"schemaVersion":2,"manifests":[{"platform":{"os":"linux","architecture":"amd64"}}]}' ;;
  *" imagetools inspect --format "*) printf 'linux/amd64\n' ;;
  *"/*id-do-banco*/"*) printf '%s\n' "${BANCO_ID:-}" ;;
  *" up -d "*) a="$*"; [ "$a" != "${a##*--no-deps }" ] || a='app worker scheduler'
    printf '%s\n' ${a##*--no-deps } >> "$DOCKER_LOG.no-ar" ;;
  *" ps "*"{{.Service}} {{.State}}"*) sed 's/$/ running/' "$DOCKER_LOG.no-ar" 2>/dev/null ;;
  start\ *|ps\ *) [ "$1" = ps ] || echo "$2" >> "$DOCKER_LOG.api"; cat "$DOCKER_LOG.api" 2>/dev/null ;;
esac
exit 0
STUB
# `crontab` guarda a tabela num arquivo: o update.sh instala a linha do agente no
# fim, e escrever no crontab real da máquina de quem roda não é aceitável.
cat > "$WORK/bin/crontab" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" = "-l" ] && { [ -f "$FAKE_CRONTAB" ] && cat "$FAKE_CRONTAB"; exit 0; }
[ "${1:-}" = "-" ] && { cat > "$FAKE_CRONTAB"; exit 0; }
exit 0
STUB
# flock não existe no macOS e o kit depende dele; a exclusão mútua não está sob
# prova aqui, então este dublê só deixa passar.
cat > "$WORK/bin/flock" <<'STUB'
#!/usr/bin/env bash
exit 0
STUB
# curl: nenhuma saída deste arquivo deve tocar a rede (o heartbeat do agente não
# está sob prova aqui).
cat > "$WORK/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *ghcr.io/token*) printf '%s' '{"token":"teste"}' ;;
  *ghcr.io/v2/*) printf 200 ;;
  *) printf '{"data":{}}\n200' ;;
esac
STUB
# `uname -m` responde x86_64: o `_common.sh` recusa, antes de qualquer trabalho,
# todo update.sh que não roda em amd64 — e aqui quem está sob prova é a
# conferência de regras, não o processador de quem roda a suíte. A recusa de ARM
# tem prova própria em tests/shell/arquitetura-kit.test.sh.
cat > "$WORK/bin/uname" <<STUB
#!/usr/bin/env bash
[ "\$*" = "-m" ] && { printf 'x86_64\n'; exit 0; }
exec "$REAL_UNAME" "\$@"
STUB
chmod +x "$WORK/bin/docker" "$WORK/bin/crontab" "$WORK/bin/flock" "$WORK/bin/curl" "$WORK/bin/uname"
. "$(dirname "${BASH_SOURCE[0]}")/_banco-responde.sh"; banco_responde "$WORK/bin"
export DOCKER_LOG="$WORK/docker.log" FAKE_CRONTAB="$WORK/crontab.txt"
export PATH="$WORK/bin:$PATH"

# ── Instalação de mentira: kit + .env + repo git descartável ─────────────────
# Uma raiz por caso: fixture compartilhada entre casos é como um estado vazado
# vira verde falso — cada caso nasce limpo, como cada instalação de verdade.
montar_instalacao() {  # montar_instalacao <raiz>
  local raiz="$1" proj="$1/arcanex-crm"
  mkdir -p "$proj"
  cp -RL "$REPO_ROOT/selfhost-kit" "$proj/"
  # backup.sh de mentira: deixa uma marca no disco. É o marco "o script já
  # começou a mexer", e ele não faz backup nenhum aqui — o que está sob prova é
  # a conferência de regras, não o backup (que tem prova própria).
  case "$proj/selfhost-kit/backup.sh" in
    "$REPO_ROOT"/*) echo "recuso plantar o dublê dentro do repo"; exit 1 ;;
  esac
  cat > "$proj/selfhost-kit/backup.sh" <<STUB
#!/usr/bin/env bash
touch "$raiz/marca-backup"
STUB
  chmod +x "$proj/selfhost-kit/backup.sh"
  mkdir -p "$proj/supabase"
  echo 'select 1;' > "$proj/supabase/baseline.sql"
  # shellcheck disable=SC2016  # o ${APP_IMAGE} é literal DENTRO do compose
  printf 'services:\n  app:\n    image: \\${APP_IMAGE:-x}\n' > "$proj/docker-compose.prod.yml"
  # O overlay de build local existe no repo de verdade e o caminho de
  # recuperação do update.sh o referencia por nome.
  printf 'services:\n  app:\n    pull_policy: never\n    build:\n      context: .\n' > "$proj/docker-compose.build.yml"
  cat > "$proj/.env" <<ENV
APP_IMAGE=${NS}/arcanex-crm:latest
APP_PULL_POLICY=always
SUPABASE_DB_URL=postgresql://x/y
NEXT_PUBLIC_APP_URL=https://crm.exemplo.com.br
INTERNAL_SECRET=segredo
NUVEMSHOP_OAUTH_ENCRYPTION_KEY=chave-de-teste-com-mais-de-32-letras
ENV
  chmod 600 "$proj/.env"
  (
    cd "$proj" || exit 1
    git init --quiet
    git add -A
    git commit --quiet -m "v0.9.0"
    git tag v0.9.0
  ) >/dev/null 2>&1
}

# rodar <caso> → saída em $OUTFILE, status em $RC
rodar() {
  (cd "$WORK/$1/arcanex-crm" && exec bash selfhost-kit/update.sh --to "${ALVO:-v0.9.0}" --force) > "$OUTFILE" 2>&1 < /dev/null || RC=$?
}

# ── 1. O update.sh conclui a restauração que ficou com o acesso pendente ─────
echo "── 1. Restauração pendente: só religa com o acesso conferido"
pendente() {  # pendente <caso>
  montar_instalacao "$WORK/$1"
  printf '%s\n' quem=repor etapa=banco endereco=x/y identidade=111/y 'servicos=app worker' api=supabase-rest > "$WORK/$1/arcanex-crm/.arcanex-em-curso"
  : > "$DOCKER_LOG"; rm -f "$DOCKER_LOG".*; OUTFILE="$WORK/saida-$1.txt"; RC=0
}
pendente caso8a; BANCO_RECUSA='fn_x()' rodar caso8a
check "reprovado: sai em 1" test "$RC" -eq 1
check "reprovado: a API do banco não volta" nao_contem "^start " "$DOCKER_LOG"
check "reprovado: nem o app" nao_contem " up -d" "$DOCKER_LOG"
check "reprovado: a tela diz por quê" grep -q "DESLIGADOS de propósito" "$OUTFILE"
check "reprovado: a marca fica" test -e "$WORK/caso8a/arcanex-crm/.arcanex-em-curso"
check "reprovado: a volta automática não fica armada" test ! -e "$WORK/caso8a/arcanex-crm/.update-vigia"
pendente caso8c; rodar caso8c
check "conferido: status 0" test "$RC" -eq 0
check "conferido: religa a peça que a restauração parou" grep -q "^start supabase-rest" "$DOCKER_LOG"
check "conferido: sobe o app" grep -q " up -d" "$DOCKER_LOG"
check "conferido: a marca sai" test ! -e "$WORK/caso8c/arcanex-crm/.arcanex-em-curso"

# O operador troca a conexão do .env entre a restauração e a atualização.
echo "── 2. Restauração pendente e outra conexão no .env"
trocar() { printf 'SUPABASE_DB_ADMIN_URL=%s\n' "$2" >> "$WORK/$1/arcanex-crm/.env"; }
n=0
for url in 'postgresql://dono:s@x/y' 'postgresql://dono.p:s@pooler:6543/y'; do
  n=$((n + 1))
  pendente caso9r$n; trocar caso9r$n "$url"
  BANCO_ID=111/y BANCO_RECUSA='fn_x()' rodar caso9r$n
  check "$url, reprovado: sai em 1" test "$RC" -eq 1
  check "$url, reprovado: a API do banco não volta" nao_contem "^start " "$DOCKER_LOG"
  check "$url, reprovado: nem o app" nao_contem " up -d" "$DOCKER_LOG"
  check "$url, reprovado: a marca fica" test -e "$WORK/caso9r$n/arcanex-crm/.arcanex-em-curso"
  pendente caso9c$n; trocar caso9c$n "$url"
  BANCO_ID=111/y rodar caso9c$n
  check "$url, conferido: status 0" test "$RC" -eq 0
  check "$url, conferido: religa a API do banco" grep -q "^start supabase-rest" "$DOCKER_LOG"
  check "$url, conferido: a marca sai" test ! -e "$WORK/caso9c$n/arcanex-crm/.arcanex-em-curso"
done
pendente caso9o; trocar caso9o 'postgresql://dono:s@outro/y'
BANCO_ID=222/y rodar caso9o
check "outro banco, conferido: status 0" test "$RC" -eq 0
check "outro banco, conferido: sobe o app" grep -q " up -d" "$DOCKER_LOG"
check "outro banco: a API do que não terminou fica desligada" nao_contem "^start " "$DOCKER_LOG"
check "outro banco: e a tela diz qual peça" grep -q "segue desligada: supabase-rest" "$OUTFILE"
# A API que ficou desligada só volta com a conferência fechada no banco dela.
API="$WORK/caso9o/arcanex-crm/.arcanex-em-curso-api"
check "outro banco: a API desligada fica guardada" grep -qx "api=supabase-rest" "$API"
: > "$DOCKER_LOG"; RC=0; BANCO_ID=222/y rodar caso9o
check "atualização seguinte: status 0" test "$RC" -eq 0
check "atualização seguinte: a API segue desligada" nao_contem "^start " "$DOCKER_LOG"
trocar caso9o 'postgresql://dono:s@x/y'
: > "$DOCKER_LOG"; RC=0; BANCO_RECUSA='fn_x()' rodar caso9o
check "de volta ao banco dela, reprovado: a API segue desligada" nao_contem "^start " "$DOCKER_LOG"
check "de volta ao banco dela, reprovado: e a tela diz" grep -q "DESLIGADOS de propósito" "$OUTFILE"
: > "$DOCKER_LOG"; RC=0; rodar caso9o
check "de volta ao banco dela, conferido: a API volta" grep -q "^start supabase-rest" "$DOCKER_LOG"
check "de volta ao banco dela, conferido: nada fica guardado" test ! -e "$API"
pendente caso9p; trocar caso9p 'postgresql://dono:s@outro/y'
BANCO_ID=222/y BANCO_RECUSA='fn_x()' rodar caso9p
check "outro banco, reprovado: a API do banco não volta" nao_contem "^start " "$DOCKER_LOG"
check "outro banco, reprovado: nem o app" nao_contem " up -d" "$DOCKER_LOG"

# O kit do alvo é o que manda depois do checkout: v0.8.0 aqui não tem a função.
echo "── 3. Restauração pendente e uma versão que não conhece a conferência"
versao_antiga() {  # versao_antiga <caso>
  (
    cd "$WORK/$1/arcanex-crm" || exit 1
    git checkout --quiet -b antiga v0.9.0
    sed -i.bak '/^acesso_pendente() /d' selfhost-kit/_common.sh && rm selfhost-kit/_common.sh.bak
    git commit --quiet -am "v0.8.0" && git tag v0.8.0 && git checkout --quiet v0.9.0
  ) >/dev/null 2>&1
}
no_alvo() { [ "$(git -C "$WORK/$1/arcanex-crm" describe --tags --exact-match HEAD 2>/dev/null)" = "$2" ]; }
pendente caso10; versao_antiga caso10
ALVO=v0.8.0 rodar caso10
check "recusa com o código de quem não começou (3)" test "$RC" -eq 3
check "o código não troca" no_alvo caso10 v0.9.0
check "sem backup, sem parar e sem subir nada" test ! -e "$WORK/caso10/marca-backup"
check "nenhum contêiner é tocado" nao_contem "stop\|start\| up -d" "$DOCKER_LOG"
check "a marca fica" test -e "$WORK/caso10/arcanex-crm/.arcanex-em-curso"
check "diz como concluir na versão instalada" grep -q "Para concluir:" "$OUTFILE"
rm "$WORK/caso10/arcanex-crm/.arcanex-em-curso"; RC=0
ALVO=v0.8.0 rodar caso10
check "sem restauração pendente, a mesma ida segue (controle)" no_alvo caso10 v0.8.0
pendente caso10b; versao_antiga caso10b
mv "$WORK/caso10b/arcanex-crm/.arcanex-em-curso" "$WORK/caso10b/arcanex-crm/.arcanex-em-curso-api"
SINGLE_SERVER=1 ALVO=v0.8.0 rodar caso10b
check "single-server, só com a API desligada: também recusa" test "$RC" -eq 3
check "single-server, só com a API desligada: o código não troca" no_alvo caso10b v0.9.0

printf '\n'
if [ "$FAILS" -eq 0 ]; then echo "OK — todas as provas passaram."; else echo "FALHOU — $FAILS prova(s)."; fi
exit $((FAILS > 0))
