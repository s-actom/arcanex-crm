#!/usr/bin/env bash
# The kit schedules the daily backup on the host crontab, once, records when it
# fails, never prunes the last good copy, can be turned off, and reaches an
# installation that only updates (through agent.sh).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
FALHAS=0
ok() { # ok <descrição> <comando...>
  local d="$1"; shift
  if "$@"; then printf '  ✓ %s\n' "$d"; else printf '  ✗ %s\n' "$d"; FALHAS=$((FALHAS + 1)); fi
}
nao() { ! "$@"; }

P="$tmp/crm"; K="$P/selfhost-kit"
mkdir -p "$K" "$tmp/bin"
cp "$ROOT/selfhost-kit/_i18n.sh" "$K/"
cp "$ROOT/selfhost-kit/_backup-schedule.sh" "$ROOT/selfhost-kit/scheduled-backup.sh" "$K/" 2>/dev/null
# The real backup.sh has its own tests; here it succeeds or fails on demand.
cat > "$K/backup.sh" <<'STUB'
#!/usr/bin/env bash
[ ! -e "$FALHAR" ] || { echo "pg_dump: connection refused" >&2; exit 1; }
mkdir -p "${BACKUP_DIR:-backups}"; echo dump | gzip > "${BACKUP_DIR:-backups}/db-$(date +%s%N).sql.gz"
STUB
cat > "$K/_common.sh" <<'STUB'
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_i18n.sh"
enter_project() { PROJECT_DIR="$(pwd)"; }
die() { echo "ERRO: $*"; exit 1; }
c_ylw() { echo "$*"; }; c_grn() { echo "$*"; }; c_dim() { echo "$*"; }; step() { echo "== $*"; }
cron_tag() { printf '# arcanex:%s:%s' "${PROJECT_DIR:-$PWD}" "$1"; }
STUB
sed -n '/^data_do_ficheiro()/,/^}/p' "$ROOT/selfhost-kit/_common.sh" >> "$K/_common.sh"
cat > "$tmp/bin/crontab" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in
  -l) [ ! -e "$ILEGIVEL" ] || { echo "crontab: permission denied" >&2; exit 1; }
      [ ! -e "$RUIDO" ] || echo "crontab: warning: something about PAM" >&2
      cat "$CRONTAB" 2>/dev/null && exit 0
      if [ -e "$BUSYBOX" ]; then echo "crontab: can't open 'root': No such file or directory" >&2
      elif [ "${LC_ALL:-}" = C ]; then echo "no crontab for root" >&2
      else echo "no hay tabla para root" >&2; fi
      exit 1 ;;
  -) novo="$(cat)"; [ ! -e "$RECUSAR" ] || { echo "crontab: refused" >&2; exit 1; }
     printf '%s\n' "$novo" > "$CRONTAB"; echo x >> "$CRONTAB.escritas" ;;
esac
STUB
printf '#!/bin/sh\necho "$*" >> "$SYSLOG"\n' > "$tmp/bin/logger"
chmod +x "$tmp/bin/"*
export RUIDO="$tmp/ruido" BUSYBOX="$tmp/busybox" CRONTAB="$tmp/crontab" ILEGIVEL="$tmp/ilegivel" RECUSAR="$tmp/recusar" FALHAR="$tmp/falhar" SYSLOG="$tmp/syslog" PATH="$tmp/bin:$PATH"

sb() { (cd / && bash "$K/scheduled-backup.sh" "$@") > "$tmp/saida" 2>&1; }
linhas() { grep -c 'scheduled-backup.sh' "$CRONTAB" 2>/dev/null || true; }
minhas() { [ "$(linhas)" = "$1" ]; }
# the command part of our crontab line, run the way cron runs it (from another directory)
correr_linha() { (cd / && sh -c "$(grep 'scheduled-backup.sh' "$CRONTAB" | sed -E 's/^([^ ]+ ){5}//; s/\\%/%/g')") >/dev/null 2>&1; }

echo '15 4 * * * /opt/other/job.sh' > "$CRONTAB"
ok "instalar: sai 0" sb --install
ok "uma linha diária da cópia" minhas 1
ok "a linha é diária" grep -qE '^[0-9]+ [0-9]+ \* \* \* .*scheduled-backup\.sh' "$CRONTAB"
ok "o que já estava no crontab fica" grep -q '/opt/other/job.sh' "$CRONTAB"
antes="$(wc -l < "$CRONTAB.escritas")"
ok "instalar outra vez: sai 0" sb --install
ok "continua uma linha só" minhas 1
ok "nem reescreve o crontab" [ "$(wc -l < "$CRONTAB.escritas")" = "$antes" ]

ok "a tarefa agendada faz uma cópia" correr_linha
ok "há um dump" sh -c 'ls "$1"/backups/db-*.sql.gz >/dev/null' _ "$P"

