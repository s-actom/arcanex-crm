#!/usr/bin/env bash
# Restaura o banco a partir de um dump gerado pelo backup.sh.
# Só restaura num banco VAZIO: num banco que já tem as tabelas do sistema ele
# para antes, sem alterar nada (#2120) — ver a checagem abaixo.
#
# ⚠ O dump do backup.sh sai SEM --clean: não traz DROP/TRUNCATE nem IF NOT
# EXISTS, e ele traz os schemas internos (auth, storage, realtime, vault) e
# extensões como pg_net — então "already exists" e "extension is not
# available" aparecem também num banco VAZIO. Por isso a checagem abaixo é a
# que decide: se public já tem tabelas, paramos ANTES do psql com mensagem
# própria (#2120), em vez de dizer "✓ banco restaurado" sobre ~2.800 erros.
#
# As flags `-v ON_ERROR_STOP=1 --single-transaction` saíram daqui por medição
# do mantenedor em 03/10: elas fazem o restore falhar também em banco vazio
# (rc=3, 0 tabelas) em Supabase novo, Postgres 17 puro e database nova — o
# caminho que hoje funciona deixaria de funcionar. Sem elas, o psql avisa e
# segue, saindo 0 também quando NÃO restaurou (#2381: 2.887 `permission
# denied` e o script imprimia "✓ banco restaurado"). Por isso o veredito não é
# o rc do psql — e, desde a reescrita pedida pelo mantenedor em 16/10, também
# não é a leitura dos erros impressos: é a CONFERÊNCIA DO RESULTADO,
# logo abaixo, contra os blocos COPY do próprio dump. A conexão é a MESMA da
# atualização (url_do_restore → url_do_schema, #2381): o dono esperado.
#
#   bash selfhost-kit/restore.sh backups/db-20260702-030000.sql.gz
KIT_DIR="$(cd "$(dirname "$0")" && pwd)"
source "$KIT_DIR/_common.sh"
source "$KIT_DIR/manutencao.sh"
enter_project
source "$KIT_DIR/_senha-do-banco.sh"

DUMP="${1:-}"
[ -n "$DUMP" ] && [ -f "$DUMP" ] || die "Uso: restore.sh <arquivo-db-*.sql.gz>"

# O cadeado da atualização, até este script sair: nem o painel nem o update.sh
# mexem no mesmo banco enquanto isto roda.
tomar_trava_de_atualizacao \
  || die "Já há uma atualização ou outra restauração em andamento nesta instalação: nada foi alterado. Espere terminar e rode este comando de novo."

# And the backup's own lock: a scheduled copy must not read a half-rebuilt
# database, and a restore does not start over a running copy. flock is released
# by the kernel, so a dead process never blocks. Without flock (no util-linux)
# only the pending-access mark protects, which backup.sh also reads.
if command -v flock >/dev/null 2>&1; then
  pasta_dos_backups="${BACKUP_DIR:-$PROJECT_DIR/backups}"
  ( umask 077; mkdir -p "$pasta_dos_backups" ) && exec 7>>"$pasta_dos_backups/.backup.lock" \
    || die "Não consegui abrir a trava dos backups em $pasta_dos_backups: nada foi alterado."
  if ! flock -n 7; then
    c_ylw "• há um backup em curso nesta instalação: espero até ${RESTORE_ESPERA_BACKUP:-600}s."
    flock -w "${RESTORE_ESPERA_BACKUP:-600}" 7 \
      || die "Há um backup em curso nesta instalação: nada foi alterado. Espere terminar e rode este comando de novo."
  fi
  printf 'restauro\n' > "$pasta_dos_backups/.backup.lock"
fi

# The database is in and only files are missing: this run does that part, and turns on what
# the one that was cut had stopped.
if acesso_pendente && [ "$(ler_registo etapa)" = ficheiros ] && marca_deste_banco "$(arquivo_em_curso)" && quantas="$(tabelas_nossas || true)" && [ "$quantas" != 0 ]; then
  [ -n "$quantas" ] || die "$(t "O banco não respondeu. Não mexi nele.")"
  c_ylw "$(t "• O banco já está no lugar. Reponho só os arquivos da cópia que faltam.")"
  medir_o_que_para
  [ "${SINGLE_SERVER:-0}" = 1 ] || [ -n "$PARADOS" ] || NUVEM=1
  pausar_o_que_fala_com_o_banco
  repor_os_ficheiros || { avisar_sistema_desligado; exit 1; }
  servicos="$(ler_registo servicos)"
  travao_do_login
  acesso_concluido || die "$(t "Não consegui escrever em {1} (disco cheio ou sem permissão?)." "$PROJECT_DIR")"
  manutencao_desce
  religar_o_supabase
  # shellcheck disable=SC2086
  ligar_servicos $servicos
  conferir_o_env_da_copia
  [ -z "${NUVEM:-}" ] || c_ylw "$(t "⚠ Supabase na nuvem: se você desligou a Data API, ligue-a de novo no painel.")"
  [ -z "$SERVICOS_FORA" ] || die "$(t "⛔ Não voltaram: {1}. Para ligar à mão:  {2}" "$SERVICOS_FORA" "docker compose $(dc_files) up -d --no-deps $SERVICOS_FORA")"
  exit 0
fi

# Temporary files carry this installation's number, so a run also removes what a
# killed one left behind (the update lock above means no other run is using them).
MEUS_TMP="${TMPDIR:-/tmp}/restore-$(printf '%s' "$PROJECT_DIR" | cksum | cut -d' ' -f1)"
rm -rf "$MEUS_TMP".* 2>/dev/null || true

# Confira os arquivos ANTES de escrever no banco ou limpar um volume. Descobrir
# um .tgz cortado só no `tar xzf` já teria apagado as sessões/anexos anteriores;
# e, com o banco restaurado, a guarda de banco vazio impediria repetir o script.
# `gzip -t` percorre também o CRC: listar nomes no tar não basta para isso.
pasta_do_dump="$(cd "$(dirname "$DUMP")" && pwd)"
nome_do_dump="$(basename "$DUMP" .sql.gz)"
# Troque o prefixo no arquivo: o caminho da pasta pode conter "db-".
WAHA_TAR="$pasta_do_dump/${nome_do_dump/db-/waha-}.tgz"
STORAGE_TAR="$pasta_do_dump/storage-${nome_do_dump#db-}.tgz"

conferir_snapshot() {
  [ -f "$1" ] || return 0
  # O GNU tar pode aceitar um gzip de texto curto como se fosse um tar vazio.
  # Descompactar fora dele e listar o stdin faz o mesmo conteúdo ser recusado.
  # Drene o padding depois do fim do tar: sem isso o gunzip pode receber SIGPIPE
  # e o pipefail recusaria também um tar íntegro com blocos de preenchimento.
  if ! gzip -t "$1" 2>/dev/null || ! gunzip -c "$1" 2>/dev/null | (
    rc_tar=0
    tar tf - >/dev/null 2>&1 || rc_tar=$?
    cat >/dev/null || exit 1
    exit "$rc_tar"
  ); then
    die "O snapshot $1 está corrompido, incompleto ou não é um tar.gz válido: nada foi restaurado nem apagado. Recupere uma cópia íntegra do backup antes de tentar de novo."
  fi
}

if ! gzip -t "$DUMP" 2>/dev/null; then
  die "O dump $DUMP está corrompido ou incompleto: nada foi restaurado nem apagado. Recupere uma cópia íntegra do backup antes de tentar de novo."
