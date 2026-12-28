#!/usr/bin/env bash
# Atualiza o Arcanex CRM na VPS: código novo + banco + app — com BACKUP antes e
# CHECAGEM DE SAÚDE depois. Um comando só, pensado pra quem não é técnico:
#
#   bash selfhost-kit/update.sh
#
# Flags:
#   --force        instala a versão pedida mesmo que ela seja igual ou ANTERIOR
#                  à que já está aqui (é o jeito explícito de voltar no tempo)
#   --skip-backup  pula o backup automático (não recomendado)
#   --to <tag>     instala essa tag em vez da mais recente publicada
#
# Parou no meio (queda de energia, kill, erro)? Rode de novo o mesmo comando: ele
# continua de onde ficou. Para desistir, --to <versão de antes>.
# Absoluto e resolvido ANTES do `enter_project`, que faz `cd`: depois dele um
# `dirname "$0"` relativo apontaria para o lugar errado, e o único sintoma seria
# um script do kit "não encontrado" no meio da atualização.
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
# `_common.sh` hands over to the update.sh on the disk when the one running does not do it
# by itself (`tomar_o_comando`). This one does.
ESTE_UPDATE_ENTREGA=1
# A code switch that was cut leaves this file without some of those it reads (git removes before
# it writes), or with half of `_common.sh`, or with the one of the other version: its last
# line, the call above, is missing then.
if [ -f "$KIT_DIR/../.arcanex-em-curso" ]; then
  ( cd "$KIT_DIR/.."
    faltam="$(git ls-files -d -- selfhost-kit)"
    [ "$(tail -n 1 selfhost-kit/_common.sh 2>/dev/null)" = tomar_o_comando ] || faltam="$faltam selfhost-kit/_common.sh"
    # shellcheck disable=SC2086
    [ -z "$faltam" ] || { rm -f "$(git rev-parse --git-path index.lock)"; git checkout --quiet HEAD -- $faltam; } )
fi
source "$KIT_DIR/_common.sh"
# O aviso que assume a porta enquanto o CRM esta parado. Fica em arquivo
# proprio porque so a ATUALIZACAO para o CRM — install.sh e agent.sh sourceiam
# `_common.sh` e nao tem o que anunciar.
# shellcheck source=manutencao.sh
source "$KIT_DIR/manutencao.sh"
# shellcheck source=_proxies-confiaveis.sh
source "$KIT_DIR/_proxies-confiaveis.sh"
cli_override="${ARCANEX_IDIOMA_CLI:-}"
enter_project
ARCANEX_IDIOMA_CLI="${cli_override:-${ARCANEX_IDIOMA_CLI:-}}" NONINTERACTIVE=1 perguntar_idioma_cli

# ── Cadeado: uma atualização por vez, inclusive contra o painel (#5052) ─────
# O `.update.lock` existia, mas só o `agent.sh` (o botão "Atualizar agora") o
# tomava: o `update.sh` rodado pelo terminal entrava sem cadeado nenhum, e duas
# atualizações podiam aplicar o `supabase/baseline.sql` no MESMO banco ao mesmo
# tempo — o par de erros do incidente 1.118 → 1.119 (`cannot change name of
# input parameter`), em duas aplicações defasadas em 2,75–3,5 s (medido no
# #5030). O baseline é DDL: uma aplicação pode dropar o que a outra recém-criou,
# e o banco fica sem a regra, sem erro visível na tela.
#
# O cadeado é tomado AQUI, antes de tudo, para a ordem valer de ponta a ponta:
# cadeado → backup → código → banco. Tomá-lo depois do backup (:303) não
# serviria — dois backups concorrentes disputariam a mesma pasta (#4222), e a
# corrida que interessa é a do banco.
#
# 🔴 O caminho do BOTÃO passa por aqui também, e chega com o cadeado na mão: o
# `agent.sh` abre o fd 9, trava e chama este script como FILHO. Tentar `flock -n`
# num descritor NOVO ali faria o botão travar contra o próprio pai (o cadeado é
# da descrição de arquivo aberta, e o pai é o dono) — o update nunca rodaria.
# Por isso a trava HERDADA é detectada e reaproveitada: o filho não re-toma nem
# sai. Só o caminho do terminal toma um cadeado próprio.
#
# O cadeado NÃO é solto em gatilho nenhum: quem o solta é o kernel, quando o
# processo termina. O `exec` que entrega o comando ao kit novo o leva junto.
#
# As funções do cadeado moram no `_common.sh`: o `restore.sh` toma o mesmo.
# A recusa é DIDÁTICA de propósito: quem roda o update.sh no terminal precisa
# saber que quem está trabalhando é o painel, e que a saída foi limpa. Sai com 0
# porque nada falhou — a atualização vai acontecer, só não é esta execução (o
# `agent.sh` sai do mesmo jeito quando não pega o cadeado).
recusar_por_trava_ocupada() {
  c_ylw "⚠ Já há uma atualização em andamento pelo painel (ou por outro terminal) — esta execução saiu sem fazer nada."
  c_ylw "  O cadeado é o '$PROJECT_DIR/.update.lock'. Duas atualizações ao mesmo tempo aplicariam o"
  c_ylw "  mesmo supabase/baseline.sql no MESMO banco em paralelo — foi o que produziu o par de erros"
  c_ylw "  'cannot change name of input parameter' do incidente 1.118 → 1.119."
  c_ylw "  Não parei serviço, não baixei código, não toquei no backup nem no banco."
  c_ylw "  Espere a atualização em andamento terminar e rode este comando de novo."
  c_ylw "  Para acompanhar a que está rodando:  tail -f $PROJECT_DIR/.update.log"
  exit 0
}
tomar_trava_de_atualizacao || recusar_por_trava_ocupada

aviso_rede_do_supabase

# ── 0-. Um só fim para toda saída (#1955) ───────────────────────────────────
#
# Toda execução acaba aqui: êxito, recusa, erro, Ctrl-C. Antes de a atualização
# assumir (ASSUMIU, gravado o registro) não há nada para desfazer, só o diagnóstico
# para escrever: ele sai num arquivo, nunca na tela, porque era o que faltava nas
# execuções que morriam antes de chegar ao banco. Depois disso, quem decide é o que
# aconteceu com o BANCO: entrou, ficou como estava, ou ainda não se sabe. O CRM que
# corria volta nos dois primeiros casos. Um corte que não passa por aqui (kill -9,
# falta de energia) deixa o registro, e a execução seguinte continua dali.
DIAGNOSTICO_ARQUIVO="$PROJECT_DIR/.arcanex-update-diagnostico.log"
UPDATE_STATUS="em andamento"
UPDATE_ETAPA="início, antes de decidir a versão"
ASSUMIU=""; ACABOU=""; PAROU=""; BASE=igual; BANCO_ABERTO=""; VOLTA=""; RESTAURO=""; REGRAS_ABERTAS=""; SERVICOS=""; SERVICOS_FORA=""