boa="$(ls "$P"/backups/db-*.sql.gz)"
touch "$FALHAR"
ok "cópia que falha: a tarefa sai com erro" nao sb
ok "a falha fica registada" [ -f "$P/.env.backup-failed" ]
ok "e vai para o registo do sistema" grep -qi backup "$SYSLOG"
ok "a última cópia boa continua lá" [ -f "$boa" ]
rm -f "$FALHAR"
ok "a cópia seguinte que corre bem limpa a falha" sb
ok "registo de falha apagado" [ ! -e "$P/.env.backup-failed" ]

ok "desligar" sb --off
ok "sem linha depois de desligar" minhas 0
ok "instalar de novo respeita o desligado" sb --install
ok "continua sem linha" minhas 0
ok "semanal" sb --weekly
ok "uma linha semanal" grep -qE '^[0-9]+ [0-9]+ \* \* 0 .*scheduled-backup\.sh' "$CRONTAB"
ok "diária outra vez" sb --daily
ok "uma linha" minhas 1

# A line the operator wrote by hand, as backup.sh used to suggest, is not doubled.
printf '0 3 * * 0  cd %s && bash selfhost-kit/backup.sh\n' "$P" > "$CRONTAB"
ok "linha manual: instalar sai 0" sb --install
ok "não duplica a cópia" minhas 0
ok "a linha manual fica" grep -q 'selfhost-kit/backup.sh' "$CRONTAB"

rm -f "$CRONTAB"; touch "$RECUSAR"
ok "crontab recusa: instalar sai com erro" nao sb --install
ok "e diz que a cópia não ficou agendada" grep -qiE 'c(ó|o)pia|backup' "$tmp/saida"
rm -f "$RECUSAR"

# It runs every five minutes from the agent: a crontab it cannot read must not be
# replaced by one holding only our line.
echo '15 4 * * * /opt/other/job.sh' > "$CRONTAB"; touch "$ILEGIVEL"
ok "crontab ilegível: instalar sai com erro" nao sb --install
ok "e não lhe toca" [ "$(cat "$CRONTAB")" = '15 4 * * * /opt/other/job.sh' ]
rm -f "$ILEGIVEL" "$CRONTAB"
ok "sem crontab nenhum: instala" sb --install
ok "uma linha" minhas 1

escritas() { wc -l < "$CRONTAB.escritas" | tr -d ' '; }
rm -f "$CRONTAB"; touch "$BUSYBOX"
ok "crontab do BusyBox sem tabela: instala" sb --install
ok "uma linha" minhas 1
rm -f "$CRONTAB" "$BUSYBOX"; touch "$RUIDO"
ok "mensagem traduzida e aviso no stderr: instala" sb --install
ok "o aviso não entra no crontab" nao grep -qi 'warning' "$CRONTAB"
rm -f "$RUIDO"
ok "o registo nasce legível só pelo dono" sh -c 'rm -f "$1/.backup-cron.log"; (cd / && sh -c "$2") >/dev/null 2>&1; [ "$(ls -l "$1/.backup-cron.log" | cut -c1-10)" = -rw------- ]' _ "$P" "$(grep 'scheduled-backup.sh' "$CRONTAB" | sed -E 's/^([^ ]+ ){5}//')"

# Going back to a version without the script must not leave a failing line.
mv "$K/scheduled-backup.sh" "$K/guardado"
ok "sem o guião, a linha não faz nada e sai 0" correr_linha
mv "$K/guardado" "$K/scheduled-backup.sh"

# Two installations on one account, six agent passes each: nothing to rewrite.
P2="$tmp/outra"; mkdir -p "$P2"; cp -R "$K" "$P2/selfhost-kit"
rm -f "$CRONTAB"; sb --install; (cd / && bash "$P2/selfhost-kit/scheduled-backup.sh" --install) >/dev/null 2>&1
ok "duas instalações: duas linhas" minhas 2
antes="$(escritas)"
for _ in 1 2 3 4 5 6; do sb --install; (cd / && bash "$P2/selfhost-kit/scheduled-backup.sh" --install) >/dev/null 2>&1; done
ok "doze passagens, zero escritas" [ "$(escritas)" = "$antes" ]

# Hand-written lines: quoted paths count, a path that merely contains ours does not.
printf '0 3 * * 0  cd "%s" && bash selfhost-kit/backup.sh\n' "$P" > "$CRONTAB"; sb --install
ok "linha manual com aspas: não duplica" minhas 0
for outro in "/srv$P" "$P/teste" "$P-2"; do
  printf '0 3 * * 0  cd %s && bash selfhost-kit/backup.sh\n' "$outro" > "$CRONTAB"; sb --install
  ok "linha de outra instalação (${outro#"$tmp"}): agenda a nossa" minhas 1
done

