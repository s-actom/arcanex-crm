#!/usr/bin/env bash
# Legacy DESKCOMM_* names keep working after the rename to ARCANEX_*.
#
#   bash tests/shell/nomes-legados-do-kit.test.sh
#
# v1.0.x installs keep DESKCOMM_* keys in .env and .env.local (the update never
# rewrites them), v1.0.x agents export DESKCOMM_* to update.sh, and a rollback
# runs an old _common.sh that only reads DESKCOMM_*. Each case below is one of
# those paths; nothing here touches Docker, the network or the repository.
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
KIT="$RAIZ/selfhost-kit/_common.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

FAILS=0
check() {  # check <description> <command...>
  if "${@:2}"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; FAILS=$((FAILS + 1)); fi
}
# kit <env assignments...> -- <script>: sources the kit in a clean process.
kit() {
  local vars=()
  while [ "$1" != "--" ]; do vars+=("$1"); shift; done
  shift
  (cd "$WORK" && env -i PATH="$PATH" HOME="$WORK" ${vars[@]+"${vars[@]}"} bash -c "set -euo pipefail; source '$KIT'; $1")
}

printf 'DESKCOMM_PODA_IMAGENS=0\nDESKCOMM_ESPACO_MINIMO_MB=2048\nDESKCOMM_IDIOMA_CLI="es"\n' > "$WORK/.env"

echo "── v1.0.x .env read by the new kit"
check "DESKCOMM_PODA_IMAGENS=0 keeps image pruning off" \
  test "$(kit -- 'load_env .env; printf %s "$ARCANEX_PODA_IMAGENS"')" = 0
check "DESKCOMM_ESPACO_MINIMO_MB keeps the disk floor" \
  test "$(kit -- 'load_env .env; printf %s "$ARCANEX_ESPACO_MINIMO_MB"')" = 2048
check "DESKCOMM_IDIOMA_CLI keeps the CLI language" \
  test "$(kit -- '_i18n_idioma_do_env .env')" = es
check "the .env line still wins over the process environment" \
  test "$(kit ARCANEX_PODA_IMAGENS=1 -- 'load_env .env; printf %s "$ARCANEX_PODA_IMAGENS"')" = 0

echo "── v1.0.x agent and operator variables"
check "DESKCOMM_UPDATE_LOCK_FD from an old agent.sh reaches update.sh" \
  test "$(kit DESKCOMM_UPDATE_LOCK_FD=9 -- 'printf %s "$ARCANEX_UPDATE_LOCK_FD"')" = 9
check "DESKCOMM_BUILD_LOCAL typed from the old docs still opens the local build" \
  test "$(kit DESKCOMM_BUILD_LOCAL=1 -- 'printf %s "$ARCANEX_BUILD_LOCAL"')" = 1
check "ARCANEX_* wins when both names are set" \
  test "$(kit ARCANEX_BUILD_LOCAL=0 DESKCOMM_BUILD_LOCAL=1 -- 'printf %s "$ARCANEX_BUILD_LOCAL"')" = 0

echo "── rollback to a v1.0.x kit"
check "ARCANEX_BUILD_LOCAL is visible to an old _common.sh as DESKCOMM_BUILD_LOCAL" \
  test "$(kit ARCANEX_BUILD_LOCAL=1 -- 'printf %s "$DESKCOMM_BUILD_LOCAL"')" = 1
check "a mirrored value reaches child processes" \
  test "$(kit DESKCOMM_AGENT_REPORT=1 -- 'bash -c "printf %s \"\$ARCANEX_AGENT_REPORT\""')" = 1

echo "── v1.0.x .env.local marker"
printf 'DESKCOMM_ENV_MODE=local\n' > "$WORK/.env.local"
marcador() {
  ENV_FILE="$WORK/.env.local" bash -c "$(sed -n '/^env_value()/,/^}/p;/^env_mode_local()/,/^}/p' "$RAIZ/scripts/local-env.sh"); env_mode_local"
}
check "local-env.sh recognises the legacy marker (no key regeneration)" marcador
# The installer's own guard pattern, applied to the legacy file.
padrao_do_instalador="$(sed -n "s/.*grep -qE '\(.*ENV_MODE=local\\$\)' \.env\.local.*/\1/p" "$RAIZ/ubuntu-local-installer.sh")"
check "ubuntu-local-installer.sh recognises the legacy marker" \
  bash -c '[ -n "$1" ] && grep -qE "$1" "$2"' _ "$padrao_do_instalador" "$WORK/.env.local"

echo
if [ "$FAILS" -eq 0 ]; then echo "✓ all checks passed"; exit 0; fi
echo "$FAILS check(s) failed"; exit 1