# The pins of the version that was running, kept before they change. A run that was cut after
# changing them left the good copy on the disk: taking another now would save the new ones.
armar_volta_dos_pins() {
  if [ "$ORIGEM" != "$TARGET_TAG" ] && [ -f "$SNAPSHOT_DE_VERSAO" ] \
     && [ "$(tag_da_imagem "$(valor_do_env .env APP_IMAGE)")" = "${TARGET_TAG#v}" ]; then
    ROLLBACK_ENV_SNAPSHOT="./$SNAPSHOT_DE_VERSAO"; ROLLBACK_ENV_ARQUIVO=.env
  else
    armar_rollback_de_versao .env
  fi
}
voltar_ao_codigo() {  # <branch, tag or commit>
  reparar_troca_de_codigo "$(ler_registo alvo)"
  git checkout --quiet "$1" 2>/dev/null
}
dizer_regras_abertas() {
  [ -n "$REGRAS_ABERTAS" ] || return 0
  c_ylw "$(t "  Três regras do banco ficam como a {1} precisa: quem atende grava a mensagem com anexo, quem abre os produtos vê o custo, e a resposta guardada de cada pedido fica ao alcance de qualquer pessoa da mesma empresa. A próxima atualização fecha as três." "$REGRAS_ABERTAS")"
}
como_ficou() {  # says what was measured, never what should have happened
  local versao; versao="$(versao_dos_pins "$1")"
  if [ -z "$SERVICOS" ]; then c_ylw "$(t "  Nenhum serviço do CRM corria neste servidor, e não liguei nenhum.")"
  elif [ -n "$SERVICOS_FORA" ]; then
    c_red "$(t "⛔ Não voltaram: {1}. Para ligar à mão:  {2}" "$SERVICOS_FORA" "docker compose $(dc_files) up -d --no-deps $SERVICOS_FORA")"
  elif [ -n "$PAROU" ]; then c_grn "$(t "✓ O CRM voltou na {1}." "$versao")"
  else c_grn "$(t "✓ O CRM segue no ar na {1}: não o parei." "$versao")"; fi
}
desfazer() {
  manutencao_desce
  if [ -n "$RESTAURO" ]; then
    avisar_sistema_desligado; avisar_api_de_outro_banco
    vigia_encerrar   # off on purpose: the host's agent must not "go back" over it
    return
  fi
  # Our own transaction first: while nobody knows whether it is over, the older version
  # must not come back under it.
  if [ -n "$BANCO_ABERTO" ]; then
    if [ "$(BANCO_PERGUNTAS=12 acabar_sessao_do_banco)" = desconhecido ]; then
      c_red "$(t "O banco não responde, e não sei se a mudança entrou. Ele está inteiro nos dois casos. O CRM fica desligado até eu saber.")"
      c_ylw "$(t "  Quando o banco voltar, rode:  {1}" "bash selfhost-kit/update.sh")"
      # 3: the agent of the host has nothing to undo, and must not turn the CRM on.
      [ "$rc" -ge 128 ] || rc="$REFUSED_RC"
      return
    fi
  fi
  religar_o_supabase
  if [ -n "$VOLTA" ]; then
    [ -n "${ROLLBACK_ENV_SNAPSHOT:-}" ] || armar_volta_dos_pins
    restaurar_versao_anterior
    supabase_como_na "$ORIGEM"
    # shellcheck disable=SC2086
    [ -z "$PAROU" ] || ligar_servicos $SERVICOS
    c_ylw "$(t "A volta para a {1} não terminou. Os dados não foram tocados." "$TARGET_TAG")"
    como_ficou "$ORIGEM"
    dizer_regras_abertas
    c_ylw "$(t "  Para continuar:  {1}" "bash selfhost-kit/update.sh")"
    c_ylw "$(t "  Para ficar na {1}:  {2}" "$ORIGEM" "bash selfhost-kit/update.sh --to $ORIGEM --force")"
    return
  fi
  supabase_como_na "$ORIGEM"
  if [ "$BASE" = igual ]; then
    # shellcheck disable=SC2086
    [ -z "$PAROU" ] || ligar_servicos $SERVICOS
    if voltar_ao_codigo "$CODIGO"; then
      apagar_registo; vigia_encerrar
    else
      c_ylw "$(t "⚠ Não consegui devolver o código à versão anterior ({1})." "$CODIGO")"
    fi
    c_ylw "$(t "A {1} não entrou, e o banco ficou como estava." "$TARGET_TAG")"
    como_ficou "$ORIGEM"
    c_ylw "$(t "  Para tentar de novo:  {1}" "bash selfhost-kit/update.sh --to $TARGET_TAG$([ "$ORIGEM" != "$TARGET_TAG" ] || printf ' --force')")"
    # Nothing changed: 3, the same as a refusal.
    [ "$rc" -ge 128 ] || rc="$REFUSED_RC"
    return
  fi
  # The newer database may already be in: the older version runs over it.
  [ -n "${ROLLBACK_ENV_SNAPSHOT:-}" ] || armar_volta_dos_pins
  restaurar_versao_anterior
  abrir_para_a_versao_anterior "$ORIGEM"
  PAROU=1
  # shellcheck disable=SC2086
  parar_o_que_nao_corria $SERVICOS
  # shellcheck disable=SC2086
  ligar_servicos $SERVICOS
  if [ "$BASE" = novo ]; then c_ylw "$(t "O banco já está na {1}; falta ligar a versão nova." "$TARGET_TAG")"
  else c_ylw "$(t "A atualização para a {1} parou no passo do banco. Ele está inteiro." "$TARGET_TAG")"; fi
  como_ficou "$ORIGEM"
  dizer_regras_abertas
  c_ylw "$(t "  Para continuar:  {1}" "bash selfhost-kit/update.sh")"
  [ "$ORIGEM" = "$TARGET_TAG" ] || c_ylw "$(t "  Para ficar na {1}:  {2}" "$ORIGEM" "bash selfhost-kit/update.sh --to $ORIGEM --force")"
}
ao_sair() {
  local rc=$?
  set +e
  trap '' INT TERM HUP PIPE
  if [ -n "$ASSUMIU" ] && [ -z "$ACABOU" ]; then desfazer; fi
  diagnostico_de_atualizacao "$rc"
  # The agent of an older version takes any other code for "nothing came back", and turns on by
  # itself the app with what it depends on: WAHA with the older image, and what was off on purpose.
  # What had to come back is decided above. This version's agent asks for the real one (MEDE).
  if [ "$rc" != 0 ] && [ -n "${ARCANEX_AGENT_REPORT:-}" ] && [ -z "${ARCANEX_AGENT_MEDE:-}" ]; then rc="$REFUSED_RC"; fi
  exit "$rc"
}
trap ao_sair EXIT
# A signal ENDS the run: with the handler alone bash resumed after it.
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
# When the disk is full, nothing has been stopped yet.
assumir() {  # key=value...
  gravar_registo "$@" || refuse "$(t "Não consegui gravar em {1} (disco cheio ou sem permissão?). Não parei nem mudei nada." "$PROJECT_DIR")"
  ASSUMIU=1
}

FORCE=""; SKIP_BACKUP=""; TARGET_TAG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1 ;;
    --skip-backup) SKIP_BACKUP=1 ;;
    --to) shift; TARGET_TAG="$1" ;;
  esac
  shift
done

# ── 0-. Esta cópia do repo é a dona dos contêineres? ─────────────────────────
# Antes do cron e antes do git: uma segunda cópia que atualiza por cima recria o
# parque com o .env DELA. Foi o que deixou o WhatsApp de uma VPS real três dias
# em 401. Ver `recusar_projeto_de_outra_arvore` em _common.sh.
recusar_projeto_de_outra_arvore || die "Atualização interrompida para não quebrar a instalação que está no ar."
# A value Caddy cannot read would only show when it restarts, with the site down. With a run to
# finish the answer comes below, where a refusal also puts back what that run had changed.
em_curso || conferir_proxies_confiaveis .env || exit "$REFUSED_RC"

# Single-server: o Supabase desta VPS também tem dono. E o e-mail de acesso
# (GoTrue) acompanha o SMTP do CRM AQUI, antes da decisão de versão: é este
# comando que o instalador ensina a rodar depois de configurar /admin/email, e
# "já está na versão mais recente" sairia sem entregar a troca.
if [ "${SINGLE_SERVER:-0}" = "1" ]; then
  recusar_supabase_de_outra_arvore || die "Atualização interrompida para não mexer no Supabase de outra instalação."
  # A porta direta do GoTrue acompanha o `signup_mode` da instalação (#1653).
  # Antes do SMTP de propósito: é o caminho que roda MESMO quando o update não
  # tem nada a atualizar (a saída "você já está na versão mais recente" fica
  # mais abaixo), então quem trocou "só convite" na tela e rodou o update leva
  # o `DISABLE_SIGNUP` no mesmo comando — e é ele que fecha
  # `POST /auth/v1/signup` para quem tem a anon key. Esta chamada roda com o
  # kit ANTERIOR ao checkout; a da versão nova fica dentro de
  # `atualizar_supabase_single_server` (_common.sh), mais abaixo.
  if sincronizar_signup_mode_do_gotrue; then
    dc_supabase up -d --no-deps auth >/dev/null 2>&1 || c_ylw "⚠ Não consegui reiniciar o auth do Supabase com o modo de cadastro (#1653)."
  fi
  sincronizar_limite_de_tentativas_do_gotrue
  if sincronizar_smtp_do_gotrue; then
    dc_supabase up -d --no-deps auth >/dev/null 2>&1 || c_ylw "⚠ Não consegui reiniciar o auth do Supabase com o SMTP do CRM."
  else
    # #2755 — o aviso diz POR QUE rodar de novo: o app não leva o SMTP de
    # /admin/email ao GoTrue, quem leva é a chamada logo acima. Sem o porquê,
    # "rode de novo" parecia ordem sem motivo. Não citamos o painel de
    # Atualização: o botão dele só aparece quando há versão nova.
    c_ylw "⚠ Sem SMTP no CRM: 'esqueci a senha' e a confirmação de cadastro não enviam e-mail. Configure em /admin/email e rode bash selfhost-kit/update.sh de novo (ele roda mesmo sem versão nova) — é ele que leva o SMTP ao serviço de login."
  fi
fi

# ── 0. Liga o agente da tela ANTES de qualquer decisão de versão ─────────────
# Instalar o cron aqui, e não no fim, é o que faz o bootstrap ter fim: os
# caminhos "já está na versão mais recente" e "essa versão é anterior à sua"
# saem do script mais abaixo, e se o cron dependesse deles a atualização pela
# tela nunca ligaria justamente em quem já está em dia. É idempotente.
setup_update_agent_cron

# Must exist before the first `up -d` so a new app never falls back to the
# build-embedded key. The helper preserves an existing key.
ensure_next_actions_key .env

# ── 0+. O par VAPID também em quem não vai atualizar nada ───────────────────
# A tela de Notificações manda rodar a atualização, sem --force. Quem já está na
# última versão sai pela saída "nada a atualizar" logo abaixo, e quem segue a
# `main` sai pela recusa de versão anterior: sem esta chamada, nos dois o par
# nunca nasceria. Só na lacuna, nunca troca um par existente (D6).
#
# Aqui o par só vai para o .env. Quem sobe o app e o worker de novo para lê-lo é
# `subir_para_ler_o_par`, e SÓ nas duas saídas sem atualização: no caminho de
# atualização de verdade o `up -d` lá embaixo já recria os dois, e as recusas de
# uma atualização real (registro fora, árvore suja) prometem não ter parado
# nada — ali o par liga na atualização que vier depois.
PAR_VAPID_CRIADO=""
PAR_LIGADO_AGORA=""
completar_par_vapid .env

subir_para_ler_o_par() {
  [ -n "$PAR_VAPID_CRIADO" ] || return 0
  if acesso_pendente; then return 0; fi
  PAR_VAPID_CRIADO=""
  # `never`: recriar para ler o .env, nunca trocar de imagem. Com tag de canal
  # (`always`) o compose baixaria o topo do canal antes de recriar — app novo sem
  # o baseline, logo antes de uma recusa que diz que nada mudou.
  if ( export APP_PULL_POLICY=never WORKER_PULL_POLICY=never; dc up -d --no-deps app worker ) >/dev/null 2>&1; then
    PAR_LIGADO_AGORA=1
    c_grn "$(t "✓ app e worker reiniciados para ligar os avisos com o app fechado")"
  else
    c_ylw "$(t "⚠ Criei as chaves dos avisos com o app fechado, mas não consegui reiniciar o app e o worker. Os avisos ligam quando eles reiniciarem, o que acontece sozinho na próxima atualização.")"
  fi
}

# ── 1. O que ficou por acabar? ───────────────────────────────────────────────
# O registro (`.arcanex-em-curso`, _common.sh) existe quando uma atualização, uma volta
# ou uma restauração parou no meio. Sem `--to`, esta execução continua de lá.
CURRENT_TAG="$(git describe --tags --exact-match HEAD 2>/dev/null || true)"
REG_ETAPA=""; RETOMA=""; DESISTE=""; ORIGEM=""; CODIGO=""

