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

# A backup line the operator wrote by hand (backup.sh used to suggest one). Our
# directory must be a whole path there: /srv/root/crm does not contain /root/crm.
backup_manual_line() {  # backup_manual_line <crontab text>
  printf '%s\n' "$1" | grep -v '^[[:space:]]*#' | D="${PROJECT_DIR:-$PWD}" awk '
    BEGIN { d = ENVIRON["D"]; antes = " \t\"\047=;&|("; depois = " \t\"\047;&|)" }
    /selfhost-kit\/backup\.sh/ {
      gsub(/\\%/, "%")
      resto = $0; p = ""
      while ((i = index(resto, d)) > 0) {
        if (i > 1) p = substr(resto, i - 1, 1)
        cauda = substr(resto, i + length(d))
        if (substr(cauda, 1, 1) == "/") cauda = substr(cauda, 2)
        if ((p == "" || index(antes, p)) &&
            (cauda == "" || index(depois, substr(cauda, 1, 1)) || index(cauda, "selfhost-kit/backup.sh") == 1)) achou = 1
        p = substr(resto, i, 1); resto = substr(resto, i + 1)
      }
    }
    END { exit !achou }'
}

# The crontab, asked in English so that "no crontab yet" reads the same on every
# server; warnings on stderr never become part of the text. Fails when there is a
# crontab that cannot be read.
ler_crontab() {
  local texto erros rc=0
  erros="$(mktemp)" || return 1
  texto="$(LC_ALL=C crontab -l 2>"$erros")" || rc=$?
  # BusyBox says "No such file or directory" where cron says "no crontab for".
  if [ "$rc" != 0 ] && grep -qE 'no crontab|No such file or directory' "$erros"; then rc=0; texto=""; fi
  rm -f "$erros"
  [ "$rc" = 0 ] || return 1
  printf '%s' "$texto"
}

# The marker as it is written on our line: cron reads a bare % as "end of command".
backup_marker() {
  local m=""
  m="$(cron_tag backup)"
  printf '%s' "${m//\%/\\%}"
}

# Idempotent: writes the crontab only when our line is not already there as it
# should be. Returns 1 when no automatic copy could be scheduled.
backup_schedule_install() {
  local dir="${PROJECT_DIR:-$PWD}" mode marker current ours others new line="" guiao when="15 3 * * *"
  mode="$(backup_schedule_mode)"
  if ! command -v crontab >/dev/null 2>&1; then
    [ "$mode" != off ] || return 0
    c_ylw "$(t "⚠ 'crontab' não encontrado: NÃO há cópias automáticas dos dados. Instale o pacote 'cron' e rode: bash selfhost-kit/scheduled-backup.sh --install")"
    return 1
  fi
  [ "$mode" != weekly ] || when="15 3 * * 0"
  [ -f "$dir/$BACKUP_SCHEDULE_FILE" ] || printf '%s\n' "$mode" > "$dir/$BACKUP_SCHEDULE_FILE" || return 1
  marker="$(backup_marker)"
  # A crontab that cannot be read stops here, so that the write below never
  # replaces lines it could not see.
  if ! current="$(ler_crontab)"; then
    c_ylw "$(t "⚠ a cópia diária dos dados NÃO ficou agendada: o crontab recusou a linha. Depois de resolver, rode: bash selfhost-kit/scheduled-backup.sh --install")"
    return 1
  fi
  ours="$(printf '%s\n' "$current" | grep -F -e "$marker" || true)"
  others="$(printf '%s\n' "$current" | grep -vF -e "$marker" || true)"
  if [ "$mode" != off ] && ! backup_manual_line "$others"; then
    # The test on the script keeps the line quiet after a return to a version without it.
    guiao="$dir/selfhost-kit/scheduled-backup.sh"
    line="$when if [ -f \"$guiao\" ]; then umask 077; bash \"$guiao\" > \"$dir/.backup-cron.log\" 2>&1; fi"
    line="${line//\%/\\%} $marker"
  fi
  # Already right: not rewriting keeps two installations on one account from
  # moving each other's line on every agent pass.
  [ "$ours" != "$line" ] || return 0
  new="$others"
  [ -z "$line" ] || new="${new:+$new$'\n'}$line"
  printf '%s\n' "$new" | crontab - \
    || { c_ylw "$(t "⚠ a cópia diária dos dados NÃO ficou agendada: o crontab recusou a linha. Depois de resolver, rode: bash selfhost-kit/scheduled-backup.sh --install")"; return 1; }
}

# What agent.sh sends in its heartbeat. Numbers and fixed words only.
backup_state_json() {
  local dir="${PROJECT_DIR:-$PWD}" schedule current f last=0 since=0 failed=false
  schedule="$(backup_schedule_mode)"
  current="$(crontab -l 2>/dev/null || true)"
  if [ "$schedule" != off ] && ! grep -qF -e "$(backup_marker)" <<<"$current"; then
    if backup_manual_line "$current"; then schedule=manual; else schedule=missing; fi
  fi
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    last="$(data_do_ficheiro "$f")"
    [ "$last" = 0 ] || break
  done < <(ls -1t -- "${BACKUP_DIR:-$dir/backups}"/db-*.sql.gz 2>/dev/null || true)
  [ ! -f "$dir/$BACKUP_SCHEDULE_FILE" ] || since="$(data_do_ficheiro "$dir/$BACKUP_SCHEDULE_FILE")"
  # A failure older than the newest dump was already overtaken by a good copy.
  if [ -f "$dir/$BACKUP_FAILED_FILE" ] \
    && [ "$(date -r "$dir/$BACKUP_FAILED_FILE" +%s 2>/dev/null || echo 0)" -ge "$last" ]; then
    failed=true
  fi
  printf '{"schedule":"%s","failed":%s,"last_success_at":%s,"since":%s}' "$schedule" "$failed" "$last" "$since"
}
