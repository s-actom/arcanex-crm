#!/usr/bin/env bash
# Backup: dump do banco (Supabase) + snapshot das sessões do WhatsApp.
# Supabase free NÃO tem backup automático — rode isto num cron diário.
#
#   crontab -e →  0 3 * * *  cd /caminho/arcanex-crm && bash selfhost-kit/backup.sh
#
# Custo no plano free (#2235): o pg_dump lê o banco inteiro, e cada rodada conta
# no egress do Supabase (cota de 5 GB/mês). Confira no dia seguinte em
# Settings → Usage → Egress, na linha "Shared Pooler". Se ela pesar, rode semanal
# (0 3 * * 0): o update.sh já faz um backup antes de cada atualização.
KIT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$KIT_DIR/_common.sh"
enter_project
source "$KIT_DIR/_senha-do-banco.sh"

BACKUP_DIR="${BACKUP_DIR:-$PROJECT_DIR/backups}"
# Retenção por QUANTIDADE, por tipo (#4837). Vem do .env — `load_env` já rodou
# dentro do `enter_project` — e 14 é o padrão histórico: quem já instalou e não
# escrever nada continua com o mesmo comportamento de antes.
BACKUP_KEEP="${BACKUP_KEEP:-14}"
# Backup é o banco inteiro, a sessão do WhatsApp (quem a lê fala pelo número da
# empresa) e os anexos dos clientes: só o dono lê. Todo arquivo de backup nasce
# no HOST, deste umask e com dono = quem chamou: os `tar` dos contêineres mandam
# o snapshot pela saída padrão em vez de gravar numa montagem — gravado lá
# dentro, ele nasceria do umask da imagem (022) e do root do contêiner, ilegível
# para quem roda o backup pelo grupo docker. O `chmod` fecha a pasta que um
# backup antigo deixou 755; onde o sistema de arquivos o recusa (CIFS/NFS), o
# backup segue — os arquivos já nascem 600 — em vez de derrubar o update.sh.
umask 077
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null \
  || c_ylw "⚠ não consegui fechar a pasta $BACKUP_DIR (chmod 700): os arquivos deste backup saem legíveis só pelo dono, mas a pasta ficou como estava."
# restore.sh takes this same lock, so a scheduled copy never reads a database
# that is being rebuilt.
# ── Um backup por pasta de destino (#4222) ───────────────────────────────────
# O cron diário e o backup de segurança do update.sh são DOIS caminhos para este
# script, e o timestamp do host tem precisão de segundo: dois processos no mesmo
# segundo abrem o MESMO `.db-<ts>.sql.gz.parcial`, um valida e publica, e o
# outro — que ainda tem o inode aberto para escrita — escreve por cima do dump
# já publicado. Medido no teste: o arquivo passa a reprovar no `gzip -t` com
# "trailing garbage ignored", e o segundo processo morre no `mv`.
#
# A trava mora no DIRETÓRIO DE DESTINO, e não em /tmp: o recurso disputado é a
# pasta de backups, e duas pastas diferentes (produção e um clone de teste ao
# lado) não têm por que se esperar. `flock` sobre o descritor de arquivo, e não
# `mkdir` como lock: o kernel solta a trava quando o processo morre, por
# QUALQUER caminho — `die`, disco cheio, `kill -9`. Lock preso por um backup que
# morreu pararia o cron em silêncio, que é pior que a corrida.
#
# O lock cobre o script inteiro: o `mv` que publica o dump é o último passo da
# validação, e é justamente a janela que a issue mediu.
lock="$BACKUP_DIR/.backup.lock"
# Quem ESPERA é só quem não pode aceitar "já tem outro rodando": o update.sh
# exige um backup deste momento como rede antes de tocar no banco. O cron não
# espera — para ele, dois backups ao mesmo tempo é desperdício, e falhar por
# isso encheria a caixa de e-mail sem que nenhum backup tivesse deixado de
# existir; sai 0 dizendo o que houve.
espera="${BACKUP_ESPERA_LOCK:-0}"
case "$espera" in ''|*[!0-9]*) espera=0 ;; esac
if command -v flock >/dev/null 2>&1; then
  if exec 9>>"$lock"; then
    if ! flock -n 9; then
      if [ "$espera" -gt 0 ]; then
        c_ylw "• há uma cópia ou uma restauração em curso nesta pasta: espero até ${espera}s."
        flock -w "$espera" 9 \
          || die "outro backup em curso nesta pasta ($BACKUP_DIR), ou uma restauração, há mais de ${espera}s — não sigo sem um backup deste momento."
      elif [ "$(head -n 1 "$lock" 2>/dev/null)" = "copia" ]; then
        c_ylw "⚠ outro backup em curso nesta pasta ($BACKUP_DIR) — saindo sem tocar em arquivo nenhum. O backup que está rodando publica o dump dele; dois ao mesmo tempo corromperiam o arquivo (#4222)."
        exit 0
      else
        die "há uma restauração em curso nesta instalação: NÃO fiz o backup. Rode de novo quando ela terminar."
      fi
    fi
    printf 'copia\n' > "$lock"
    # Leftovers of a run that was killed; safe only while holding the lock.
    rm -f "$BACKUP_DIR"/.db-*.parcial "$BACKUP_DIR"/.waha-*.parcial "$BACKUP_DIR"/.storage-*.parcial
  else
    c_ylw "⚠ não consegui criar a trava $lock: sigo sem exclusão mútua — não rode dois backups ao mesmo tempo nesta pasta."
  fi
