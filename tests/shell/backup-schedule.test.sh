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
cat > "$tmp/bin/crontab" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in
  -l) [ ! -e "$ILEGIVEL" ] || { echo "crontab: permission denied" >&2; exit 1; }
      cat "$CRONTAB" 2>/dev/null || { echo "no crontab for root" >&2; exit 1; } ;;
  -) novo="$(cat)"; [ ! -e "$RECUSAR" ] || { echo "crontab: refused" >&2; exit 1; }
     printf '%s\n' "$novo" > "$CRONTAB"; echo x >> "$CRONTAB.escritas" ;;
esac
STUB
printf '#!/bin/sh\necho "$*" >> "$SYSLOG"\n' > "$tmp/bin/logger"
chmod +x "$tmp/bin/"*
export CRONTAB="$tmp/crontab" ILEGIVEL="$tmp/ilegivel" RECUSAR="$tmp/recusar" FALHAR="$tmp/falhar" SYSLOG="$tmp/syslog" PATH="$tmp/bin:$PATH"

sb() { (cd / && bash "$K/scheduled-backup.sh" "$@") > "$tmp/saida" 2>&1; }
linhas() { grep -c 'scheduled-backup.sh' "$CRONTAB" 2>/dev/null || true; }
minhas() { [ "$(linhas)" = "$1" ]; }
# the command part of our crontab line, run the way cron runs it (from another directory)
correr_linha() { (cd / && sh -c "$(grep 'scheduled-backup.sh' "$CRONTAB" | sed -E 's/^([^ ]+ ){5}//')") >/dev/null 2>&1; }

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

# agent.sh is read from disk on every run: it is what gives the schedule to an
# installation that only ran update.sh.
ok "o agente agenda a cópia" grep -q 'backup_schedule_install' "$ROOT/selfhost-kit/agent.sh"
ok "o instalador agenda a cópia" grep -q 'backup_schedule_install' "$ROOT/selfhost-kit/install.sh"

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo ok