# ── 1.a Uma restauração: faltam as regras de acesso ──────────────────────────
# Fica fechada até ao `commit`. Nada de versão nova aqui: o que muda é o banco, com o
# código que já está no disco.
! banco_por_identificar || refuse "$(t "O banco não respondeu. Não mexi nele.")"
retomar_restauro_deste_banco || true
! restauro_deste_banco_tapado || refuse "$(t "Este banco está incompleto: não ligo o CRM nele. Não mexi em nada.")"
if acesso_pendente; then
  INSTALADA="$(versao_no_disco)"
  if [ -n "$TARGET_TAG" ] && [ "$TARGET_TAG" != "$INSTALADA" ]; then
    avisar_sistema_desligado
    refuse "$(t "Não dá para ir para a {1} antes de concluir a restauração. Não mexi em nada." "$TARGET_TAG")"
  fi
  marca_deste_banco "$(arquivo_em_curso)" && DESTE_BANCO=1 || DESTE_BANCO=""
  REG_ETAPA="$(ler_registo etapa)"
  if [ -n "$DESTE_BANCO" ] && [ "$REG_ETAPA" != banco ] && [ "$REG_ETAPA" != ficheiros ]; then
    avisar_sistema_desligado
    refuse "$(t "Este banco está incompleto: não ligo o CRM nele. Não mexi em nada.")"
  fi
  [ -z "$DESTE_BANCO" ] || case "$(tabelas_nossas)|$REG_ETAPA" in
    0\|*) avisar_sistema_desligado
      refuse "$(t "Este banco está vazio: o que a cópia trouxe já não está nele. Para repor, rode:  {1}" "bash selfhost-kit/restore.sh <arquivo-db-*.sql.gz>")" ;;
    \|ficheiros) refuse "$(t "O banco não respondeu. Não mexi nele.")" ;;
  esac
  TARGET_TAG="$INSTALADA"; ORIGEM="$INSTALADA"; RESTAURO=1; ASSUMIU=1
  medir_o_que_para
  pausar_o_que_fala_com_o_banco
  if [ -z "$DESTE_BANCO" ] || [ "$REG_ETAPA" = banco ]; then
    step "$(t "Acabando a restauração: as regras de acesso do banco")"
    EXTRA=""
    if [ -n "$DESTE_BANCO" ]; then
      EXTRA="$(ler_registo porta)"; EXTRA="${EXTRA:-$SQL_DA_PORTA}"
      [ "$(ler_registo copia)" != antiga ] || EXTRA="$EXTRA $(sql_para_fechar_a_copia supabase/baseline.sql)"
    fi
    criar_extensoes || true
    if ! aplicar_banco supabase/baseline.sql "$PROJECT_DIR/.arcanex-banco.log" "$EXTRA"; then dizer_porque_nao_entrou "$INSTALADA"; exit 1; fi
    c_grn "$(t "✓ regras de acesso do banco no lugar e conferidas")"
    [ -z "$DESTE_BANCO" ] || gravar_registo etapa=ficheiros || true
  fi
  # The files of the copy belong with its database, not with another one.
  [ -z "$DESTE_BANCO" ] || repor_os_ficheiros || exit 1
  SERVICOS="$(ler_registo servicos)"
  acesso_concluido || die "$(t "Não consegui escrever em {1} (disco cheio ou sem permissão?)." "$PROJECT_DIR")"
  RESTAURO=""; ACABOU=1; UPDATE_STATUS="concluído"
  travao_do_login
  dizer_avisos_do_banco "$INSTALADA" || true
  if [ "${SINGLE_SERVER:-0}" != 1 ] && [ -z "$PARADOS" ]; then
    c_ylw "$(t "⚠ Supabase na nuvem: se você desligou a Data API, ligue-a de novo no painel.")"
  fi
  religar_o_supabase
  # shellcheck disable=SC2086
  ligar_servicos $SERVICOS
  [ -z "$DESTE_BANCO" ] || conferir_o_env_da_copia
  PAROU=1; como_ficou "$INSTALADA"
  [ -z "$SERVICOS_FORA" ] || exit 1
  exit 0
fi

# ── 1.b Uma atualização ou uma volta ─────────────────────────────────────────
# Daqui em diante toda saída passa por `desfazer`: o que a execução cortada parou volta,
# mesmo que esta não chegue a fazer nada.
if em_curso; then
  REG_ETAPA="$(ler_registo etapa)"; ORIGEM="$(ler_registo origem)"; CODIGO="$(ler_registo codigo)"
  SERVICOS="$(ler_registo servicos)"; ASSUMIU=1
  case "$REG_ETAPA" in
    banco)   BASE=incerta; BANCO_ABERTO=1; PAROU=1 ;;
    imagens) BASE=novo; PAROU=1 ;;
  esac
  if [ "$(ler_registo quem)" = atualizar ]; then
    if [ -z "$TARGET_TAG" ] || [ "$TARGET_TAG" = "$(ler_registo alvo)" ]; then
      RETOMA=1; TARGET_TAG="$(ler_registo alvo)"
      [ "$(ler_registo sentido)" != volta ] || { VOLTA=1; PAROU=1; }
    elif [ "$TARGET_TAG" = "$ORIGEM" ] && [ "$(ler_registo sentido)" != volta ]; then
      DESISTE=1
    fi
  fi
fi

conferir_proxies_confiaveis .env || exit "$REFUSED_RC"

# With the tables of the CRM in it, even with no data, restore.sh would not take the database
# any more. No answer is not an empty database.
recusar_o_banco_vazio() {
  [ "$(tabelas_nossas)" != 0 ] || refuse "$(como_sair_do_banco_vazio)"
}

# ── 1.c Tem atualização mesmo? ───────────────────────────────────────────────
if [ -z "$RETOMA$DESISTE" ]; then
  step "$(t "Procurando atualizações")"
  git fetch --tags --quiet origin 2>/dev/null || c_ylw "⚠ não consegui falar com o GitHub — sigo com o código que já está aqui."
fi
# A AUTORIDADE é a release publicada, NUNCA a maior tag — ver
# `ultima_release_estavel` em _common.sh. Um `TARGET_TAG` passado à mão
# continua valendo (instalar uma versão específica é operação legítima de
# quem sabe o que está fazendo); o que deixou de existir é ESCOLHER sozinho a
# maior tag, que instalaria código sem release publicada.
[ -n "$TARGET_TAG" ] || TARGET_TAG="$(ultima_release_estavel)"
[ -n "$TARGET_TAG" ] || die "Não encontrei nenhuma versão publicada para instalar. (Tag existir não basta: o alvo é a última release estável publicada no GitHub. Se o servidor não conseguiu falar com a API, tente de novo mais tarde; para instalar uma versão específica, passe --to vX.Y.Z.)"
git rev-parse --verify --quiet "${TARGET_TAG}^{commit}" >/dev/null \
  || die "Não conheço a versão $TARGET_TAG aqui. Confira o nome (ex.: v1.1.0) ou tente de novo quando o servidor conseguir falar com o GitHub."

# De onde se saiu. Um registro que já existe manda: a origem e os serviços só são medidos
# uma vez, porque depois de um corte o que se mede já é o meio do caminho.
if ! em_curso || [ "$(ler_registo quem)" != atualizar ] || { [ -z "$RETOMA" ] && [ "$(ler_registo sentido)" = volta ]; }; then
  medir_a_origem "$CURRENT_TAG" "$(git symbolic-ref --quiet --short HEAD 2>/dev/null || git rev-parse HEAD)"
fi

# O código estar em dia NÃO significa que o app está: quem roda é a imagem.
# Uma atualização interrompida depois do checkout (queda de rede, falta de
# memória no meio do docker pull) deixa o repositório novo e a imagem velha.
# Por isso «nada a atualizar» exige três coisas: nada por acabar, o código no alvo e o
# `.env` a apontar para ele. A última cobre um corte dentro de um kit anterior ao
# registro. E a imagem republicada sem commit novo (rebuild de segurança) também conta.
image_desatualizada() {
  # O fallback vem de `IMG_APP` (_common.sh, sourceado no topo deste arquivo) e não de
  # um literal: num fork com namespace próprio, o literal apontava para a
  # imagem do UPSTREAM, e um `.env` sem APP_IMAGE comparava o digest local
  # contra um registry que não é o dele.
  local img="${APP_IMAGE:-${IMG_APP}:latest}" local_d remote_d chave pin
  for chave in APP_IMAGE WORKER_IMAGE SCHEDULER_IMAGE; do
    pin="$(tag_da_imagem "$(valor_do_env .env "$chave")")"
    [[ ! "$pin" =~ ^([0-9]+\.[0-9]+\.[0-9]+|[0-9a-f]{12,64}$) ]] || [ "$pin" = "${TARGET_TAG#v}" ] || return 0
  done
  local_d="$(docker image inspect "$img" --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{end}}' 2>/dev/null | sed 's/.*@//')"
  [ -z "$local_d" ] && return 0                 # nem baixada ainda → atualizar
  remote_d="$(docker buildx imagetools inspect "$img" 2>/dev/null | awk '/^Digest:/{print $2; exit}')"
  [ -z "$remote_d" ] && return 1                # sem como consultar → não forçar
  [ "$local_d" != "$remote_d" ]
}

MESMA_TAG=""
[ "$CURRENT_TAG" = "$TARGET_TAG" ] && MESMA_TAG=1