# cron reads an unescaped % as the end of the command.
P3="$tmp/100%crm"; mkdir -p "$P3"; cp -R "$K" "$P3/selfhost-kit"; rm -f "$CRONTAB"
(cd / && bash "$P3/selfhost-kit/scheduled-backup.sh" --install) >/dev/null 2>&1
ok "o % do caminho vai escapado" nao grep -qE '(^|[^\\])%' "$CRONTAB"
ok "e a linha corre" correr_linha
ok "e a cópia fica no sítio certo" sh -c 'ls "$1"/backups/db-*.sql.gz >/dev/null' _ "$P3"
antes="$(escritas)"; (cd / && bash "$P3/selfhost-kit/scheduled-backup.sh" --install) >/dev/null 2>&1
ok "segunda passagem não reescreve" [ "$(escritas)" = "$antes" ]

# Without crontab there are no automatic copies, and nothing may say there are.
mkdir -p "$tmp/sem"; for c in bash sh cat date dirname grep mkdir rm sed head ls printf mktemp awk chmod tr gzip env; do command -v "$c" >/dev/null && ln -sf "$(command -v "$c")" "$tmp/sem/$c"; done
semcron() { (cd / && PATH="$tmp/sem" bash "$K/scheduled-backup.sh" "$@") > "$tmp/saida" 2>&1; }
ok "sem crontab: --daily sai com erro" nao semcron --daily
ok "e não diz que ficou agendada" nao grep -q '✓' "$tmp/saida"
ok "e diz o que fazer" grep -q -- '--install' "$tmp/saida"
ok "sem crontab, --off não é erro" semcron --off
semcron --daily

# What the app is told: the failure, and only dates this clock can believe.
estado() { (cd "$P" && bash -c 'source selfhost-kit/_common.sh; source selfhost-kit/_backup-schedule.sh; enter_project; backup_state_json'); }
rm -f "$CRONTAB" "$P"/backups/*; sb --daily
touch "$FALHAR"; sb; rm -f "$FALHAR"
ok "o estado diz que a cópia falhou" grep -q '"failed":true' <(estado)
rm -f "$P/.env.backup-failed"
echo x | gzip > "$P/backups/db-do-futuro.sql.gz"; touch -t 203001010000 "$P/backups/db-do-futuro.sql.gz"
ok "cópia datada no futuro não conta como sucesso" grep -q '"last_success_at":0,' <(estado)
rm -f "$P"/backups/*

# Retention: a clock that ran ahead must not cost the copy just made.
R="$tmp/ret"; mkdir -p "$R"
for n in 1 2; do echo x | gzip > "$R/db-2030-$n.sql.gz"; touch -t 203001010000 "$R/db-2030-$n.sql.gz"; done
echo x | gzip > "$R/db-hoje.sql.gz"
bash -c 'source "$1/selfhost-kit/_common.sh"; IDIOMA_CLI=pt-BR; podar_backups "$2" 2' _ "$ROOT" "$R" >/dev/null 2>&1
ok "a cópia acabada de fazer fica" [ -f "$R/db-hoje.sql.gz" ]
ok "as datadas no futuro não são apagadas" [ -f "$R/db-2030-1.sql.gz" ]

# An update in progress: the scheduled copy waits, then gives up and records it.
if command -v flock >/dev/null 2>&1; then
  rm -f "$P"/backups/* "$P/.env.backup-failed"
  ( flock 8; : > "$tmp/trancado"; sleep 3 ) 8>>"$P/.update.lock" & trava=$!
  while [ ! -e "$tmp/trancado" ]; do sleep 0.1; done
  ok "com atualização em curso e prazo curto: desiste com erro" nao env ARCANEX_BACKUP_ESPERA_ATUALIZACAO=1 bash "$K/../selfhost-kit/scheduled-backup.sh"
  ok "sem fazer a cópia" sh -c '! ls "$1"/backups/db-* >/dev/null 2>&1' _ "$P"
  ok "e regista a falha" [ -f "$P/.env.backup-failed" ]
  ok "com prazo: espera e copia" env ARCANEX_BACKUP_ESPERA_ATUALIZACAO=30 bash "$K/../selfhost-kit/scheduled-backup.sh"
  wait "$trava"
else
  echo "  · sem flock: a espera pela atualização não foi medida aqui"
fi

# The whole warning path on the host: the copy fails, the real agent.sh reports it.
# The app side of the same path is app/api/v1/system/agent/route.test.ts.
ok "o batimento do agente leva a falha" grep -q '"backup":{"schedule":"daily","failed":true,' \
  <(bash "$ROOT/tests/shell/_batimento-com-copia-falhada.sh" "$tmp/fixture" 2>&1)

# agent.sh is read from disk on every run: it is what gives the schedule to an
# installation that only ran update.sh.
ok "o agente agenda a cópia" grep -q 'backup_schedule_install' "$ROOT/selfhost-kit/agent.sh"
ok "o instalador agenda a cópia" grep -q 'backup_schedule_install' "$ROOT/selfhost-kit/install.sh"

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo ok
