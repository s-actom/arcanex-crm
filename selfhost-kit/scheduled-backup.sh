#!/usr/bin/env bash
# The scheduled backup: what the host crontab runs, and how to change it.
#
#   bash selfhost-kit/scheduled-backup.sh              run now, as the schedule does
#   bash selfhost-kit/scheduled-backup.sh --daily      every night (default)
#   bash selfhost-kit/scheduled-backup.sh --weekly     Sundays (lighter on a paid egress quota)
#   bash selfhost-kit/scheduled-backup.sh --off        no scheduled backup
#   bash selfhost-kit/scheduled-backup.sh --install    put the line back in the crontab
#
# The copy itself, its checks and retention (never the newest one) are backup.sh.
KIT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$KIT_DIR/.."
source "$KIT_DIR/_common.sh"
source "$KIT_DIR/_backup-schedule.sh"
enter_project
IDIOMA_CLI="${ARCANEX_IDIOMA_CLI:-$(_i18n_idioma_do_env .env || echo pt-BR)}"

case "${1:-}" in
  --install) backup_schedule_install ;;
  --daily|--weekly|--off)
    printf '%s\n' "${1#--}" > "$PROJECT_DIR/$BACKUP_SCHEDULE_FILE"
    backup_schedule_install
    c_grn "$(t "✓ cópia agendada: {1}" "${1#--}")"
    ;;
  "")
    # A log left by an earlier version was born readable by everyone.
    chmod 600 "$PROJECT_DIR/.backup-cron.log" 2>/dev/null || true
    falhou() {  # falhou <aviso> <código>
      date +%s > "$PROJECT_DIR/$BACKUP_FAILED_FILE"
      c_ylw "$1"
      logger -t arcanex-backup "$1" 2>/dev/null || true
      exit "$2"
    }
    # An update (and, for seconds, the agent's pass) holds .update.lock. A copy
    # beside it slows the database pass while the CRM is stopped: wait, then let go.
    if command -v flock >/dev/null 2>&1 \
      && ! ( flock -w "${ARCANEX_BACKUP_ESPERA_ATUALIZACAO:-3600}" 8 ) 8>>"$PROJECT_DIR/.update.lock"; then
      falhou "$(t "A cópia agendada não correu: há uma atualização em curso. Tenta de novo na próxima noite.")" 1
    fi
    # Waits for a backup already running (update.sh): leaving with "another one
    # is running" would record a success nobody saw.
    if BACKUP_ESPERA_LOCK=3600 bash "$KIT_DIR/backup.sh"; then
      rm -f "$PROJECT_DIR/$BACKUP_FAILED_FILE"
    else
      rc=$?
      falhou "$(t "A cópia agendada FALHOU. Rode para ver o motivo: bash {1}" "$KIT_DIR/backup.sh")" "$rc"
    fi
    ;;
  *) die "$(t "Uso: scheduled-backup.sh [--daily|--weekly|--off|--install]")" ;;
esac