if [ -n "$MESMA_TAG" ] && [ -z "$FORCE" ] && ! em_curso && ! image_desatualizada; then
  # ⛔ O AVISO TAMBÉM DESCE AQUI — esta saída é anterior ao `manutencao_desce`
  # do fluxo normal (mais abaixo) e ao `desfazer` do caminho de erro.
  #
  # MEDIDO numa VPS real: uma atualização morreu logo depois de `manutencao_sobe`
  # (tag nova já no disco, imagem antiga ainda rodando). O aviso ficou de pé com
  # o apelido de rede `app`, e o Caddy passou a entregar ELE — 503 em tudo:
  # site, crons e webhook do WAHA. O app estava saudável o tempo todo.
  #
  # A volta por cima não existia: como o `git checkout` da tag JÁ tinha
  # acontecido, toda execução seguinte caía nesta linha, dizia "nada a
  # atualizar" e saía — sem nunca tocar no aviso. O CRM ficou 6h30 fora do ar
  # e nem o botão da tela voltava, porque o agente do host também levava 503.
  #
  # `manutencao_desce` é `docker rm -f ... || true`: idempotente, custa nada
  # quando não há aviso nenhum de pé, que é o caso comum desta saída.
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$NOME_DA_MANUTENCAO"; then
    manutencao_desce
    c_ylw "⚠ Havia um aviso de manutenção preso de uma atualização anterior — removido."
    c_ylw "  Enquanto ele estava de pé, o CRM respondia 503 para todo mundo."
    # Aviso preso = a execução anterior morreu no meio (banco e/ou imagem pela
    # metade); "nada a atualizar" sozinho deixaria o app na imagem antiga.
    c_ylw "  A atualização anterior não terminou. Para concluí-la:"
    c_ylw "    bash selfhost-kit/update.sh --to $TARGET_TAG --force"
  fi
  recusar_o_banco_vazio
  c_grn "$(t "✓ Você já está na versão mais recente ({1}). Nada a atualizar." "$TARGET_TAG")"
  subir_para_ler_o_par
  exit 0
fi

# Alvo que JÁ está contido no que roda aqui = andar pra trás, não pra frente.
# Numa instalação que segue a `main`, `git describe --exact-match` é vazio: a
# comparação de tags acima passa batido e, sem esta guarda, o script instalaria
# alegremente uma versão MAIS VELHA que a instalada — desligando o que o dono
# já tem (foi assim que este próprio botão se autodestruiria, voltando pra uma
# imagem que não conhece o agente de atualização). Recusar é o padrão; voltar
# no tempo continua possível, mas só quando alguém pede de propósito.
# Quando o alvo é a MESMA tag já instalada, a guarda não se aplica: não há para
# onde voltar no tempo — só a imagem é que ficou para trás.
if [ -z "$FORCE$MESMA_TAG$RETOMA$DESISTE" ]; then
  is_already_in_head "$TARGET_TAG" && CONTIDA=0 || CONTIDA=$?
  case "$CONTIDA" in
    0) subir_para_ler_o_par
       refuse "A versão $TARGET_TAG é ANTERIOR à que já está instalada neste servidor.
     Instalar ela seria voltar no tempo e desligar coisas que você já tem.
     Não mexi em nada${PAR_LIGADO_AGORA:+ além das chaves dos avisos com o app fechado}: nem no banco, nem na versão do app — está tudo como estava.
     Se você REALMENTE quer voltar para a $TARGET_TAG, rode:
       bash selfhost-kit/update.sh --to $TARGET_TAG --force" ;;
    2) refuse "Não consegui ter CERTEZA de que a versão $TARGET_TAG é mais nova que a instalada
     aqui — a cópia do código neste servidor veio abreviada e eu não consegui completá-la
     (o servidor precisa conseguir falar com o GitHub para isso).
     Prefiro não mexer a arriscar te levar para uma versão anterior sem querer.
     Não mexi em nada. Tente de novo em alguns minutos; se insistir, confira a internet do
     servidor. Para instalar assim mesmo, por sua conta:
       bash selfhost-kit/update.sh --to $TARGET_TAG --force" ;;
  esac
fi

# ── 1.d Ida ou volta? (#2757) ────────────────────────────────────────────────
# Decidida contra o código que está no disco agora. É volta quando o alvo já está contido
# nele, ou quando o kit do alvo não sabe continuar uma atualização por acabar. Uma volta
# muda o código e as imagens; os dados ficam como estão, e por isso ela dispensa a cópia.
if [ -n "$DESISTE" ]; then
  if [ "$REG_ETAPA" = codigo ]; then
    c_ylw "$(t "Volto para a {1}. A atualização parou antes de mexer no banco, e o CRM não chegou a parar." "$TARGET_TAG")"
    voltar_ao_codigo "$CODIGO" || die "$(t "⚠ Não consegui devolver o código à versão anterior ({1})." "$CODIGO")"
    supabase_como_na "$TARGET_TAG"
    ACABOU=1; UPDATE_STATUS="concluído"; apagar_registo; vigia_encerrar
    exit 0
  fi
  VOLTA=1
elif [ -z "$RETOMA" ] && [ -z "$MESMA_TAG" ]; then
  # `2` (não consegui ter certeza) não é volta comprovada.
  if is_already_in_head "$TARGET_TAG" || ! git grep -q '^gravar_registo()' "$TARGET_TAG" -- selfhost-kit/_common.sh 2>/dev/null; then VOLTA=1; fi
fi
if [ -n "$VOLTA" ]; then
  # A volta parte do que está no disco, e é para lá que se retorna se ela falhar.
  [ -n "$RETOMA" ] || ORIGEM="${CURRENT_TAG:-$(git rev-parse HEAD)}"
  c_ylw "$(t "Volto para a {1}. Mudo o código e as imagens; os dados ficam como estão." "$TARGET_TAG")"
fi

# Onde esta execução entra. O começo (espaço, preflight, cópia, troca do código) é do kit
# que estava no disco; daqui em diante manda o do alvo. JA_COMECOU: esse começo já passou.
NO_ALVO=""; JA_COMECOU=""
[ "$(git rev-parse HEAD)" != "$(git rev-parse "${TARGET_TAG}^{commit}")" ] || NO_ALVO=1
if [ -n "$DESISTE" ] || { [ -n "$RETOMA" ] && [ -n "$VOLTA$NO_ALVO" ]; }; then JA_COMECOU=1; fi
if [ -n "$RETOMA" ] && [ -z "${ARCANEX_ENTREGA:-}" ]; then
  case "$VOLTA$REG_ETAPA" in
    1*)     c_ylw "$(t "A volta para a {1} parou no meio. Continuo daí." "$TARGET_TAG")" ;;
    codigo) c_ylw "$(t "A atualização para a {1} parou antes de mexer no banco. Continuo daí." "$TARGET_TAG")" ;;
    banco)  c_ylw "$(t "A atualização para a {1} parou no passo do banco. O banco está inteiro. Continuo daí." "$TARGET_TAG")" ;;
    *)      c_ylw "$(t "O banco já está na {1}; falta ligar a versão nova. Continuo daí." "$TARGET_TAG")" ;;
  esac
fi
unset ARCANEX_ENTREGA

if [ -z "$JA_COMECOU" ]; then
  # Before anything looks at the files: a switch cut halfway left some of the new version,
  # and the check below would take them for changes made by hand.
  [ -z "$RETOMA" ] || reparar_troca_de_codigo "$TARGET_TAG"
  # Aqui já sabemos que há atualização real ou --force. Em ARM64, a release
  # inteira (quatro imagens + WAHA efetiva) é conferida no índice OCI antes de
  # backup, checkout, banco ou contêiner: recusar aqui não deixa nada pela metade.
  # Em AMD64 não há este pré-voo: toda imagem publicada tem amd64, e o preflight
  # geral abaixo (#1955) já confere as quatro imagens em toda arquitetura.
  # Com ARCANEX_BUILD_LOCAL o escape da #1955 vale aqui também: quem pediu
  # construção local não depende do registro, e recusá-la aqui a anularia
  # justamente com o registro fora.
  PLATAFORMA_HOST="$(plataforma_oci_do_host "$(uname -m 2>/dev/null || true)" 2>/dev/null || true)"
  if [ "$PLATAFORMA_HOST" = linux/arm64 ] && ! build_local_pedido; then
    # O motivo vem da própria sonda, e não de uma frase fixa: falta do plugin
    # buildx, imagem publicada pela metade e registro fora têm causas (e
    # consertos) diferentes. Carimbar "não está completa... confira o registry"
    # nas três mandava caçar rede numa VPS cuja rede está boa (#5821) — e a
    # sonda já sabe dizer qual das três é.
    if ! MOTIVO_PLATAFORMA="$(preflight_plataforma_atualizacao "$TARGET_TAG" "$PLATAFORMA_HOST" 2>&1)"; then
      refuse "Atualização NÃO começou — nada foi parado, nada foi baixado, e a versão atual segue no ar.
  Motivo: $MOTIVO_PLATAFORMA
  Não alterei banco, imagens nem código. Resolva o motivo acima e rode de novo:
    bash selfhost-kit/update.sh"
    fi
  fi
  if [ -n "$MESMA_TAG" ] && [ -n "$FORCE" ]; then
    # Com --force na mesma tag ninguém conferiu a imagem: quem chega aqui pediu
    # para refazer (é a saída que a própria atualização ensina quando o banco não
    # termina limpo). Dizer "o app está rodando uma imagem antiga" seria inventar.
    if [ -n "$SKIP_BACKUP" ]; then
      c_ylw "Refazendo a versão $TARGET_TAG, como pedido (--force): banco de novo, e confere o app."
    else
      c_ylw "Refazendo a versão $TARGET_TAG, como pedido (--force): backup e banco de novo, e confere o app."
    fi
  elif [ -n "$MESMA_TAG" ]; then
    c_ylw "O código já está na $TARGET_TAG, mas o app está rodando uma imagem antiga. Vou atualizar a imagem."
  else
    [ -n "$VOLTA" ] || c_ylw "Vou atualizar para a versão $TARGET_TAG com segurança."
  fi

  # ── 1.4 Espaço em disco: a atualização cabe? (#4837) ────────────────────────
  # Antes do preflight porque é local e instantâneo, e antes de QUALQUER escrita
  # porque é o último ponto em que recusar ainda é barato. No incidente que
  # originou esta guarda, o pull morreu no meio com o disco cheio: o app ficou em
  # `Created` e a volta automática falhou seis vezes seguidas — e cada tentativa
  # gravava mais um backup de 1,6 GB, apertando ainda mais o mesmo disco.
  #
  # A conta é conservadora de propósito (imagens em uso + último backup + 20%):
  # quem tem espaço de sobra nem percebe; quem está no limite recebe o número, o
  # motivo e o que fazer, em vez de um `no space left on device` no meio do pull.
  step "$(t "Conferindo o espaço em disco")"
  if ! checar_espaco_para_atualizacao; then
    refuse "$(mensagem_de_espaco_curto)"
  fi
  c_grn "✓ espaço em disco: $(kb_em_gb "$ESPACO_LIVRE_KB") livres; esta atualização pede $(kb_em_gb "$ESPACO_NECESSARIO_KB")"

  # ── 1.5 Preflight: dá para atualizar sem derrubar o que está no ar? (#1955) ──
  # MEDIDO numa instalação real, reproduzido 2x: sem esta pergunta o update parava
  # os serviços e só descobria a hora que o registro não respondia — aí o fallback
  # de construção local consumiu a memória inteira da VPS (OOM no `next-build`) e
  # o app ficou 502 até um restart manual do Docker.
  #
  # ANTES do backup, do checkout e de QUALQUER `docker stop`, de propósito: quando
  # o preflight falha, `refuse` devolve RC 3 (o agent.sh lê como "esta atualização
  # nunca começou" e não tenta desfazer nada) e a versão ATUAL segue no ar.
  step "$(t "Conferindo se dá para atualizar (preflight)")"
  if ! MOTIVO_PREFLIGHT="$(preflight_atualizacao "$TARGET_TAG")"; then
    refuse "Atualização NÃO começou — nada foi parado, nada foi baixado, e a versão atual segue no ar.
  Motivo: $MOTIVO_PREFLIGHT
  Resolva o motivo acima e rode de novo:
    bash selfhost-kit/update.sh"
  fi
  if build_local_pedido; then
    c_grn "✓ preflight — o Docker respondeu; construção local pedida (ARCANEX_BUILD_LOCAL), sem depender do registro."
  else
    c_grn "✓ preflight — as quatro imagens da $TARGET_TAG estão prontas no registro."
  fi