fi
# A backup from this kit opens with the fence mark and ends with the end mark
# (backup.sh); an older one must end with pg_dump's own last line. A file cut
# short would load as far as it goes and pass the row count of what is there.
c_dim "  (lendo o arquivo para conferir se está inteiro)"
pontas="$(gunzip -c "$DUMP" | awk '
  NR==1 { p=$0 }
  NF { u=$0; ult[++n % 6]=$0 }
  /^-- arcanex-porta: abaixo$/ { porta=NR }
  /^-- PostgreSQL database dump complete$/ { completo=NR; depois=0 }
  completo && NF { depois++ }
  END { print p; print u; print porta+0; print (completo && depois<=4) ? 1 : 0 }')"
{ read -r primeira; read -r ultima; read -r linha_da_porta; read -r pg_completo; } <<<"$pontas"
FECHO="$KIT_DIR/_fecho-do-restauro-antigo.sql"
if [ "$primeira" = '-- arcanex-fecho: 1' ]; then
  FECHO="$KIT_DIR/_fecho-do-restauro.sql"
  [ "$ultima" = '-- arcanex-acl: fim' ] && [ "$linha_da_porta" -gt 0 ] \
    || die "O dump $DUMP não chegou ao fim (faltam as permissões): nada foi restaurado nem apagado. Recupere uma cópia íntegra do backup antes de tentar de novo."
else
  linha_da_porta=0
  [ "$pg_completo" = 1 ] \
    || die "O dump $DUMP não chegou ao fim (falta a linha final do pg_dump): nada foi restaurado nem apagado. Recupere uma cópia íntegra do backup antes de tentar de novo."
fi
# Who else could use `public` where the copy was taken. It runs with the rules, in the
# transaction of the owner: only these lines go in, and a role that is not here is skipped.
porta_do_arquivo=""
if [ "$linha_da_porta" -gt 0 ]; then
  porta_do_arquivo="$(gunzip -c "$DUMP" | awk -v de="$linha_da_porta" 'NR>de && NF && !/^--/')"
  if grep -qvE '^(GRANT [A-Z,]+ ON SCHEMA public TO ("[^"$]+"|[A-Za-z0-9_]+)( WITH GRANT OPTION)?;)?$' <<<"$porta_do_arquivo"; then
    die "$(t "O fim do arquivo {1} traz comandos que um backup não tem: nada foi restaurado nem apagado. Não use este arquivo." "$DUMP")"
  fi
  porta_do_arquivo="$(sed '/^$/d; s/^/begin /; s/$/ exception when undefined_object then null; end;/' <<<"$porta_do_arquivo" | tr '\n' ' ')"
  porta_do_arquivo="do \$porta\$ begin $porta_do_arquivo end \$porta\$;"
fi
# A marked copy taken while the door was closed: nothing in it opens the door.
COPIA_FECHADA=""
if [ "$linha_da_porta" -gt 0 ] && gunzip -c "$DUMP" | awk -v de="$linha_da_porta" 'NR>de && /^-- arcanex-porta: fechada$/ { a=1 } END { exit !a }'; then
  COPIA_FECHADA=1
fi
conferir_snapshot "$WAHA_TAR"
if [ "${SINGLE_SERVER:-0}" = "1" ]; then
  conferir_snapshot "$STORAGE_TAR"
fi

c_ylw "⚠ Restaure SÓ arquivos em que confia: um arquivo de backup corre SQL no seu banco, com a conta que é dona dele."
c_ylw "⚠ Isto vai restaurar o backup no banco em $NEXT_PUBLIC_SUPABASE_URL (só se ele estiver vazio)."
c_ylw "⚠ O dump do backup.sh sai SEM --clean: ele não restaura por cima de um banco que já tem o schema."
c_ylw "   Ele também traz auth, storage e extensões — os erros de \"already exists\" aparecem até em banco novo."

# #2120: checagem ANTES de pedir a confirmação. Se o banco já tem o schema,
# não adianta chamar o psql (o dump não tem --clean, então ele só gritaria),
# então paramos aqui com a mensagem certa. A contagem é medida em public — é
# onde o dump do backup.sh despeja as tabelas do produto. Os "already exists"
# de auth/storage e a extensão pg_net não entram nessa conta: são internas e
# existem até em banco recém-criado.
# A contagem NÃO pode comer o stdin: o `restore.sh` pede a confirmação logo
# abaixo, e quem chama alimenta tudo com printf 'RESTAURAR\n' | restore.sh.
# A contagem e o restore usam a MESMA conexão (url_do_restore → url_do_schema,
# #2381): a conta do dono, a mesma que a atualização usa — conferir com uma role
# e restaurar com outra mediria um banco que não é o do restore.
erro_da_conta="$MEUS_TMP.conta"
if tabela="$(pg_container -i -e PGCONNECT_TIMEOUT=10 postgres:17-alpine psql "$(url_do_restore)" \
      -tAc "select count(*) from pg_tables where schemaname='public'" \
      </dev/null 2>"$erro_da_conta")"; then
  rm -f "$erro_da_conta"
  # Falhar fechado também quando a conexão "deu certo" e a resposta não é um
  # número (vazio, aviso no stdout): sem saber a contagem, não restauramos.
  case "$tabela" in ''|*[!0-9]*)
    die "Não consegui conferir se o banco em $NEXT_PUBLIC_SUPABASE_URL está vazio (a contagem voltou [$tabela]): nada foi alterado." ;;
  esac
  if [ "$tabela" -gt 0 ]; then
    die "O banco em $NEXT_PUBLIC_SUPABASE_URL já tem as tabelas do sistema ($tabela em public): nada foi alterado. Este backup só volta num banco vazio — por exemplo, um projeto Supabase novo em que o instalador ainda não rodou. Veja \"Restoring a backup\" em selfhost-kit/README.md, ou peça ajuda."
  fi
else
  motivo_da_conta="$(grep -v '^[[:space:]]*$' "$erro_da_conta" 2>/dev/null | head -n 3 | tr '\n' ' ')"
  rm -f "$erro_da_conta"
  die "Não consegui conferir se o banco em $NEXT_PUBLIC_SUPABASE_URL está vazio: nada foi alterado. O banco respondeu: ${motivo_da_conta:-nada (o docker ou o psql não correu)}"
fi

# Supabase na nuvem: a API do banco não é um contêiner daqui, e o script não tem
# como pará-la. O aviso vem ANTES da confirmação, com tempo de ir ao painel.
NUVEM=""
pecas_da_api="$(supabase_local_containers)"
[ -n "$pecas_da_api" ] || pecas_da_api="$(pecas_do_acesso_pendente)"
if [ "${SINGLE_SERVER:-0}" != "1" ] && [ -z "$pecas_da_api" ]; then
  NUVEM=1
  c_ylw "⚠ ANTES de continuar: a API do seu banco não roda neste servidor, e eu não consigo desligá-la daqui."
  c_ylw "   1. Abra o painel do Supabase deste projeto, procure por \"Data API\" nas configurações e desligue-a."
  c_ylw "   2. Só então volte aqui e confirme. A restauração funciona com ela desligada."
  c_ylw "   3. Deixe desligada até eu avisar, no fim, que pode ligar de novo."
fi

# The file is loaded with psql in restricted mode (\restrict, psql 17.6+): no
# backslash command of the file runs, wherever it sits on a line.
chave="arcanex$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
printf '\\restrict %s\n\\unrestrict %s\n' "$chave" "$chave" \
  | pg_container -i postgres:17-alpine psql "$(url_do_restore)" -q -v ON_ERROR_STOP=1 -v sonda_restrita=1 >/dev/null \
  || die "O psql deste servidor não sabe carregar um arquivo em modo restrito (veja acima): nada foi alterado. Atualize a imagem com 'docker pull postgres:17-alpine' e rode de novo."

read -r -p "Digite 'RESTAURAR' para confirmar: " a
[ "$a" = "RESTAURAR" ] || die "Cancelado."

