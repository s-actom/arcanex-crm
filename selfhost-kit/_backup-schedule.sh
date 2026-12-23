#!/usr/bin/env bash
# The daily backup on the HOST crontab, and what the app is told about it.
# Sourced after _common.sh by install.sh, agent.sh, healthcheck.sh and
# scheduled-backup.sh.
#
# The choice (daily | weekly | off) lives in a file of its own, not in .env:
# install.sh rewrites .env from a fixed list of keys. Its mtime is also "since
# when a backup has been expected". `.env*` is ignored by git and docker.
BACKUP_SCHEDULE_FILE=".env.backup-schedule"
BACKUP_FAILED_FILE=".env.backup-failed"

backup_schedule_mode() {
  local m=""
  m="$(cat "${PROJECT_DIR:-$PWD}/$BACKUP_SCHEDULE_FILE" 2>/dev/null || true)"
  case "$m" in weekly|off) printf '%s' "$m" ;; *) printf 'daily' ;; esac
}

# A backup line the operator wrote by hand (backup.sh used to suggest one).
backup_manual_line() {  # backup_manual_line <crontab text>
  printf '%s\n' "$1" | grep -v '^[[:space:]]*#' | D="${PROJECT_DIR:-$PWD}" awk '
    BEGIN { d = ENVIRON["D"] }
    /selfhost-kit\/backup\.sh/ && (index($0, d " ") || index($0, d "/") || index($0, d ";") || index($0, d "&")) { achou = 1 }
    END { exit !achou }'
}

# Idempotent: writes the crontab only when something changes. Returns 1 when the
# crontab refused the line.
backup_schedule_install() {
  local dir="${PROJECT_DIR:-$PWD}" mode marker current new line="" when="15 3 * * *"
  command -v crontab >/dev/null 2>&1 \
    || { c_ylw "$(t "⚠ 'crontab' não encontrado — a cópia diária dos dados NÃO ficou agendada. Instale o pacote 'cron' e rode: bash selfhost-kit/scheduled-backup.sh --install")"; return 0; }
  mode="$(backup_schedule_mode)"
  [ "$mode" != weekly ] || when="15 3 * * 0"
  [ -f "$dir/$BACKUP_SCHEDULE_FILE" ] || printf '%s\n' "$mode" > "$dir/$BACKUP_SCHEDULE_FILE" || return 1
  marker="$(cron_tag backup)"
  # "No crontab yet" is empty; any other failure to READ stops here, so that the
  # write below never replaces lines it could not see.
  if ! current="$(crontab -l 2>&1)"; then
    case "$current" in
      ''|*"no crontab"*) current="" ;;
      *) c_ylw "$(t "⚠ a cópia diária dos dados NÃO ficou agendada: o crontab recusou a linha. Depois de resolver, rode: bash selfhost-kit/scheduled-backup.sh --install")"; return 1 ;;
    esac
  fi
  new="$(printf '%s\n' "$current" | grep -vF -e "$marker" || true)"
  if [ "$mode" != off ] && ! backup_manual_line "$new"; then
    line="$when bash \"$dir/selfhost-kit/scheduled-backup.sh\" > \"$dir/.backup-cron.log\" 2>&1 $marker"
    new="${new:+$new$'\n'}$line"
  fi
  [ "$new" != "$current" ] || return 0
  printf '%s\n' "$new" | crontab - \
    || { c_ylw "$(t "⚠ a cópia diária dos dados NÃO ficou agendada: o crontab recusou a linha. Depois de resolver, rode: bash selfhost-kit/scheduled-backup.sh --install")"; return 1; }
}

# What agent.sh sends in its heartbeat. Numbers and fixed words only.
backup_state_json() {
  local dir="${PROJECT_DIR:-$PWD}" schedule current newest last=0 since=0 failed=false
  schedule="$(backup_schedule_mode)"
  current="$(crontab -l 2>/dev/null || true)"
  if [ "$schedule" != off ] && ! grep -qF -e "$(cron_tag backup)" <<<"$current"; then
    if backup_manual_line "$current"; then schedule=manual; else schedule=missing; fi
  fi
  newest="$(ls -1t -- "${BACKUP_DIR:-$dir/backups}"/db-*.sql.gz 2>/dev/null | head -n 1 || true)"
  [ -z "$newest" ] || last="$(date -r "$newest" +%s 2>/dev/null || echo 0)"
  [ ! -f "$dir/$BACKUP_SCHEDULE_FILE" ] || since="$(date -r "$dir/$BACKUP_SCHEDULE_FILE" +%s 2>/dev/null || echo 0)"
  # A failure older than the newest dump was already overtaken by a good copy.
  if [ -f "$dir/$BACKUP_FAILED_FILE" ] \
    && [ "$(date -r "$dir/$BACKUP_FAILED_FILE" +%s 2>/dev/null || echo 0)" -ge "$last" ]; then
    failed=true
  fi
  printf '{"schedule":"%s","failed":%s,"last_success_at":%s,"since":%s}' "$schedule" "$failed" "$last" "$since"
}