fi

# ── 2-. A volta: o código e as imagens, nunca o banco ───────────────────────
#
# As imagens primeiro e o código no fim: enquanto houver o que fazer, quem está no disco
# é este kit, que sabe continuar. A versão anterior corre sobre o banco novo.
if [ -n "$VOLTA" ]; then
  if [ -z "$NO_ALVO" ]; then
    [ -z "$RETOMA" ] || reparar_troca_de_codigo "$TARGET_TAG"
    pode_trocar_o_codigo "$TARGET_TAG" || refuse "$(t "Há arquivos mudados à mão que impedem trocar para a {1} (veja com 'git status')." "$TARGET_TAG")"
  fi
  if [ -z "$RETOMA" ] || [ "$REG_ETAPA" != codigo ]; then
    step "$(t "Baixando as imagens da {1}" "$TARGET_TAG")"
    VERSAO_ALVO="${TARGET_TAG#v}"
    if ! baixar_imagens_da_versao .env "$VERSAO_ALVO" && FALTAM="$(imagens_em_falta "$VERSAO_ALVO")" && [ -n "$FALTAM" ]; then
      # shellcheck disable=SC2086
      if ! build_local_pedido || ! construir_a_versao_anterior "$TARGET_TAG" $FALTAM; then
        build_local_pedido || c_ylw "$(t "  Para construí-las neste servidor (15 a 25 minutos, exige memória):  {1}" "ARCANEX_BUILD_LOCAL=1 bash selfhost-kit/update.sh --to $TARGET_TAG --force")"
        refuse "$(t "Não consegui baixar as imagens da {1}." "$TARGET_TAG")"
      fi
    fi
    em_curso || SERVICOS="$(servicos_no_ar)" || refuse "$(t "O Docker não respondeu. Não parei nem mudei nada.")"
    # The database step that was cut must be over before the older version comes back.
    if [ -n "$BANCO_ABERTO" ]; then
      [ "$(acabar_sessao_do_banco)" != desconhecido ] || exit "$REFUSED_RC"
      BANCO_ABERTO=""
    fi
    PARADOS="$(ler_registo api | tr ' ' '\n' | sed '/^$/d')"
    assumir quem=atualizar sentido=volta "origem=$ORIGEM" "alvo=$TARGET_TAG" "codigo=$CODIGO" etapa=imagens "servicos=$SERVICOS"
    PAROU=1
    religar_o_supabase
    supabase_como_na "$TARGET_TAG"
    abrir_para_a_versao_anterior "$TARGET_TAG"
    step "$(t "Ligando a {1}" "$TARGET_TAG")"
    armar_volta_dos_pins
    gravar_imagens .env "$VERSAO_ALVO"
    export APP_IMAGE="${IMG_APP}:${VERSAO_ALVO}" WORKER_IMAGE="${IMG_WORKER}:${VERSAO_ALVO}" \
      SCHEDULER_IMAGE="${IMG_SCHEDULER}:${VERSAO_ALVO}" VOICE_AGENT_IMAGE="${IMG_VOICE_AGENT}:${VERSAO_ALVO}"
    garantir_rede_do_proxy
    manutencao_desce
    # shellcheck disable=SC2086
    parar_o_que_nao_corria $SERVICOS
    # shellcheck disable=SC2086
    ligar_servicos $SERVICOS
    [ -z "$SERVICOS_FORA" ] || exit 1
    case " $SERVICOS " in *" app "*)
      wait_app_healthy 20 3 >/dev/null || { c_red "$(t "✖ O app da {1} não respondeu." "$TARGET_TAG")"; exit 1; } ;;
    esac
    gravar_registo etapa=codigo || exit 1
  fi
  if ! voltar_ao_codigo "$TARGET_TAG"; then
    ACABOU=1
    c_ylw "$(t "⚠ O CRM corre na {1}, mas não consegui trocar o código. Veja com 'git status' e rode:  {2}" "$TARGET_TAG" "bash selfhost-kit/update.sh")"
    exit "$REFUSED_RC"
  fi
  # With the compose file and the Caddyfile of that version.
  # shellcheck disable=SC2086
  ligar_servicos $SERVICOS
  case " $SERVICOS " in *" caddy "*) conferir_config_do_proxy || true; recriar_o_proxy || true ;; esac
  apagar_registo; vigia_encerrar; desarmar_rollback_de_versao
  marcar_instalacao_feita "$TARGET_TAG" || true
  ACABOU=1; UPDATE_STATUS="concluído"
  PAROU=1; como_ficou "$TARGET_TAG"
  c_ylw "$(t "  Os dados não mudaram. O que só a {1} conhece fica guardado e parado." "$ORIGEM")"
  dizer_regras_abertas
  if ! grep -q '^gravar_registo()' "$KIT_DIR/_common.sh"; then
    c_ylw "$(t "  Na {1} não repita este comando com --force: ele mexeria no banco. Para sair dela, atualize." "$TARGET_TAG")"
  fi
  [ -z "$SERVICOS_FORA" ] || exit 1
  exit 0
fi

recusar_o_banco_vazio

# ── 2. Backup de segurança ANTES de tocar no banco ───────────────────────────
if [ -z "$SKIP_BACKUP$JA_COMECOU" ]; then
  step "$(t "Backup de segurança (antes de mexer no banco)")"
  # BACKUP_ESPERA_LOCK: dois caminhos chamam o backup.sh (este e o cron diário),
  # e no mesmo segundo eles disputam a mesma pasta (#4222). Aqui não vale "o
  # outro está fazendo": este backup é a rede de segurança DESTA atualização, e
  # seguir sem ele seria pior que esperar o outro terminar. A trava é do
  # backup.sh; aqui só se diz que ela pode ser esperada.
  if BACKUP_COM_ACESSO_PENDENTE=1 BACKUP_ESPERA_LOCK=300 bash "$KIT_DIR/backup.sh"; then
    c_grn "✓ backup feito. Ele só volta num banco VAZIO, não por cima deste (restore.sh; ver selfhost-kit/README.md)."
  else
    if [ -n "${ARCANEX_AGENT_REPORT:-}" ] || [ ! -t 0 ]; then
      refuse "O backup preventivo falhou. Atualização automática interrompida para proteger os dados."
    fi
    c_ylw "⚠ o backup falhou. A atualização NÃO apaga dados (só reorganiza os contatos),"
    c_ylw "  mas o ideal é ter backup."
    read -r -p "Deseja continuar MESMO SEM BACKUP? Digite 'CONTINUAR': " conf
    [ "$conf" = "CONTINUAR" ] || die "Atualização cancelada pelo operador para investigar a falha do backup."
  fi
fi
# Avisa o agente do host (se for ele quem está dirigindo) — é o que faz a tela
# de atualização avançar passo a passo enquanto o app ainda está de pé.
[ -n "${ARCANEX_AGENT_REPORT:-}" ] && [ -z "$JA_COMECOU" ] && eval "${ARCANEX_AGENT_REPORT_CMD}" backup

# ── 3. Código novo ───────────────────────────────────────────────────────────
#
# O registro antes do primeiro ficheiro trocado, e logo a seguir o kit do alvo toma o
# comando no mesmo processo (`exec`): a trava, o reporte ao painel e o código de saída
# seguem com ele. Todo conserto de um passo vale já na atualização que o traz, sem
# duas passadas. As funções e os passos que estavam na memória não tocam em mais nada.
if [ -z "$JA_COMECOU" ]; then
  step "$(t "Baixando o código novo")"
  if ! pode_trocar_o_codigo "$TARGET_TAG"; then
    refuse "Não consegui trocar para a versão $TARGET_TAG (parece haver mudanças locais que divergem).
     Rode 'git status' pra ver, ou peça ajuda. NÃO mexi no banco nem nos serviços."
  fi
  em_curso || SERVICOS="$(servicos_no_ar)" || refuse "$(t "O Docker não respondeu. Não parei nem mudei nada.")"
  assumir quem=atualizar sentido=ida "origem=$ORIGEM" "alvo=$TARGET_TAG" "codigo=$CODIGO" etapa=codigo "servicos=$SERVICOS"
  git checkout --quiet "$TARGET_TAG" || exit "$REFUSED_RC"
  entregar_o_comando