# ── NINGUÉM FALA COM O BANCO ATÉ AS REGRAS DE ACESSO CONFERIREM ─────────────
#
# App, worker, scheduler e a API do banco param antes da carga e só voltam depois
# do baseline e da conferência. O Postgres segue no ar: é nele que se escreve. O
# registro em disco (`acesso_pendente`, _common.sh) é o que mantém tudo parado se o
# script sair no meio, e o que diz ao update.sh o que religar. Ele é escrito por
# último, encostado na carga.
#
# Um gatilho só, para toda saída: limpa os temporários e decide os serviços. Antes
# da carga, e sem marca de outra execução, desfaz a pausa. Depois que ela começa
# (`marca_da_carga`), só a conferência fechada NESTA execução religa (ela esvazia a
# variável): o arquivo pode sumir, e aí ele é escrito de novo.
conf_dir=""; psql_log=""; pausou=""; CRM_NO_AR=""; marca_da_pausa=""; marca_da_carga=""

religar_tudo() {
  manutencao_desce
  religar_o_supabase
  # shellcheck disable=SC2086
  ligar_servicos $CRM_NO_AR
  [ -z "$SERVICOS_FORA" ] || c_red "$(t "⛔ Não voltaram: {1}. Para ligar à mão:  {2}" "$SERVICOS_FORA" "docker compose $(dc_files) up -d --no-deps $SERVICOS_FORA")"
  pausou=""
}

ao_sair() {
  local rc=$?
  set +e
  trap '' INT TERM HUP PIPE
  # Os blocos de auth guardados em conf_dir têm hash de senha e segredo de MFA.
  rm -rf ${conf_dir:+"$conf_dir"} ${psql_log:+"$psql_log"} "$MEUS_TMP".*
  if [ -n "$pausou" ]; then
    if [ -n "$marca_da_pausa" ] && [ -z "$marca_da_carga" ]; then apagar_registo; fi
    if [ -n "$marca_da_carga" ] && ! acesso_pendente; then
      ( umask 077; printf '%s\n' "$marca_da_carga" > "$(arquivo_em_curso)" )
    fi
    if [ -n "$marca_da_carga" ] || acesso_pendente; then
      avisar_sistema_desligado
      avisar_api_de_outro_banco
    else
      religar_tudo
    fi
  fi
  exit "$rc"
}
trap ao_sair EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

CRM_NO_AR="$(crm_no_ar | tr '\n' ' ')"
if em_curso; then
  CRM_NO_AR="$(printf '%s\n' $CRM_NO_AR $(ler_registo servicos) | grep -xE "${SERVICOS_DO_BANCO// /|}|waha" | sort -u | tr '\n' ' ' || true)"
fi
# The sessions of the copy take the place of the ones it has: off from here on, what arrives waits
# in WhatsApp. In the memory of WAHA it would be lost when they are changed.
if [ -f "$WAHA_TAR" ]; then case " $(servicos_no_ar || true) " in *" waha "*) CRM_NO_AR="$CRM_NO_AR waha" ;; esac; fi
medir_o_que_para
pausou=1
# Killed while they stop, the next run would find them off and take them for never on.
if ! em_curso; then
  marca_da_pausa=1
  marcar_acesso_pendente "$CRM_NO_AR" \
    || die "Não consegui escrever em $PROJECT_DIR (disco cheio ou sem permissão?): nada foi restaurado."
fi
[ ! -f "$WAHA_TAR" ] || parar_o_waha   # before the CRM, so that nothing reaches it alone
pausar_o_que_fala_com_o_banco
# Desligado de propósito não é queda: o agente do host não pode "voltar" por isso.
vigia_encerrar
no_ar="$(crm_no_ar; supabase_local_containers)"
[ -z "$no_ar" ] || die "Não consegui parar o que fala com o banco ($(printf '%s' "$no_ar" | tr '\n' ' ')): nada foi restaurado."

step "Restaurando $DUMP"
# Sem `-v ON_ERROR_STOP=1 --single-transaction` (medição do mantenedor em
# 03/10): com elas o restore falha também em banco VAZIO — Supabase novo,
# Postgres 17 puro e database nova deram rc=3 e 0 tabelas; sem elas, nos dois
# primeiros, o mesmo dump entrou com rc=0 e 110 tabelas. O dump traz auth, storage e
# extensões que já existem num Supabase novo, então o erro é normal ali. Quem
# segura o banco populado é a checagem de cima; aqui o psql avisa, segue e sai
# 0. Em falha fatal (conexão, disco) o banco pode ficar incompleto — sem a
# transação única não há rollback, por isso o aviso abaixo não promete mais
# que nada.
#
# #2381: psql SEM ON_ERROR_STOP sai rc=0 MESMO com erro, e foi isso que fez um
# dump que não restaurou NENHUMA linha terminar em "✓ banco restaurado" e
# exit 0 (2.887 linhas `permission denied`, single-server: a conexão era a do
# `postgres`, que não é dono de auth/storage/realtime). As flags continuam
# fora por medição; quem decide agora é o VEREDITO logo abaixo, sobre a saída
# INTEIRA do psql — capturada num log que segue aparecendo na tela (tee).
psql_log="$(mktemp "$MEUS_TMP.psql.XXXXXX")" \
  || die "Não consegui criar o arquivo temporário do log em ${TMPDIR:-/tmp} (disco cheio?): nada foi restaurado."
# Cut while it loaded a new project: the accounts there are the ones of the copy, halfway in.
contas_novas=""; ! marca_deste_banco "$(arquivo_em_curso)" || contas_novas="$(ler_registo contas)"
[ -n "$marca_da_pausa" ] || marcar_acesso_pendente "$CRM_NO_AR" \
  || die "Não consegui escrever em $PROJECT_DIR (disco cheio ou sem permissão?): nada foi restaurado."
# If this stops halfway, whoever finishes it opens the door as the copy had it, and still
# knows which files are missing.
anexos=""
[ "${SINGLE_SERVER:-0}" != 1 ] || [ ! -f "$STORAGE_TAR" ] || anexos="$STORAGE_TAR"
gravar_registo "contas=$contas_novas" "porta=$porta_do_arquivo" "copia=$([ "$linha_da_porta" -gt 0 ] || echo antiga)" \
  "waha=$([ ! -f "$WAHA_TAR" ] || printf '%s' "$WAHA_TAR")" "anexos=$anexos" \
  || die "Não consegui escrever em $PROJECT_DIR (disco cheio ou sem permissão?): nada foi restaurado."

