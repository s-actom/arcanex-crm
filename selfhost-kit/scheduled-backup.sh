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
    # Waits for a backup already running (update.sh): leaving with "another one
    # is running" would record a success nobody saw.
    if BACKUP_ESPERA_LOCK=3600 bash "$KIT_DIR/backup.sh"; then
      rm -f "$PROJECT_DIR/$BACKUP_FAILED_FILE"
    else
      rc=$?
      date +%s > "$PROJECT_DIR/$BACKUP_FAILED_FILE"
      aviso="$(t "A cópia agendada FALHOU. Rode para ver o motivo: bash {1}" "$KIT_DIR/backup.sh")"
      c_ylw "$aviso"
      logger -t arcanex-backup "$aviso" 2>/dev/null || true
      exit "$rc"
    fi
    ;;
  *) die "$(t "Uso: scheduled-backup.sh [--daily|--weekly|--off|--install]")" ;;
esac