else
  c_ylw "⚠ flock não existe neste sistema: sigo sem exclusão mútua — não rode dois backups ao mesmo tempo nesta pasta."
fi

# A restore that did not finish leaves a half-loaded database (the mark of
# `acesso_pendente`, _common.sh). Its copy would become "the newest" and push the
# last good one out of retention: no copy and no pruning. Only update.sh, the way
# out of that state, still takes its safety copy.
PENDENTE=""
if acesso_pendente && marca_deste_banco "$(arquivo_em_curso)"; then PENDENTE=1; fi
podar() {
  if [ -n "$PENDENTE" ]; then
    c_ylw "⚠ há uma restauração que não fechou: não apago nenhum backup antigo."
    return 0
  fi
  podar_backups "$BACKUP_DIR" "$BACKUP_KEEP"
}

# An emptied database answers too. Its copy would look good and push a real one out of retention,
# one each night. No answer is not "empty": the questions below decide, as always.
if [ "$(tabelas_nossas)" = 0 ]; then
  die "$(como_sair_do_banco_vazio)
$(t "  Não fiz cópia deste banco nem apaguei nenhuma das antigas. Se falta espaço para repor, liberte-o fora da pasta das cópias.")"
fi

# `--podar` aplica SÓ a retenção e sai: é o comando que a recusa por falta de
# espaço do update.sh ensina (`backup.sh --podar`), porque o caminho normal de
# quem está com o disco cheio passaria primeiro por um backup novo — ocupando
# mais espaço antes de liberar qualquer coisa.
if [ "${1:-}" = "--podar" ]; then
  step "Aplicando a retenção dos backups (mantém $BACKUP_KEEP por tipo)"
  podar
  exit 0
fi

<<<<<<< HEAD
if [ -n "$PENDENTE" ] && [ "${BACKUP_COM_ACESSO_PENDENTE:-0}" != 1 ]; then
  die "há uma restauração que não fechou neste banco: não fiz o backup (ele copiaria um banco pela metade). Conclua com: bash selfhost-kit/update.sh --force"
fi

# Is the door (USAGE on public) open in the source? Asked to the database, not
# read from dump text. Closed means a restore that did not finish: only the
# safety copy of update.sh is taken then, and it is marked so that restoring it
# opens nothing by itself.
porta="$(pg_container postgres:17-alpine psql "$(url_do_schema)" -tA -c \
  "/*porta-origem*/ select has_schema_privilege('authenticated','public','usage')" </dev/null)" \
  || die "não consegui falar com o banco (veja o motivo acima): NÃO fiz o backup."
FECHADA=""
if [ "$porta" = f ] || [ -n "$PENDENTE" ]; then
  [ "${BACKUP_COM_ACESSO_PENDENTE:-0}" = 1 ] \
    || die "o acesso ao banco está fechado (uma restauração que não acabou?): NÃO fiz o backup. Conclua com: bash selfhost-kit/update.sh --force"
  FECHADA=1
  c_ylw "⚠ o acesso ao banco está fechado: esta cópia fica assinalada assim, e restaurá-la não abre o acesso sozinha."
fi