fi

# ── A partir daqui manda o kit do alvo ──────────────────────────────────────
#
# Ida para frente: guarda de onde saiu. É para lá, e só para lá, que o agente do host
# aceita voltar quando o pedido vem do app (ver agent.sh). Reinstalar a mesma versão não
# regrava: a origem continua a da última ida.
if [ "$ORIGEM" != "$TARGET_TAG" ]; then
  printf '%s\n' "$ORIGEM" > "$PROJECT_DIR/${ORIGEM_DA_ATUALIZACAO_ARQUIVO:-.update-de-onde-vim}" 2>/dev/null || true
fi
# A volta fica de prontidão (#2757): a marca que autoriza o agente do host a voltar
# sozinho se o app não responder mais depois disto. É o caso em que o painel está dentro
# do app que parou, e nenhum botão salva. Só com a versão que ESTAVA no ar: fora de
# release não há para onde voltar e `vigia_armar` fica calada. Uma volta não arma. Quem
# encerra a vigília é o agente, quando a janela fecha.
vigia_armar "$ORIGEM"

# Single-server: o Supabase vai para a versão pinada no código novo ANTES do
# banco (o passo 4 pausa peças dele, e um `up` depois as religaria).
if [ "${SINGLE_SERVER:-0}" = "1" ]; then
  # Esta função também sincroniza o modo de cadastro com o GoTrue (#1653).
  atualizar_supabase_single_server || die "O Supabase desta VPS não subiu (erro acima)."
fi

[ -n "${ARCANEX_AGENT_REPORT:-}" ] && eval "${ARCANEX_AGENT_REPORT_CMD}" codigo

# ── 3.5 As imagens novas descem COM O CRM NO AR (#5580) ─────────────────────
# MEDIDO em duas VPS indo para a v1.132.0: ~3 min de CRM fora do ar, quase todo
# de download, e nada no download precisa de app, worker e scheduler parados. Aqui ele
# roda com o CRM atendendo, e o `up -d` do passo 5 sobe imagens que já estão no disco.
#
# Depois do checkout de propósito: o compose que decide QUAIS imagens descem é
# o da versão alvo (um pin novo do WAHA, por exemplo, só existe nele). O `.env` NÃO muda
# aqui: `baixar_imagens_da_versao` (_common.sh) põe as tags novas só no ambiente de um
# subshell.
#
# A DECISÃO de quando a imagem do app não vem também mora aqui, antes de parar
# qualquer coisa: com o registro respondendo, segue (o `up -d` falha e o portão
# constrói aqui, como sempre); sem resposta, recusa com o CRM no ar.
if [ -n "$PAROU" ]; then step "$(t "Baixando as imagens da {1}" "$TARGET_TAG")"; else step "$(t "Baixando as imagens da versão nova (o CRM segue no ar)")"; fi
VERSAO_ALVO="${TARGET_TAG#v}"
DOWNLOAD_ANTECIPADO=0
baixar_imagens_da_versao .env "$VERSAO_ALVO" || DOWNLOAD_ANTECIPADO=$?
# Descidas por uma execução anterior que parou a seguir.
if [ "$DOWNLOAD_ANTECIPADO" = 2 ] && docker image inspect "${IMG_APP}:${VERSAO_ALVO}" >/dev/null 2>&1; then DOWNLOAD_ANTECIPADO=1; fi
case "$DOWNLOAD_ANTECIPADO" in
0) c_grn "✓ imagens da versão ${VERSAO_ALVO} no disco — a parada do CRM fica só para o banco e o reinício" ;;
2)
  if ! build_local_permitido "$VERSAO_ALVO"; then
    refuse "A imagem do app da $TARGET_TAG não desceu e o registro de imagens não responde.
  Sem resposta do registro, construir aqui gastaria a memória desta VPS (#1955).
  Para construir as imagens aqui DE PROPÓSITO (mais lento, exige memória):
    ARCANEX_BUILD_LOCAL=1 bash selfhost-kit/update.sh --to $TARGET_TAG --force"
  fi
  c_ylw "  O registro responde: sigo, e se o reinício não achar a imagem do app, ela é construída aqui (15 a 25 min, com o CRM parado)." ;;
esac

# ── 4. Banco: schema + correções de dados (schema ANTES do app) ──────────────
#
# O baseline inteiro entra numa transação, é conferido lá dentro e só então grava
# (`aplicar_banco`, _common.sh). Recusou, caiu a ligação, morreu este script: o banco fica
# exatamente como estava, e o CRM volta. Não há meio caminho para desfazer.
#
# É DDL, então vai por `url_do_schema` e não pela string do app (issue #192).
#
# ── NINGUÉM FALA COM O BANCO ENQUANTO ELE MUDA ───────────────────────────────
#
# A transação tranca todas as tabelas do produto, e quem as usa sem parar não a deixa
# começar. Medido com o mesmo arquivo, quando ele ainda entrava comando a comando: 113
# travamentos com tudo de pé, 60 com o CRM parado, 0 com CRM, rest, realtime e studio
# parados. Custa ~16s (parar 10,3s, subir 6,0s) numa atualização cuja mediana é 308s.
step "$(t "Atualizando o banco de dados")"
if [ -f supabase/baseline.sql ]; then
  # Before anything stops: a transaction somebody left open would hold the update for minutes.
  if ! ESQUECIDAS="$(transacoes_esquecidas)"; then
    refuse "$(t "O banco não respondeu. Não mexi nele.")"
  fi
  if [ -n "$ESQUECIDAS" ]; then
    c_ylw "$(t "Há ligações com uma transação aberta há mais de um minuto, e elas prendem o banco:")"
    printf '%s\n' "$ESQUECIDAS" | sed 's/^/    /'
    refuse "$(t "Feche o programa que as abriu, ou termine-as com  select pg_terminate_backend(<processo>);  e rode de novo.")"
  fi
  trocar_o_waha   # with the CRM on: what arrives while it is off waits in WAHA
  medir_o_que_para
  # shellcheck disable=SC2086
  gravar_registo etapa=banco "api=$(echo $PARADOS)" \
    || refuse "$(t "Não consegui gravar em {1} (disco cheio ou sem permissão?). Não mexi no banco." "$PROJECT_DIR")"
  # O aviso PRIMEIRO: entre pausar e anunciar, quem estivesse com a tela aberta
  # veria o erro do navegador.
  PAROU=1
  manutencao_sobe
  pausar_o_que_fala_com_o_banco
  criar_extensoes || true
  BASE_DE_ANTES="$BASE"; ABERTO_DE_ANTES="$BANCO_ABERTO"; BASE=incerta; BANCO_ABERTO=1; rc_banco=0
  aplicar_banco "$PROJECT_DIR/supabase/baseline.sql" "$PROJECT_DIR/.arcanex-banco.log" || rc_banco=$?
  case "$rc_banco" in
    0) BASE=novo; BANCO_ABERTO="" ;;
    1) BASE="$BASE_DE_ANTES"; BANCO_ABERTO="" ;;
    2|3) BASE="$BASE_DE_ANTES"; BANCO_ABERTO="$ABERTO_DE_ANTES" ;;   # nothing of this run began
  esac
  if [ "$rc_banco" != 0 ]; then
    dizer_porque_nao_entrou "$TARGET_TAG"
    exit 1
  fi
  c_grn "$(t "✓ banco na {1}: entrou inteiro e as regras de acesso conferem" "$TARGET_TAG")"
  travao_do_login
  # O Supabase religa AQUI, e não no fim: baixar imagem e esperar a saúde do app não
  # precisa dele parado (medido em 2026-09-13: quase três minutos à toa).
  religar_o_supabase
else
  BASE=novo
  c_ylw "⚠ supabase/baseline.sql não encontrado — pulei a parte do banco."
fi
[ "${SINGLE_SERVER:-0}" != 1 ] || aviso_do_teto_do_proxy .env
[ -n "${ARCANEX_AGENT_REPORT:-}" ] && eval "${ARCANEX_AGENT_REPORT_CMD}" banco