# ── THE ACCOUNTS THAT ARE STILL HERE ────────────────────────────────────────
# Only `public` was emptied and the project went on: its login service has accounts, and COPY is
# all or nothing. One account that is still here would keep out the ones deleted since the copy,
# and with them every link from `public` to an account. So these three tables come in by
# themselves, in one transaction, and the load leaves them out:
#   - who is still here stays as they are now: password, second factor, ways to enter;
#   - who is missing comes back as in the copy. So does who has no way to enter, which is what a
#     load that was cut leaves behind;
#   - nothing else of `auth` comes in. The project has its own, and what was ended, used or removed
#     since the copy would open an account again: a session, the link of an e-mail, a login provider.
#     The code of that same e-mail is in the row of the account, which comes back without it.
# In a new project all of `auth` comes in with the load. When that load is cut, the next run finds
# accounts too: the record says whose they are (`contas=novas`), and it finishes what is missing.
# The rows go to psql in restricted mode, as in the load. psql also ends them at `\.` and a
# carriage return, which pg_dump never writes: what follows would run, so the file is refused.
# Prints `volta|`, `choca|` (the e-mail belongs to another account now: nothing is written) and
# `sem2fa|` (had a second factor in the copy and has none here), one account per line.
# shellcheck disable=SC2016
juntar_as_contas() {
  { gunzip -c "$DUMP" 2>/dev/null || true; } | awk -v chave="$chave" -v novas="$contas_novas" '
    function de(nome,  c) {
      c = cols[nome] ","; gsub(/[a-z_]*_token(_new|_current)?,/, "$$$$,", c); sub(/,$/, "", c)
      return "insert into auth." nome " (" cols[nome] ") select " c " from pg_temp.c_" nome
    }
    BEGIN { print "begin;" }
    !dentro && /^COPY .* FROM stdin;$/ {
      dentro = 1; meu = 0
      if ($0 ~ /^COPY auth\.(users|identities|mfa_factors) \([a-z0-9_", ]+\) FROM stdin;$/) {
        nome = substr($2, 6); c = $0; sub(/^[^(]*\(/, "", c); sub(/\).*$/, "", c); cols[nome] = c; meu = 1
        print "create temp table c_" nome " on commit drop as select " c " from auth." nome " limit 0;"
        print "\\restrict " chave "\nCOPY pg_temp.c_" nome " (" c ") FROM stdin;"
      }
      next
    }
    dentro && /^\\\.\r$/ { print "commands are restricted: a block of the copy does not end as pg_dump ends it" > "/dev/stderr"; exit 1 }
    dentro && meu { print }
    dentro && /^\\\.$/ { dentro = 0; if (meu) print "\\unrestrict " chave; if (meu && ++n == 3) exit }
    END {
      if (dentro || !("users" in cols)) exit 1
      print "create temp table voltam on commit drop as select c.id, coalesce(c.email, c.id::text) as quem from pg_temp.c_users c where not exists (select 1 from auth.users u where u.id = c.id);"
      print "create temp table por_completar on commit drop as select id from pg_temp." (novas ? "c_users" : "voltam")
      if ("identities" in cols) print "union select c.user_id from pg_temp.c_identities c where not exists (select 1 from auth.identities i where i.user_id = c.user_id)"
      print "; select exists (select 1 from pg_temp.por_completar) as falta \\gset"
      print "\\if :falta"   # with nothing to add it asks for no right to write
      print de("users") " on conflict do nothing;"
      if ("identities" in cols) print de("identities") " where user_id in (select id from pg_temp.por_completar intersect select id from auth.users) on conflict do nothing;"
      if ("mfa_factors" in cols) print de("mfa_factors") " where user_id in (select id from pg_temp.por_completar intersect select id from auth.users) on conflict do nothing;"
      print "\\endif"
      print "select case when u.id is null then $$choca|$$ else $$volta|$$ end || v.quem from pg_temp.voltam v left join auth.users u on u.id = v.id order by 1;"
      if ("mfa_factors" in cols) print "select distinct $$sem2fa|$$ || coalesce(u.email, u.id::text) from pg_temp.c_mfa_factors c join auth.users u on u.id = c.user_id where c.status = $$verified$$ and not exists (select 1 from auth.mfa_factors m where m.user_id = c.user_id) order by 1;"
      print "select exists (select 1 from pg_temp.voltam v where not exists (select 1 from auth.users u where u.id = v.id)) as choca \\gset"
      print "\\if :choca\nrollback;\n\\else\ncommit;\n\\endif"
    }' \
    | pg_container -i -e PGCLIENTENCODING=UTF8 postgres:17-alpine psql "$(url_do_restore)" -q -tA -v ON_ERROR_STOP=1
}
contas=""
dizer_quem_voltou() { [ -z "$(as_que volta)" ] || c_ylw "$(t "⚠ Contas apagadas depois da cópia que voltaram com ela: {1}." "$(as_que volta)")"; }
as_que() { printf '%s\n' "$contas" | sed -n "s/^$1|//p" | paste -sd ',' - | sed 's/,/, /g'; }
# What this database takes, outside `public`: psql reads the rows of a COPY refused at its first line as commands,
# and restricted mode then refuses the whole file. Realtime alone makes a table a day that no other project has.
# shellcheck disable=SC2016
DESTINO="$(pg_container postgres:17-alpine psql "$(url_do_restore)" -tAc "/*destino-da-carga*/
  with n as (select oid, nspname from pg_namespace where nspname <> 'public' and nspname !~ '^(pg_|information_schema\$)')
  select '*|' || has_database_privilege(current_database(), 'create')
  union all
  select nspname || '|' || has_schema_privilege(oid, 'create') from n
  union all
  select n.nspname || '.' || c.relname || '|' || case when has_schema_privilege(n.oid, 'usage') and has_table_privilege(c.oid, 'insert') and not row_security_active(c.oid)
      then (select coalesce(string_agg(a.attname, ','), '') from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) else '' end
    from pg_class c join n on n.oid = c.relnamespace where c.relkind in ('r', 'p')" </dev/null)" \
  || die "$(t "O banco não respondeu. Não mexi nele.")"
contas_vivas="$(pg_container postgres:17-alpine psql "$(url_do_restore)" \
  -tAc "/*contas-vivas*/ select exists (select 1 from auth.users)" </dev/null)" \
  || [ $? -eq 1 ] || die "$(t "Não consegui juntar as contas da cópia às que já existem neste projeto (veja acima): nada foi carregado.")"   # 1: no such table here
if [ "$contas_vivas" = t ]; then
  contas="$(juntar_as_contas 2>"$psql_log")" || {
    cat "$psql_log" >&2
    ! grep -q 'commands are restricted' "$psql_log" \
      || die "$(t "O arquivo {1} traz comandos que um backup não tem: nada foi restaurado nem apagado. Não use este arquivo." "$DUMP")"
    die "$(t "Não consegui juntar as contas da cópia às que já existem neste projeto (veja acima): nada foi carregado.")"
  }
  [ -z "$(as_que choca)" ] \
    || die "$(t "Neste projeto há contas novas com o mesmo e-mail de contas da cópia: {1}. Nada foi carregado. Apague essas contas novas no painel do Supabase (Authentication, Users) e rode de novo: as da cópia voltam com a senha que tinham." "$(as_que choca)")"
  dizer_quem_voltou   # now, too: a load that is cut does not get to the end, and the next run finds them here
  contas_vivas='.*'   # the tables of `auth` that the load leaves out
  [ -z "$contas_novas" ] || contas_vivas='users|identities|mfa_factors'
else
  contas_vivas=""
  gravar_registo contas=novas || die "Não consegui escrever em $PROJECT_DIR (disco cheio ou sem permissão?): nada foi restaurado."
fi
marca_da_carga="$(cat "$(arquivo_em_curso)")"

# ── THE DOOR CLOSES BEFORE THE FIRST ROW ────────────────────────────────────
# Services here are stopped, but a hosted Data API is not ours to stop, and the
# data lands long before RLS is switched on. So the fence runs on its own and is
# CHECKED: if anon or authenticated can still use `public`, nothing is loaded.
# Keys this database already had (an installation whose `public` was emptied) would make the
# load refuse the ones of the copy, which are what opens its data. They get another name.
marca_das_chaves=".antes-$(date -u +%Y%m%d%H%M%S)$$"
# shellcheck disable=SC2016
chaves_que_ficam='do $chaves$ begin
  if to_regclass($n$private.app_secrets$n$) is not null then
    update private.app_secrets set name = name || $n$'"$marca_das_chaves"'$n$;
  end if; end $chaves$;'
pg_container -v "$FECHO:/fecho.sql:ro" postgres:17-alpine psql "$(url_do_restore)" \
    -q -v ON_ERROR_STOP=1 -f /fecho.sql -c "$chaves_que_ficam" </dev/null \
  || die "Não consegui fechar o acesso ao banco antes da carga (veja acima): nenhum dado foi carregado."
porta="$(porta_aberta)" \
  || die "Não consegui conferir se o acesso ao banco fechou: nenhum dado foi carregado."
[ "$porta" = f ] \
  || die "O schema public continua aberto a visitantes depois do fecho (a conexão do .env não tem poder para retirar esse acesso): nenhum dado foi carregado."
# The dump's own \restrict lines are replaced by ours, and the schema grants at
# the end of a marked file are left out: they are applied only after the checks.
# A counter outside `public` never goes back: in a project that went on the numbers after the
# copy are taken, and every sign in would fail until the counter passed them.
corpo_do_dump() {
  gunzip -c "$DUMP" | DESTINO="$DESTINO" awk -v chave="$chave" -v ate="$linha_da_porta" -v vivas="$contas_vivas" -v saltadas="$MEUS_TMP.saltadas" '
    # A schema that is not here, or where this account creates tables, gets them from the file itself.
    function recusado(cab,   nome, esquema, i, k, cols) {
      sub(/^COPY /, "", cab); nome = cab; sub(/ .*/, "", nome); gsub(/"/, "", nome)
      esquema = nome; sub(/[.].*/, "", esquema)
      # Ours, not of the platform: without them (`private` has the keys that open the data) the copy must stop, not go on.
      if (esquema == "public" || esquema == "private") return ""
      if (!(esquema in tem)) return tem["*"] == "false" ? nome : ""
      if (!(nome in tem)) return tem[esquema] == "false" ? nome : ""
      sub(/^[^(]*[(]/, "", cab); sub(/[)] FROM stdin;$/, "", cab); gsub(/[" ]/, "", cab)
      k = split(cab, cols, ",")
      for (i = 1; i <= k; i++) if (!index("," tem[nome] ",", "," cols[i] ",")) return nome
      return ""
    }
    BEGIN {
      k = split(ENVIRON["DESTINO"], l, "\n")
      for (i = 1; i <= k; i++) { p1 = index(l[i], "|"); if (p1) tem[substr(l[i], 1, p1 - 1)] = substr(l[i], p1 + 1) }
      print "\\restrict " chave
    }
    ate && NR >= ate { next }
    !dentro && /^\\(un)?restrict / { next }
    !dentro && /^COPY .* FROM stdin;$/ {
      dentro = 1; linhas = 0; aqui_nao = recusado($0)
      fora = (aqui_nao != "" || (vivas != "" && $0 ~ ("^COPY auth[.](" vivas ") "))); cabeca = NR
    }
    dentro && NR > cabeca && !/^\\\.$/ { linhas++ }
    dentro && /^\\\.$/ {
      # The live rooms and the version of each service belong to the server; `auth` is checked, and named, below.
      if (aqui_nao != "" && linhas && aqui_nao !~ /^(_?realtime|auth)[.]|migrations$/) print aqui_nao > saltadas
      dentro = 0; if (fora) { fora = 0; next }
    }
    !dentro && !fora && /^SELECT pg_catalog\.setval\(.[^,()]+., [0-9]+, (true|false)\);$/ && !/setval\(.public\./ {
      split($0, p, /[(,)] */); nome = substr(p[2], 2, length(p[2]) - 2)
      print "SELECT pg_catalog.setval(" p[2] ", greatest(" p[3] ", last_value), is_called or " p[4] ") FROM " nome ";"; next
    }
    !fora { print }
    END { print "\\unrestrict " chave }'
}
c_dim "  (carregando os dados: num banco grande leva vários minutos, com o ecrã parado entre linhas)"
set +e
corpo_do_dump | pg_container -i postgres:17-alpine psql "$(url_do_restore)" 2>&1 | tee "$psql_log"
estados=("${PIPESTATUS[@]}")
set -e

if [ "${estados[0]}" -ne 0 ] || [ "${estados[1]}" -ne 0 ]; then
  rm -f "$psql_log"
  die "Falha na restauração (psql saiu com ${estados[1]}, leitura do arquivo com ${estados[0]}) — o dump NÃO restaurou. Confira o log acima e o estado do banco antes de repetir."
fi
if [ "${estados[2]}" -ne 0 ]; then
  c_ylw "⚠ não consegui escrever o log da carga em ${TMPDIR:-/tmp} (disco cheio?). A carga correu; quem decide é a conferência."
fi
dizer_saltadas() { [ ! -s "$MEUS_TMP.saltadas" ] || c_ylw "$(t "⚠ Este projeto não tem, ou não deixa escrever, estas tabelas internas do Supabase, e as linhas delas ficaram só na cópia: {1}." "$(paste -sd ' ' "$MEUS_TMP.saltadas")")"; }
dizer_saltadas
if grep -q 'backslash commands are restricted' "$psql_log" 2>/dev/null; then
  die "O arquivo $DUMP traz comandos do psql, que um backup não tem: recusei-os (nenhum correu). NADA foi considerado restaurado. Não use este arquivo."
fi

# ── O VEREDITO É A CONFERÊNCIA DO RESULTADO (#2381, reescrita de 16/10) ─────
#
# A lista de erros "tolerados" saiu daqui, e quem a derrubou foi a MEDIÇÃO: os
# erros inofensivos mudam com o papel e com a versão do Postgres. No mesmo
# restore que voltou com as 189 tabelas de public, o usuário em auth.users, a
# organização e a FK (medição do mantenedor de 07/10, em `supabase/postgres`
# 15.8 e 17.6, pela role supabase_admin), o psql imprime também
# `multiple primary keys for table ... are not allowed` e `duplicate key value
# violates unique constraint "schema_migrations_pkey"` — dois erros dos
# schemas internos que NÃO custam uma linha sequer de public, e que nenhuma
# lista de tolerados cobre. Com a lista decidindo, aquele restore que
# FUNCIONOU terminava em die (falso negativo).
#
# Quem decide agora é o RESULTADO: o que o dump DECLARA carregar (as contagens
# dos blocos COPY de public e de auth) contra o que o banco realmente
# tem ao fim do psql. O veredito só sai quando a conferência fecha, e o que não
# fechar aparece NOMEADO — (tabela, esperado, obtido) — no relatório abaixo.
#
# O caminho de erro do psql continua FALHANDO ALTO e antes de tudo isto: exit
# code ≠ 0 morre no `die` logo acima. O que mudou é só o caminho dos erros que
# o psql IMPRIME sem derrubar o exit code — eles continuam na tela (o `tee`),
# mas não decidem mais o veredito.
#
# Nada aqui depende de ferramenta que o kit não tenha: psql (o mesmo
# pg_container de sempre), awk/grep/sed e gunzip, os mesmos do backup.sh.
conf_dir="$(mktemp -d "$MEUS_TMP.conf.XXXXXX")" \
  || die "Não consegui criar o diretório temporário da conferência em ${TMPDIR:-/tmp} (disco cheio?): o dump pode ter entrado, mas NADA foi conferido."

# 1. O ESPERADO: as contagens que os blocos COPY do dump declaram, de public e
#    de auth. Os outros schemas do dump (storage, realtime, vault) são
#    internos do Supabase e já vêm prontos num banco novo — contar linha deles
#    mediria o Supabase, não o produto. De auth entra toda tabela que o dump
#    traz COM linhas (#6835): auth.identities e auth.mfa_factors são a conta de
#    quem entra, tanto quanto auth.users. Ficam fora `auth.schema_migrations`,
#    que é a versão do GoTrue de cada lado e nunca bate entre versões, e a
#    tabela de auth vazia no dump — ela pode nem existir no Supabase de destino
#    (versão diferente), e não há linha para perder. O nome da tabela vem
#    entre aspas quando o identificador exige, e fica assim dos dois lados.
#
#    O bloco COPY de cada tabela de auth é guardado à parte (o 3º campo é o
#    número do arquivo, não o nome: nome de tabela não vira caminho), para a
#    RECARGA do passo 3. Todo bloco COPY, de qualquer schema, é lido até o
#    seu `\.`: linha de dado nunca é tomada por cabeçalho. E o cabeçalho de
#    auth só é guardado quando é EXATAMENTE `COPY auth.<nome> (<colunas>) FROM
#    stdin;` com nomes simples; fora disso a tabela não é recarregada, e a
#    conferência decide.
# For a paired local archive, the two Storage metadata tables are checked
# separately. Their result cannot override the public/auth verification.
esperado_storage=""
if [ "${SINGLE_SERVER:-0}" = "1" ] && [ -f "$STORAGE_TAR" ]; then
  esperado_storage="$conf_dir/esperado-storage"
fi
if ! gunzip -c "$DUMP" 2>/dev/null | awk -v dir="$conf_dir" -v storage_arq="$esperado_storage" '
      BEGIN { q = "(\"([^\"]|\"\")*\"|[^ .\"(]+)" }
      !dentro && /^COPY / {
        # A quoted name may hold a line break: the header ends where it says so.
        while ($0 !~ /FROM stdin;$/ && (getline mais) > 0) $0 = $0 "\n" mais
        resto = substr($0, 6)
        nome = match(resto, "^" q "\\." q) ? substr(resto, 1, RLENGTH) : resto
        # The name stays as pg_dump quotes it; these two would break the lines below.
        gsub(/\n/, "\001", nome); gsub(/[|]/, "\002", nome)
        dentro = 1; alvo = ""; bloco = ""; n = 0
        # The keys that open the data: a copy that came back without them did not come back.
        if (nome ~ /^public\./ || nome == "private.app_secrets" || (nome ~ /^auth\./ && nome != "auth.schema_migrations")) alvo = nome
        else if (storage_arq != "") {
          # pg_dump may quote these names; only the two bare ones reach the query.
          sem_aspas = nome; gsub(/"/, "", sem_aspas)
          if (sem_aspas == "storage.objects" || sem_aspas == "storage.buckets") alvo = sem_aspas
        }
        id = "(\"[a-z_][a-z0-9_]*\"|[a-z_][a-z0-9_]*)"
        if (alvo ~ /^auth\./ && $0 ~ ("^COPY auth\\.[a-z_][a-z0-9_]* \\(" id "(, " id ")*\\) FROM stdin;$")) {
          bloco = dir "/copy." (++k); print > bloco
        }
        next
      }
      dentro && /^\\\.$/ {
        if (bloco != "") { print > bloco; close(bloco) }
        if (alvo ~ /^(public|private)\./) printf "%s|%d\n", alvo, n
        else if (alvo ~ /^storage\./) printf "%s|%d\n", alvo, n > storage_arq
        else if (alvo != "" && n > 0) printf "%s|%d%s\n", alvo, n, (bloco != "" ? "|" k : "")
        dentro = 0; next
      }
      dentro { n++; if (bloco != "") print > bloco }
      END { if (dentro) exit 1 }
    ' > "$conf_dir/esperado"; then
  rm -rf "$conf_dir" "$psql_log"
  die "Não consegui ler o dump ($DUMP) para conferir o resultado: arquivo cortado ou corrompido, ou sem espaço em ${TMPDIR:-/tmp} (df -h). NADA foi considerado restaurado."
fi

# Dump sem nenhum COPY de public/auth.users não tem como ser conferido — e um
# backup sem as tabelas do produto não é um backup (o backup.sh despeja pela
# conexão de schema justamente para isso não acontecer). Falha FECHADO: na
# dúvida, não se anuncia ✓.
if [ ! -s "$conf_dir/esperado" ]; then
  rm -rf "$conf_dir" "$psql_log"
  die "O dump ($DUMP) não declara nenhum COPY de public nem de auth.users: não há o que conferir, e um backup sem as tabelas do produto não é um backup. NADA foi considerado restaurado."
fi

# With accounts of its own the count of these says nothing: the transaction above answered. And
# one that is expected and empty would be loaded again below.
if [ -n "$contas_vivas" ]; then
  grep -vE "^auth\.($contas_vivas)\|" "$conf_dir/esperado" > "$conf_dir/sem-contas" || true
  mv "$conf_dir/sem-contas" "$conf_dir/esperado"
fi

# 2. O QUE O BANCO TEM: as tabelas de public e auth que existem ao fim do
#    psql. É esta lista que diz o que FALTOU — uma tabela do dump que não
#    aparece aqui não voltou.
if ! pg_container postgres:17-alpine psql "$(url_do_restore)" -tA \
      -c "/*conf-tabelas*/ select translate(quote_ident(n.nspname) || '.' || quote_ident(c.relname), E'\\n|', E'\\001\\002') from pg_class c join pg_namespace n on n.oid = c.relnamespace where (n.nspname in ('public','auth') or (n.nspname = 'private' and c.relname = 'app_secrets')) and c.relkind in ('r','p') order by 1" \
      </dev/null > "$conf_dir/existentes" 2>"$conf_dir/tabelas.err"; then
  cat "$conf_dir/tabelas.err" >&2 2>/dev/null || true
  rm -rf "$conf_dir" "$psql_log"
  die "Não consegui conferir o resultado: a consulta das tabelas do banco falhou. NADA foi considerado restaurado."
fi

# 3. As LINHAS de cada tabela que existe nos dois lados — uma única consulta
#    `union all`, montada aqui com o nome vindo do próprio banco (por isso
#    não há "relation does not exist" no meio, que abortaria a contagem
#    inteira). Identificadores vão entre aspas, para nome com maiúscula,
#    espaço ou hífen não virar outra tabela.
#
#    E a RECARGA de auth (#6835). O pg_dump grava as tabelas em ordem
#    alfabética: auth.identities e auth.mfa_factors vêm ANTES de auth.users.
#    Num Supabase novo as tabelas de auth já existem, com a FK para auth.users
#    — o CREATE TABLE do dump cai em "already exists" e a FK fica —, então o
#    COPY delas falha inteiro em `violates foreign key constraint` e a tabela
#    fica VAZIA (medido em 22/12: 2 identidades no dump, 0 no banco, e o
#    restore dizia ✓). A saída é repetir, depois do psql principal, o COPY de
#    toda tabela de auth que o dump traz com linhas e que ficou vazia, até não
#    haver mais progresso: cada passada carrega quem já tem o pai no banco
#    (mfa_challenges depois de mfa_factors, refresh_tokens depois de sessions),
#    sem lista fixa de tabelas nem de dependências.
#    Só tabela VAZIA é recarregada — COPY é tudo ou nada, então vazia é a que
#    falhou —, e por isso repetir não duplica linha.
#    `session_replication_role = replica` também resolveria a ordem, mas
#    desliga na carga INTEIRA os gatilhos e as FKs de todos os schemas
#    (inclusive os do Storage), e aceitaria linha órfã: esta recarga não muda
#    nada no que já entrou.
query_linhas="$(awk -F'|' -v aspa="$(printf '\047')" -v antigas="$marca_das_chaves" -v existentes_arq="$conf_dir/existentes" '
  FILENAME == existentes_arq { existe[$1] = 1; next }
  ($1 in existe) {
    rotulo = $1
    gsub(aspa, aspa aspa, rotulo)
    nome = $1
    gsub(/\001/, "\n", nome)
    gsub(/\002/, "|", nome)
    printf "%sselect %s%s%s as t, count(*) as n from %s", \
      (montado++ ? " union all " : ""), aspa, rotulo, aspa, nome
    # Only the keys of the copy: the ones already here got another name before the load.
    if ($1 == "private.app_secrets") printf " where right(name, %d) <> %s%s%s", length(antigas), aspa, antigas, aspa
  }
' "$conf_dir/existentes" "$conf_dir/esperado")"

vazias_antes=""
while :; do
  : > "$conf_dir/obtido"
  if [ -n "$query_linhas" ]; then
    if ! pg_container postgres:17-alpine psql "$(url_do_restore)" -tA -F'|' \
          -c "/*conf-linhas*/ $query_linhas" </dev/null > "$conf_dir/obtido" 2>"$conf_dir/linhas.err"; then
      cat "$conf_dir/linhas.err" >&2 2>/dev/null || true
      rm -rf "$conf_dir" "$psql_log"
      die "Não consegui conferir o resultado: a contagem de linhas por tabela falhou. NADA foi considerado restaurado."
    fi
  fi
  # "nome|arquivo" de cada tabela de auth do dump que está vazia no banco.
  vazias="$(awk -F'|' -v obtido_arq="$conf_dir/obtido" '
    FILENAME == obtido_arq { obtido[$1] = $2; next }
    $3 != "" && ($1 in obtido) && obtido[$1] == 0 { print $1 "|" $3 }
  ' "$conf_dir/obtido" "$conf_dir/esperado")"
  # Sem vazias, ou a passada anterior não carregou nenhuma: a conferência decide.
  [ -n "$vazias" ] && [ "$vazias" != "$vazias_antes" ] || break
  vazias_antes="$vazias"
  c_dim "  (recarregando o que a ordem do dump deixou vazio em auth: $(printf '%s\n' "$vazias" | cut -d'|' -f1 | tr '\n' ' '))"
  # Cada tabela é recarregada isolada, com parada no primeiro erro: o COPY (a
  # 1ª linha do bloco) vai por -c e pelo stdin só seguem as LINHAS DE DADOS.
  # Se o COPY for recusado (coluna que não existe no destino, permissão), o
  # psql sai ali, e nenhuma linha de dado é lida como comando. O rc ≠ 0 de uma
  # tabela não derruba a recarga das outras: quem decide é a conferência.
  printf '%s\n' "$vazias" | while IFS='|' read -r _ arq; do
    tail -n +2 "$conf_dir/copy.$arq" \
      | pg_container -i -e PGCLIENTENCODING=UTF8 postgres:17-alpine psql "$(url_do_restore)" \
          -v ON_ERROR_STOP=1 -c "$(head -n 1 "$conf_dir/copy.$arq")" 2>&1 \
      | tee -a "$psql_log" || true
  done
done

# 4. A CONFERÊNCIA: tabela a tabela, esperado (COPY do dump) × obtido (banco).
#    FALTA = o dump declara a tabela e ela não está no banco; DIFERENTE =
#    está, com outra contagem. Os dois saem nomeados, com esperado e obtido.
#    Reprova (F) toda tabela de public e, de auth, as que levam o login e a
#    verificação em duas etapas: users, identities e mfa_factors. As outras de
#    auth (sessões, tokens, histórico) viram AVISO (A): perdê-las faz quem
#    estava conectado entrar de novo, e um GoTrue mais novo na origem não pode
#    derrubar um restore que já escreveu o banco por causa delas.
relatorio_todo="$(awk -F'|' -v esperado_arq="$conf_dir/esperado" '
  FILENAME == esperado_arq {
    grau = ($1 !~ /^auth\./ || $1 ~ /^auth\.(users|identities|mfa_factors)$/) ? "F" : "A"
    if (!($1 in obtido))
      printf "%s    | FALTA %s (esperado %s linha(s), obtido: tabela ausente no banco)\n", grau, $1, $2
    else if (grau == "F" ? obtido[$1] != $2 : obtido[$1] + 0 < $2 + 0)
      printf "%s    | DIFERENTE %s (esperado %s linha(s), obtido %s)\n", grau, $1, $2, obtido[$1]
    next
  }
  { obtido[$1] = $2 }
' "$conf_dir/obtido" "$conf_dir/esperado")"
relatorio="$(printf '%s\n' "$relatorio_todo" | sed -n 's/^F//p')"
avisos="$(printf '%s\n' "$relatorio_todo" | sed -n 's/^A//p')"
if [ -n "$avisos" ]; then
  printf '%s\n' "$avisos"
  c_ylw "    ⚠ Estas tabelas de auth não voltaram inteiras. Elas não levam login nem a verificação em duas etapas: quem estava conectado só precisa entrar de novo."
fi

if [ -n "$relatorio" ]; then
  printf '%s\n' "$relatorio"
  # O motivo mais comum de a conferência não fechar é escrita recusada — e o
  # que se pode fazer com isso depende de ONDE o banco mora. Num Supabase
  # próprio (single-server) o dono dos schemas internos é a role
  # supabase_admin, e o kit tem essa credencial no `.env` do Supabase; num
  # Supabase GERENCIADO ela não existe para o operador, e pedir por ela é
  # pedir o que ele não tem.
  if grep -qiE 'permission denied|must be owner|is not the owner|no (pg_hba|password)|authentication failed' "$psql_log" 2>/dev/null; then
    if [ "${SINGLE_SERVER:-0}" = "1" ]; then
      c_ylw "    ⚠ O banco recusou escrita: no Supabase quem é dono de auth, storage e realtime é a role supabase_admin. Neste Supabase PRÓPRIO você tem essa credencial — declare SUPABASE_DB_ADMIN_URL no .env com a connection string do dono e rode de novo."
    else
      c_ylw "    ⚠ O banco recusou parte da escrita. Num Supabase GERENCIADO não existe — e não é preciso — uma conexão de supabase_admin: quem escreve é a role dona do projeto, a da senha de banco do painel, que é a mesma que já está em SUPABASE_DB_URL. Confira a senha do projeto e rode de novo; se o que faltou foi só o schema interno (auth/storage), o produto não depende dele para subir."
    fi
  fi
  qtd_fora="$(printf '%s\n' "$relatorio" | grep -c . || true)"
  rm -rf "$conf_dir"; rm -f "$psql_log"
  die "O dump NÃO restaurou: a conferência do resultado acusou $qtd_fora tabela(s) fora do que os COPY do dump declaram (acima). NADA foi considerado restaurado: o banco está incompleto, e repetir não conserta sozinho. Não ligue o sistema neste banco."
fi

# Check the metadata before the baseline can seed buckets. Query these two
# allowlisted tables separately so a missing table or failed count only warns.
storage_incompleto=""
if [ -s "$esperado_storage" ]; then
  while IFS='|' read -r tabela_storage linhas_storage; do
    if ! obtido_storage="$(pg_container postgres:17-alpine psql "$(url_do_restore)" -tAc \
        "/*conf-storage*/ select count(*) from $tabela_storage" </dev/null 2>/dev/null)" \
        || [[ ! "$obtido_storage" =~ ^[0-9]+$ ]]; then
      c_ylw "    ⚠ $tabela_storage (esperado $linhas_storage linha(s), obtido: contagem indisponível)."
    elif [ "$obtido_storage" != "$linhas_storage" ]; then
      c_ylw "    ⚠ $tabela_storage (esperado $linhas_storage linha(s), obtido $obtido_storage)."
    else
      continue
    fi
    storage_incompleto=1
  done < "$esperado_storage"
fi

# The public/auth verification passed. Keep the psql error summary consistent
# with any separate Storage metadata warning.
erros_impressos="$(grep -cE '^(ERROR|FATAL|PANIC):' "$psql_log" 2>/dev/null || true)"
tabelas_conferidas="$(grep -c . "$conf_dir/esperado" || true)"
linhas_conferidas="$(awk -F'|' '{ t += $2 } END { printf "%d", t + 0 }' "$conf_dir/esperado")"
rm -rf "$conf_dir"; rm -f "$psql_log"
if [ "${erros_impressos:-0}" -gt 0 ]; then
  if [ -n "$storage_incompleto" ]; then
    c_dim "  (o psql imprimiu $erros_impressos erro(s) acima — confira o aviso sobre os metadados dos anexos)"
  else
    c_dim "  (o psql imprimiu $erros_impressos erro(s) acima — nenhum deles custou uma linha: quem decide o veredito é a conferência do resultado)"
  fi
fi

# ── AS REGRAS DE ACESSO VOLTAM PELO BASELINE ────────────────────────────────
#
# Quem declara as regras de acesso do banco é o baseline.sql: ele é reaplicado
# depois dos dados, pela mesma rotina e pela mesma conta da atualização: numa só
# transação, conferida lá dentro (`aplicar_banco`, _common.sh). A porta fecha antes da
# primeira linha e é o `commit` dela que a abre, já com as regras no lugar.
#
# Falha aqui NÃO para o script na hora: o banco já tem os dados e este script
# não roda de novo por cima dele, então parar deixaria as sessões e os anexos
# sem caminho de volta. O erro fica guardado e o script sai com ele no fim.
# What the product does not declare and a visitor or a session can use: printed at
# the end, so whoever restored the file sees what came with it.
listar_o_que_o_produto_nao_declara() {
  local nomes politicas modelos por_comando achados
  nomes="$(nomes_do_produto "$PROJECT_DIR/supabase/baseline.sql")" || return 0
  politicas="$(grep -oiE 'create policy +("[^"]+"|[a-z0-9_]+)' "$PROJECT_DIR/supabase/baseline.sql" \
    | sed -E 's/^create policy +//I; s/"//g; s/ +$//' | LC_ALL=C sort -u | tr '\n' '|')" || politicas=""
  # Policies the baseline creates in a loop, named after the table (tenant_isolation_%s_all).
  modelos="$(grep -oE "create policy +[a-z0-9_]*%[sI][a-z0-9_]*" "$PROJECT_DIR/supabase/baseline.sql" | sed -E 's/^create policy +//; s/%[sI]/%/' \
    | grep -vx '%' | LC_ALL=C sort -u | tr '\n' '|')" || modelos=""
  # Named after the command: the minimum role of a write, and those `fn_repor_politica` gets. The product
  # makes them all restrictive: a permissive one with such a name came with the copy, and opens the table.
  por_comando="$({
      grep -oE "'[a-z0-9_]+_' *[|][|] *v_cmd" "$PROJECT_DIR/supabase/baseline.sql" | sed -E "s/^'([^']*)'.*/\\1insert|\\1update|\\1delete/" || true
      grep -oE "fn_repor_politica\([^,()]+, *'[a-z0-9_]+'( *[|][|])?" "$PROJECT_DIR/supabase/baseline.sql" | sed -E "s/^.*'([^']*)'\$/\\1/; s/^.*'([^']*)' *[|][|]\$/\\1%/" || true
    } | LC_ALL=C sort -u | tr '\n' '|')" || por_comando=""
  achados="$(pg_container postgres:17-alpine psql "$(url_do_restore)" -tA -c "/*nao-declarado*/
    select 'política ' || p.polname || ' em ' || p.polrelid::regclass from pg_policy p join pg_class c on c.oid = p.polrelid
     where c.relnamespace in ('public'::regnamespace, to_regnamespace('storage'))
       and not (p.polname = any(string_to_array('$politicas', '|')))
       and not exists (select 1 from unnest(string_to_array('$modelos', '|')) m where p.polname = replace(m, '%', c.relname))
       and not exists (select 1 from unnest(string_to_array('$por_comando', '|')) m,
                              (values ('r'::\"char\", 'select'), ('a', 'insert'), ('w', 'update'), ('d', 'delete')) x(cmd, verbo)
                        where not p.polpermissive and p.polcmd = x.cmd and p.polname = replace(m, '%', x.verbo) and p.polname like '%\\_' || x.verbo)
    union all
    select 'permissão de anónimo ou sessão em ' || c.oid::regclass from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f')
       and not (c.relname = any(string_to_array('$nomes', ' ')))
       and (has_table_privilege('anon', c.oid, 'select, insert, update, delete')
            or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete'))
    union all
    select 'permissão de anónimo ou sessão em ' || p.oid::regprocedure from pg_proc p
     where p.pronamespace = 'public'::regnamespace and not (p.proname = any(string_to_array('$nomes', ' ')))
       and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
     order by 1" </dev/null 2>/dev/null)" || { c_ylw "⚠ não consegui listar o que o produto não declara."; return 0; }
  [ -n "$achados" ] || return 0
  c_ylw "⚠ O produto não declara o que segue (criado à mão, ou vindo de um arquivo que não é de confiança). Confira:"
  printf '%s\n' "$achados" | sed 's/^/    /'
}

step "Reaplicando as regras de acesso do banco (leva alguns minutos)"
motivo=""
if ! gravar_registo etapa=banco; then
  motivo="$(t "Não consegui escrever em {1} (disco cheio ou sem permissão?)." "$PROJECT_DIR")"
elif [ -n "$COPIA_FECHADA" ]; then
  motivo="$(t "esta cópia foi tirada com o acesso fechado, por isso não abro nada sozinho")"
else
  marca_da_carga="$(cat "$(arquivo_em_curso)")"
  [ "$linha_da_porta" -gt 0 ] || porta_do_arquivo="$SQL_DA_PORTA $(sql_para_fechar_a_copia "$PROJECT_DIR/supabase/baseline.sql")"
  # O baseline desta versão pode pedir uma extensão que a do dump ainda não usava.
  criar_extensoes || true
  if ! aplicar_banco "$PROJECT_DIR/supabase/baseline.sql" "$PROJECT_DIR/.arcanex-banco.log" "$porta_do_arquivo"; then
    dizer_porque_nao_entrou "$(versao_no_disco)"
    motivo="$(t "o banco não aceitou as regras de acesso (veja acima)")"
  fi
fi

if [ -n "$motivo" ]; then
  c_red "✗ Os dados voltaram ($tabelas_conferidas tabela(s), $linhas_conferidas linha(s) conferidas), mas a etapa das regras de acesso do banco não fechou: $motivo."
else
  dizer_avisos_do_banco "$(versao_no_disco)" || true
  gravar_registo etapa=ficheiros || true
  marca_da_carga="$(cat "$(arquivo_em_curso)")"
fi

# repor_os_ficheiros claims success on its own: when the Storage metadata did not
# match, that line says so instead.
if [ -n "$storage_incompleto" ]; then
  c_grn() {
    if [ "$*" = "✓ anexos restaurados" ]; then
      c_ylw "$(t "⚠ Os arquivos dos anexos foram extraídos, mas os metadados do Storage não conferem. Veja as contagens acima e confira se consegue acessar os anexos.")"
    else
      paint 32 "$*"
    fi
  }
fi
faltam=""
repor_os_ficheiros || faltam=1
if [ "${SINGLE_SERVER:-0}" = 1 ] && [ ! -f "$STORAGE_TAR" ]; then
  c_ylw "⚠ Não achei $(basename "$STORAGE_TAR") ao lado do dump: o banco voltou, os ANEXOS não."
fi

[ -z "$motivo" ] || die "Restauração INCOMPLETA: $motivo."
[ -z "$faltam" ] || exit 1

# Only now, with everything in place, does the record end and the rest come back.
travao_do_login
acesso_concluido || c_ylw "$(t "Não consegui escrever em {1} (disco cheio ou sem permissão?)." "$PROJECT_DIR")"
marca_da_carga=""
religar_tudo
conferir_o_env_da_copia
c_grn "✓ banco restaurado — $tabelas_conferidas tabela(s) de public/auth conferidas contra os COPY do dump ($linhas_conferidas linha(s)); regras de acesso reaplicadas"
dizer_saltadas
listar_o_que_o_produto_nao_declara
dizer_quem_voltou
c_ylw "$(t "⚠ Voltou o que estava na cópia: quem foi removido de propósito depois dela tem de ser removido outra vez.")"
[ -z "$(as_que sem2fa)" ] || c_ylw "$(t "⚠ Contas que na cópia tinham verificação em duas etapas e agora não têm: {1}. Peça-lhes que a liguem de novo." "$(as_que sem2fa)")"

if [ -n "$NUVEM" ]; then
  c_ylw "⚠ Supabase na nuvem: se você desligou a Data API, ligue de novo no painel (com o schema public exposto)."
fi
if [ -n "$SERVICOS_FORA" ]; then :   # said above, in red
elif [ -n "$CRM_NO_AR" ]; then
  c_ylw "O sistema foi religado. Para conferir: bash selfhost-kit/healthcheck.sh"
else
  c_ylw "O sistema já estava desligado antes da restauração. Para ligar: docker compose $(dc_files) up -d"
fi