# Timestamp vem do host (não do script) pra manter determinismo do kit.
# Depois da trava de propósito: dois processos não podem nascer com o mesmo nome.
ts="$(date +%Y%m%d-%H%M%S)"
=======
# The lock serializes writers, but the host clock can repeat a second. Keep
# all files from a previous attempt together, including surviving companions
# whose database dump has already been removed by retention.
base_ts="$(date +%Y%m%d-%H%M%S)"
ts="$base_ts"
sequencia=0
while [ -e "$BACKUP_DIR/db-$ts.sql.gz" ] || [ -e "$BACKUP_DIR/waha-$ts.tgz" ] ||
      [ -e "$BACKUP_DIR/storage-$ts.tgz" ] || [ -e "$BACKUP_DIR/.db-$ts.sql.gz.parcial" ] ||
      [ -e "$BACKUP_DIR/.waha-$ts.tgz.parcial" ] || [ -e "$BACKUP_DIR/.storage-$ts.tgz.parcial" ]; do
  sequencia=$((sequencia + 1))
  ts="$base_ts-$sequencia"
done
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079

step "Dump do banco → $BACKUP_DIR/db-$ts.sql.gz"
# Pela conexão de SCHEMA (url_do_schema), não pela do app: `pg_dump` só despeja
# o que a role enxerga, e com uma role menor — a que recomendamos no `.env` de
# quem usa Supabase próprio — o backup sai PARCIAL e sai verde. Falha silenciosa
# de backup é a pior das falhas: só aparece na hora de restaurar.
# O dump só recebe o nome definitivo depois de conferido — o mesmo padrão
# `.parcial` + `mv` do snapshot do WhatsApp logo abaixo. Duas guardas, dois casos:
#   1. uma etapa do pipe falha (`gzip` morre com disco cheio, `pg_dump` sai ≠0):
#      o `if !` pega o exit e apaga o arquivo cortado — sem ele, o `set -e`
#      abortava ali mesmo e o `db-*.sql.gz` cortado ficava na pasta, dentro da
#      retenção e ao alcance do restore;
#   2. o pipe sai com zero mas o arquivo não se lê: `gzip -t` percorre o arquivo
#      inteiro e confere o CRC. BACKUP QUE NINGUÉM CONSEGUE LER NÃO É BACKUP.
parcial_db="$BACKUP_DIR/.db-$ts.sql.gz.parcial"

# The file closes the door on its own and reopens it on its last lines, so ANY way
# of loading it (restore.sh or by hand) keeps anonymous visitors out, and a load
# that stops halfway stays closed:
#   1. the fence (_fecho-do-restauro.sql);
#   2. the dump, without privileges;
#   3. the source's permissions for `public`, from the catalog
#      (_permissoes-da-copia.sql), with the schema itself last.
# Steps are chained with && because `set -e` does not act inside `if !`.
despejar_banco() {
  local acl
  cat "$KIT_DIR/_fecho-do-restauro.sql" &&
  pg_container postgres:17-alpine pg_dump "$(url_do_schema)" --no-owner --no-privileges &&
  acl="$(pg_container -v "$KIT_DIR/_permissoes-da-copia.sql:/acl.sql:ro" postgres:17-alpine \
    psql "$(url_do_schema)" -qtA -v ON_ERROR_STOP=1 -f /acl.sql </dev/null)" &&
  grep -qx -- '-- arcanex-porta: abaixo' <<<"$acl" &&
  printf -- '-- arcanex-acl: 1\n' &&
  if [ -n "$FECHADA" ]; then
    printf '%s\n' "$acl" | sed '/^-- arcanex-porta: abaixo$/,$d' &&
    printf -- '-- arcanex-porta: abaixo\n-- arcanex-porta: fechada\n'
  else
    printf '%s\n' "$acl"
  fi &&
  printf -- '-- arcanex-acl: fim\n'
}

if ! despejar_banco | gzip > "$parcial_db"; then
  rm -f "$parcial_db"
  die "o dump do banco falhou no meio (disco cheio? pg_dump interrompido?) — removi o arquivo incompleto. Sem backup válido, não siga com atualização."
fi
if ! gzip -t "$parcial_db" 2>/dev/null; then
  rm -f "$parcial_db"
  die "o dump do banco saiu corrompido (gzip -t reprovou) — removi o arquivo para ninguém confiar nele. Sem backup válido, não siga com atualização."
fi
if [ "$(gunzip -c "$parcial_db" | tail -n 1)" != '-- arcanex-acl: fim' ]; then
  rm -f "$parcial_db"
  die "o dump do banco não chegou ao fim (faltam as permissões) — removi o arquivo incompleto. Sem backup válido, não siga com atualização."
fi
mv "$parcial_db" "$BACKUP_DIR/db-$ts.sql.gz"
c_grn "✓ banco: $(du -h "$BACKUP_DIR/db-$ts.sql.gz" | awk '{print $1}') (conferido)"