# ── 4.5 E-mails de acesso, para quem já estava instalado ────────────────────
# Só COM o token no ambiente, e por isso duas coisas:
#
#  - é assim que um clone ANTIGO recebe os e-mails com a marca dele. O
#    `install.sh` dele nunca chamou este passo (ele não existia), e nenhuma
#    atualização toca em config de auth por conta própria;
#  - sem o token, o script imprimiria o passo manual — útil UMA vez, na
#    instalação, e ruído em toda atualização a partir daí. Atualização que
#    resmunga toda vez ensina a ignorar a saída dela.
#
# E sem o token, UMA vez na vida: quem instalou antes de a entrevista pedir o
# token tem o Site URL do projeto em `localhost:3000` — o link de "esqueci minha
# senha" leva a uma máquina que não existe fora do laptop de quem desenvolve.
# Esse parque não é alcançado por nada: o `install.sh` dele não perguntou o
# token, e o bloco acima só roda com token. Sem esta linha, a população
# REALMENTE quebrada hoje nunca fica sabendo.
#
# Uma vez, e nunca mais — o marcador em disco garante isso, que é o que separa
# um recado de um resmungo mensal. E o texto CONFERE, não acusa: quem já
# configurou à mão está certo, e ler "seus e-mails estão quebrados" numa
# atualização que correu bem seria alarme falso na cara de quem fez tudo certo.
AVISO_SITE_URL=""
MARCA_AVISO_SITE_URL="$PROJECT_DIR/.arcanex-site-url-avisado"
if [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  bash "$KIT_DIR/marca-emails.sh" --projeto "$PROJECT_DIR" || true
  : > "$MARCA_AVISO_SITE_URL" 2>/dev/null || true   # o passo automático rodou
elif [ ! -e "$MARCA_AVISO_SITE_URL" ]; then
  AVISO_SITE_URL=1
fi

# ── 5. App novo ──────────────────────────────────────────────────────────────
step "$(t "Reiniciando o app na versão nova")"
# Imagem da TAG publicada (não "latest" solto): garante que o código (checkout
# acima) e a imagem do container sejam sempre da mesma versão. Gravada no .env,
# não só exportada: o compose lê a imagem de lá, e um `up -d` rodado à mão
# depois voltaria pro ":latest" do install — desfazendo a atualização.
#
# As TRÊS imagens são gravadas juntas, na mesma versão. O worker e o scheduler
# passaram a ter imagem publicada porque, antes, eram `build:`-only no compose:
# `dc pull` os PULAVA ("Skipped - No image to be pulled") e o `dc up -d` abaixo
# recriava o contêiner sobre a imagem velha, sem `--build`. Resultado: o worker
# — que é o runtime do agente de IA — ficava congelado no código do dia da
# instalação e atravessava todas as atualizações. Esta é a linha que conserta
# isso para o parque já instalado, sem que ninguém precise editar arquivo.
#
# `gravar_imagens` também resolve o pull_policy pela mutabilidade da tag: como
# aqui o alvo é sempre uma tag de versão (imutável), sai `missing`. Isso além de
# tudo desfaz o "missing" que um rollback anterior deixava para trás — antes ele
# ficava no .env para sempre, e o `up -d` manual do dono nunca mais puxava nada.
# Lido ANTES de `gravar_imagens` corrigir — senão a informação some. Este é o
# estado que a execução ANTERIOR deixou, e o dono nunca soube: o `update.sh`
# antigo grava só `APP_IMAGE`, e o worker fica seguindo um canal móvel.
PIN_FALTANDO_ANTES="$(pin_incompleto .env)"

# O snapshot que torna o rollback possível (#1955, critério 4): os OITO pins de
# versão do `.env` ANTES de gravar os novos. É a última janela em que a versão
# anterior ainda está escrita — depois de `gravar_imagens` + dos `export` logo
# abaixo, TODO `up -d` seguinte (inclusive o da volta e o do gatilho de saída)
# já aponta para a versão nova. É por isso que a instalação da issue terminou
# com os serviços em `Created`: a "volta" usava imagens que não existiam.
# Um corte depois daqui deixa os pins novos no `.env`, e aí o snapshot bom é o que já está
# no disco: ver `armar_volta_dos_pins`. O registro vem depois dele, nunca antes.
armar_volta_dos_pins
gravar_registo etapa=imagens || exit 1

# `VERSAO_ALVO` vem do passo 3.5, que baixou exatamente estas imagens.
export APP_IMAGE="${IMG_APP}:${VERSAO_ALVO}"
export WORKER_IMAGE="${IMG_WORKER}:${VERSAO_ALVO}"
export SCHEDULER_IMAGE="${IMG_SCHEDULER}:${VERSAO_ALVO}"
export VOICE_AGENT_IMAGE="${IMG_VOICE_AGENT}:${VERSAO_ALVO}"
# ── A IDENTIDADE DO BUILD QUE O `up -d` FAZ SOZINHO (#5196) ─────────────────
#
# Worker, scheduler e voice-agent têm `build:` ao lado do `image:` e o Compose
# os constrói sozinhos quando a imagem não desceu no passo 3.5 — gravando SOB A
# TAG OFICIAL desta versão (`${WORKER_IMAGE}` etc.). Até aqui esse caminho
# passava ZERO de identidade: a imagem saía com `APP_VERSION=dev` (o default
# dos Dockerfiles) e sem `org.opencontainers.image.revision`, e o
# `_runtime.sh` — que lê exatamente esse label — gravava `source_verified:
# false`. Com `*_PULL_POLICY=missing` no `.env`, a tag já existia no disco e o
# Docker nunca mais puxava a oficial: a confirmação de versão do parque ficava
# travada sem ninguém ter pedido build nenhum.
#
# `APP_VERSION` é a versão ALVO: o código no disco É ela (o `git checkout` da
# tag aconteceu lá em cima). `APP_REVISION` é o commit que o `checkout` deixou
# — a revisão de onde a imagem é construída de verdade —, mas SÓ com a árvore
# limpa: o `git checkout` mantém mudança local que não diverge da versão nova,
# e o `COPY . .` a levaria para dentro de uma imagem carimbada como oficial.
# Árvore suja, ou git que não responde, vai vazia: label vazio é aceito pelo
# Compose e o `_runtime.sh` já o trata como não-medido (igual a hoje). A regra
# mora em `revisao_da_arvore_limpa` (_common.sh). Nada de herdar `APP_REVISION`
# do ambiente: o valor é medido aqui, nunca aceito de fora.
export APP_VERSION="$VERSAO_ALVO"
export APP_REVISION="$(revisao_da_arvore_limpa "$PROJECT_DIR")"
# `gravar_imagens` também cria, só na lacuna, o par VAPID dos avisos com o app
# fechado (`completar_par_vapid`), e nunca troca um par que já existe. Mora lá
# dentro, e não numa linha daqui, porque é ela que o update.sh ANTIGO chama
# depois de reler o kit: assim o par chega já na primeira atualização, antes do
# `up -d` abaixo.
gravar_imagens .env "$VERSAO_ALVO"

# Os segredos da chamada de voz (spec 18), para quem instalou antes dela existir.
# LACUNA apenas — chave presente, mesmo vazia, é decisão de quem opera. Isto NÃO
# liga a feature: sem `voz` em COMPOSE_PROFILES o serviço nem é criado. O que
# isto compra é o dia em que o dono QUISER ligar não começar por inventar dois
# segredos num editor dentro da VPS, que é o passo manual que a doutrina de
# packaging proíbe.
VOZ_CRIADA="$(completar_segredos_da_voz .env)" || VOZ_CRIADA=""
[ -n "$VOZ_CRIADA" ] && c_ylw "  (preparei as credenciais da chamada de voz no .env — ela segue DESLIGADA)"

# Sem `dc pull` aqui (#5580): as imagens desceram no passo 3.5, com o CRM no ar.
# Este ponto rodava com app, worker e scheduler PARADOS, e o download inteiro
# era tempo de CRM fora do ar. O `up -d` logo abaixo sobe o que já está no
# disco (`missing`, gravado por `gravar_imagens`) e só busca no registro a peça
# que o passo 3.5 não trouxe. Worker, scheduler e voz têm `build:` ao lado do
# `image:`, e o Compose os constrói sozinho em QUALQUER falha de pull (medido —
# não só na de arquitetura). O `app` fica SEM `build:` de propósito (#1060): se
# a imagem dele não está no disco, o `up -d` FALHA e quem decide é o portão
# `build_local_permitido` mais abaixo — que o passo 3.5 já consultou, e com o
# registro fora ele recusou antes de parar qualquer coisa.

# A rede do proxy externo é declarada como EXTERNA no compose: se ela sumiu
# (um `docker network prune` ou um `down -v`), o `up -d` abaixo morre em "network X declared as
# external, but could not be found" — e este script roda sozinho pelo agent.sh,
# então ninguém está lendo a tela para decifrar isso. Mesma função do install.sh.
garantir_rede_do_proxy
# Antes de qualquer `up -d`: a configuração NOVA do Caddy (Caddyfile desta
# versão + caddy-sites/ do operador + imagem já puxada) passa pela conferência.
# Recusada, nem o `up -d` do parque nem a recriação lá embaixo tocam no proxy
# que está no ar (#2724; ver conferir_config_do_proxy em _common.sh).
PROXY_RECUSA=""
case "${REVERSE_PROXY:-caddy}" in
traefik|npm|cloudflared) ;;
*) conferir_config_do_proxy || true ;;
esac
# O `up -d` falha por imagem ausente no disco e, com ele, a atualização inteira:
# numa VPS de arquitetura diferente da das imagens publicadas o `pull` acima não
# traz nada. Worker, scheduler e voz têm `build:` ao lado do `image:` e o
# Compose os constrói sozinho em QUALQUER falha de pull (medido — tag
# inexistente, registro fora por DNS, "no matching manifest"); o `app` NÃO tem,
# de propósito (#1060) — é a falta da imagem dele que faz o `up -d` falhar e
# entrega a decisão a esta guarda, única que julga quando o registro não
# responde. Sem ela o script terminava como se tivesse dado certo e o dono
# ficava na versão velha sem saber; pelo botão "Atualizar" do site, pior: o
# agente roda sozinho no cron e não há ninguém lendo a tela para desconfiar.
#
# O gatilho é o CÓDIGO DE SAÍDA, nunca o texto do erro — arquitetura da VPS, tag
# ainda publicando, pacote privado no registro e registro fora do ar caem no
# mesmo caminho, sem depender de casar em inglês uma frase que o Docker muda. O
# custo é o pior caso: um `up -d` que falhe por outro motivo gasta o build antes
# de desistir. É o preço de não adivinhar.
# ⛔ O AVISO DESCE AQUI, e nao no gatilho de saida.
#
# MEDIDO na atualizacao real para a v1.17.21: o gatilho roda depois de mais
# quatro etapas — baixar imagem, recriar, conferir saude, conferir automacoes. E
# o roteamento do aviso tem prioridade 500, ACIMA da regra do app. Resultado: o
# CRM voltava ao ar e quem abrisse continuava vendo "estamos atualizando" por
# minutos, com o sistema ja funcionando. Aviso que mente e pior que aviso nenhum:
# a pessoa vai embora achando que o sistema esta fora.
#
# `ao_sair` segue chamando o mesmo `manutencao_desce` — ele e
# `docker rm -f ... || true`, idempotente de proposito, e la ele cobre o caminho
# de ERRO, onde este ponto aqui nunca chega a ser alcancado.
manutencao_desce
CONSTRUIU_AQUI=""
if ! subir_o_parque; then
  # ── O PORTÃO DO BUILD LOCAL (#1955, critério 2) ─────────────────────────
  # O gatilho continua sendo o CÓDIGO DE SAÍDA do `up -d` (nunca o texto do
  # erro — arquitetura, tag publicando, pacote privado e registro fora caem no
  # mesmo caminho), mas a CONSTRUÇÃO deixou de ser o que acontece SOZINHO
  # quando quem falhou é o REGISTRO: foi o que transformou um apagão de DNS em
  # OOM no `next-build` e a instalação em 502.
  #
  # Quem tem registro respondendo continua se recuperando sozinho — é a
  # recuperação de arquitetura do #1060/#1143 e ela não pode sumir. Quem quer
  # construir de propósito pede com ARCANEX_BUILD_LOCAL=1.
  if ! build_local_permitido "$VERSAO_ALVO"; then
    c_red "✖ A atualização não terminou: o registro de imagens não responde, e a construção local está DESLIGADA por padrão."
    c_ylw "  Sem resposta do registro (DNS/rede) a construção local gastaria a memória"
    c_ylw "  desta VPS e deixaria os serviços parados — é exatamente o defeito da #1955."
    c_ylw "  A versão anterior volta sozinha no fim desta saída; o diagnóstico fica em:"
    c_ylw "    .arcanex-update-diagnostico.log"
    c_ylw "  Para construir as imagens aqui DE PROPÓSITO (mais lento, exige memória):"
    c_ylw "    ARCANEX_BUILD_LOCAL=1 bash selfhost-kit/update.sh --to $TARGET_TAG --force"
    exit 1
  fi
  if construir_aqui_e_subir "$VERSAO_ALVO"; then
    CONSTRUIU_AQUI=1
  else
    c_red "✖ A atualização não terminou: nem as imagens prontas desta versão nem a construção aqui funcionaram."
    c_ylw "  A versão anterior volta sozinha no fim desta saída. O erro está logo acima;"
    c_ylw "  para reproduzir só a construção: docker compose $(dc_files) -f ${COMPOSE_BUILD} build"
    exit 1
  fi
fi
# shellcheck disable=SC2086
ligar_a_voz_que_corria $SERVICOS

# O Caddyfile entra no container por bind mount de UM ARQUIVO, e bind mount de
# arquivo fica preso ao inode. O `git pull` não edita o arquivo: escreve outro e
# renomeia, gerando inode novo — o container continua lendo o antigo, para
# sempre. Medido nesta VPS: host inode 3283869, container 3271833, com o
# conteúdo velho lá dentro.
#
# Sem este force-recreate, TODA mudança de proxy enviada numa atualização
# (inclusive correção de segurança na borda) some em silêncio: o update diz
# "concluída" e a configuração antiga segue valendo.
#
# Com proxy externo não há Caddy para recriar — e não basta o profile inativo
# do override: nomear o serviço explicitamente (`up -d ... caddy`) ATIVA o
# profile dele no Compose e sobe o contêiner assim mesmo, indo bater de frente
# com o Traefik nas portas 80/443. O resultado era um "⚠ não consegui recriar o
# proxy" em TODA atualização de quem usa proxy externo: alarme falso, num
# momento em que o dono precisa confiar no que está lendo.
case "${REVERSE_PROXY:-caddy}" in
traefik|npm|cloudflared)
  c_grn "✓ proxy externo (${REVERSE_PROXY}): o Caddy não é usado aqui — nada a recarregar"
  ;;
*)
  recriar_o_proxy || true
  ;;
esac

# ── 6. O app voltou no ar? ───────────────────────────────────────────────────
step "$(t "Conferindo se o app voltou no ar")"
ok=""
wait_app_healthy 20 3 >/dev/null && ok=1
if [ -n "$ok" ]; then
  # ── E OS OUTROS SERVIÇOS? (#1955, critério 6) ─────────────────────────
  # O app responder não é o parque inteiro de pé: worker, scheduler e o proxy
  # sobem no MESMO `up -d` e podem ter ficado em `Created`/`Exited` pela mesma
  # imagem que faltou. A promessa da issue é "saiem saudáveis OU o rollback
  # roda" — e rollback só roda se alguém CONSTATAR o serviço fora. Lista vazia
  # (o `ps` não respondeu) não derruba nada: só se devolve a versão anterior
  # havendo um serviço positivamente fora do ar.
  FORA_DO_AR="$(servicos_fora_do_ar || true)"
  if [ -n "$FORA_DO_AR" ]; then c_red "✖ O app respondeu, mas estes serviços NÃO subiram: $FORA_DO_AR"; c_ylw "  Voltando para a versão anterior automaticamente — o desfecho está no fim desta saída."; exit 1; fi
  # Daqui para baixo a atualização ACABOU: é o único ponto em que todas as
  # peças provaram estar de pé, e por isso é aqui que o rollback é desarmado.
  ACABOU=1; UPDATE_STATUS="concluído"
  desarmar_rollback_de_versao
  apagar_registo
  # O marcador que a guarda de arquitetura lê (#1778). Instalações antigas só
  # seriam reconhecidas pelo contêiner — que um `down` sem `-v` apaga. Gravar
  # aqui, com o app saudável, fecha esse caso a partir desta atualização.
  # Falhar em gravar não desfaz nada: a guarda segue caindo no sinal do
  # contêiner para arquiteturas que ainda não têm imagens publicadas.
  marcar_instalacao_feita "$TARGET_TAG" || true
  c_grn "$(t "✓ Atualização concluída — app no ar e saudável.")"
  # Dito AQUI, no fim, porque é o que sobra na tela do site: o agent.sh manda o
  # rabo da saída, e o build local encheu as linhas de cima com a própria
  # construção. Sem esta frase o dono lê "concluída" e não faz ideia de que a
  # VPS dele passou 20 minutos construindo imagens.
  if [ -n "$CONSTRUIU_AQUI" ]; then
    c_ylw "  (as três imagens desta versão foram construídas aqui nesta VPS: as"
    c_ylw "   prontas não servem para a arquitetura dela. Toda atualização aqui"
    c_ylw "   segue o mesmo caminho — é mais lento e não precisa de nada manual.)"
  fi
  # A versão que a tela mostra NÃO é escrita aqui: quem renova o retrato do
  # host é o `agent.sh`, e ele é o PAI desta execução quando a atualização vem
  # do painel. Numa atualização feita por SSH não há ninguém para gravar até o
  # cron do host (`*/5`) rodar — e nesses minutos o painel oferece a versão que
  # JÁ está no ar, que é a mesma família do #1101 lida ao contrário.
  # Só aparece na execução de fora: no caminho do painel o cadeado é herdado
  # ($TRAVA_PROPRIA vazio) e a frase seria mentira.
  if [ -n "$TRAVA_PROPRIA" ]; then
    c_ylw "  A versão na tela confirma no próximo heartbeat do host (a cada 5 min)."
    # Com `cd`: o script também roda da pasta ACIMA do projeto (o
    # `enter_project` do início entra em `arcanex-crm/` e fixa `PROJECT_DIR`),
    # e o shell de quem leu continua lá, onde o caminho relativo não existe.
    c_ylw "  Para confirmar agora:  cd \"$PROJECT_DIR\" && bash selfhost-kit/agent.sh"
  fi
  # Dito no fim, e não no início, porque é aqui que o dono lê. Se a execução
  # anterior deixou o pin pela metade, ele nunca soube — a tela dizia "concluída"
  # e o worker seguia um canal móvel. Agora ele sabe que existiu e que acabou.
  if [ -n "$PIN_FALTANDO_ANTES" ]; then
    c_ylw "  (de quebra: a versão de $PIN_FALTANDO_ANTES estava solta e foi fixada agora)"
  fi
  # Dito aqui pelo mesmo motivo do pin: é no fim que o dono lê.
  if [ -n "$AVISO_SITE_URL" ]; then
    # O texto depende da topologia (single-server não tem o que conferir):
    # ver aviso_do_site_url, em _common.sh.
    aviso_do_site_url "${NEXT_PUBLIC_APP_URL:-https://SEU_DOMINIO}"
    : > "$MARCA_AVISO_SITE_URL" 2>/dev/null || true
  fi
else
  c_ylw "⚠ Atualizei, mas o app não respondeu 'ok'. Veja os logs:"
  c_ylw "  docker compose $(dc_files) logs --tail=50 app"
  # Código de saída != 0: `ao_sair` volta à versão anterior, e o agent.sh fica a
  # saber que esta não ficou no ar.
  exit 1
fi

# ── 7. Automações (cron do drain de eventos; o da tela já subiu no bloco 0) ──
step "$(t "Conferindo as automações")"
ensure_encryption_key .env
setup_event_log_drain_cron

# ── 8. Devolver o espaço das imagens antigas (#4837) ────────────────────────
# Só chega aqui quem PROVOU que a versão nova está de pé: o caminho de volta sai
# antes, com `exit 1` no passo 6, e a imagem da versão anterior é justamente
# para onde ele vai. Podar antes da prova trocaria "atualização falhou" por
# "atualização falhou e não há como voltar". Falha da poda é aviso, nunca
# aborto: a atualização já está concluída, e espaço é o que menos importa agora.
step "$(t "Liberando espaço das imagens antigas")"
podar_imagens_nao_usadas || true

# ── Fim: o que o banco avisou é a ÚLTIMA coisa na tela ──────────────────────
# Na v1.27.3 de uma VPS real o aviso do passo 4 ficou soterrado por centenas de
# linhas do docker pull, e as últimas linhas da tela eram ✓ verdes. É aqui,
# depois de tudo, que o dono lê: a tabela que não é do produto e o módulo suspenso.
BANCO_COM_AVISOS=""
dizer_avisos_do_banco "$TARGET_TAG" || BANCO_COM_AVISOS=1

# A estrela, depois de tudo pelo mesmo motivo do bloco acima (ver
# pedido_de_estrela, em _common.sh). Só sem avisos do banco — o pedido diz "tudo
# no ar" — e só pelo terminal: pelo painel o cadeado é herdado ($TRAVA_PROPRIA
# vazio) e o rabo desta saída vai para a tela do app, onde vale a marca própria.
if [ -z "$BANCO_COM_AVISOS" ] && [ -n "$TRAVA_PROPRIA" ]; then
  pedido_de_estrela atualizacao
fi