step "Snapshot das sessões do WhatsApp → $BACKUP_DIR/waha-$ts.tgz"
vol="$(volume_waha_data)"
# O arquivo só recebe o nome definitivo depois de PROVADO que tem sessão dentro.
# Volume errado (ou vazio) renderia um .tgz de ~87 bytes cujo `tar` sai com zero:
# o passo virava "✓ sessões WhatsApp salvas", o arquivo sem valor entrava na
# retenção dos 14 e o pareamento do WhatsApp — o que este snapshot existe para
# poupar — só se dava por perdido no dia do restore.
parcial="$BACKUP_DIR/.waha-$ts.tgz.parcial"
if ! docker run --rm -v "${vol}:/data:ro" alpine:3.20 tar czf - -C /data . 2>/dev/null > "$parcial"; then
  rm -f "$parcial"
  c_ylw "⚠ não consegui ler o volume das sessões ('$vol'): o backup do banco está feito, mas o pareamento do WhatsApp NÃO entrou nele."
elif tar_tem_sessao "$parcial"; then
  mv "$parcial" "$BACKUP_DIR/waha-$ts.tgz"
  c_grn "✓ sessões WhatsApp salvas ($(du -h "$BACKUP_DIR/waha-$ts.tgz" | awk '{print $1}'))"
else
  rc_sessoes=$?
  rm -f "$parcial"
  if [ "$rc_sessoes" -eq 2 ]; then
    c_ylw "⚠ o snapshot das sessões saiu corrompido ou incompleto — o backup do banco está feito, mas o pareamento do WhatsApp NÃO entrou nele."
  else
    c_ylw "⚠ o snapshot das sessões saiu VAZIO — a montagem /app/.sessions do contêiner waha resolveu para '$vol' e não tem sessão gravada. Este backup NÃO salva o pareamento do WhatsApp (o restore vai pedir o QR code de novo). Confira a montagem antes de considerar o backup completo."
  fi
fi

# Single-server: os ANEXOS (fotos, documentos) moram no disco desta VPS, no
# Storage do Supabase (STORAGE_BACKEND=file) — o dump acima leva só as linhas
# que apontam para eles. Sem este passo o backup dizia "concluído" e a
# restauração devolvia anexos quebrados. Por isso aqui falha é FALHA.
if [ "${SINGLE_SERVER:-0}" = "1" ]; then
  step "Arquivos anexados (Storage) → $BACKUP_DIR/storage-$ts.tgz"
  parcial_st="$BACKUP_DIR/.storage-$ts.tgz.parcial"
  origem_storage="$(dir_do_supabase)/volumes/storage"
  # -v cria a origem ausente e o tar arquiva uma pasta vazia com sucesso.
  # --mount recusa a origem ausente. O campo source entre aspas é CSV.
  if ! docker run --rm \
       --mount "type=bind,\"source=${origem_storage//\"/\"\"}\",target=/data,readonly" alpine:3.20 \
       tar czf - -C /data . > "$parcial_st"; then
    rm -f "$parcial_st"
    die "Não consegui salvar os arquivos anexados: este backup NÃO está completo."
  fi
  if ! listar_snapshot "$parcial_st" >/dev/null; then
    rm -f "$parcial_st"
    die "O snapshot dos arquivos anexados saiu corrompido ou incompleto: este backup NÃO está completo."
  fi
  mv "$parcial_st" "$BACKUP_DIR/storage-$ts.tgz"
  c_grn "✓ anexos: $(du -h "$BACKUP_DIR/storage-$ts.tgz" | awk '{print $1}')"
fi

# Retenção: os N mais recentes de cada tipo (#4837). A quantidade vem do .env
# (BACKUP_KEEP, padrão 14) porque 14 cópias de 1,6 GB são 22 GB num disco de
# 96 GB. A poda mora no `_common.sh`: apaga do mais antigo para o mais
# novo e NUNCA o mais recente — nem quando a instalação tem um arquivo só.
step "Limpando backups antigos (mantém $BACKUP_KEEP por tipo)"
podar
c_grn "✓ backup concluído em $BACKUP_DIR"
c_ylw "$(t "⚠ Esta cópia NÃO leva o arquivo .env. Guarde uma cópia dele num lugar seu, fora deste servidor. As chaves AI_CRED_AES_KEY e INTERNAL_SECRET só existem nele: sem elas, noutro servidor não abrem as chaves de IA nem as senhas guardadas no CRM, e os códigos de recuperação da verificação em duas etapas deixam de valer.")"
[ "${SINGLE_SERVER:-0}" = 1 ] \
  || c_ylw "$(t "⚠ Os anexos (fotos, documentos) NÃO foram na cópia: estão no Storage do seu projeto Supabase. Não apague esse projeto sem os copiar de lá.")"
