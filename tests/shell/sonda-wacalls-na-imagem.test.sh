#!/usr/bin/env bash
# The WaCalls boot probe, with docker, curl and sleep replaced by local doubles.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
source "$ROOT/scripts/sonda-wacalls-na-imagem.sh" || exit 1

docker() {
  case "${1:-}" in
    run) echo fixture ;;
    logs) echo 'fixture log' ;;
    inspect)
      case "${3:-}" in
        *State.Status*) [ "$SCENARIO" = dead ] && echo exited || echo running ;;
        *State.Health*)
          round=$(($(cat "$TMP/round" 2>/dev/null || echo 0) + 1)); echo "$round" > "$TMP/round"
          case "$SCENARIO" in
            ok|no-http) [ "$round" -eq 1 ] && echo starting || echo healthy ;;
            unhealthy) echo unhealthy ;;
            *) echo starting ;;
          esac ;;
      esac ;;
    rm) : > "$TMP/removed" ;;
    *) return 1 ;;
  esac
}
curl() { [ "${!#}" = http://127.0.0.1:18080/healthz ] && [ "$SCENARIO" != no-http ]; }
sleep() { :; }

FAILED=0
expect() { # <scenario> <0|1>
  rm -f "$TMP/round" "$TMP/removed"
  SCENARIO="$1"
  if sonda_wacalls_imagem fixture-image >/dev/null 2>&1; then got=0; else got=1; fi
  if [ "$got" = "$2" ] && [ -f "$TMP/removed" ]; then echo "ok - $1"; else echo "not ok - $1 (got $got)"; FAILED=1; fi
}
expect ok 0
expect starting 1
expect unhealthy 1
expect dead 1
expect no-http 1

# Run as the workflows run it: a process, with the doubles on PATH.
unset -f docker curl sleep
mkdir "$TMP/bin"
cat > "$TMP/bin/docker" <<'SH'
#!/usr/bin/env bash
case "$*" in
  *State.Status*) echo exited ;;
  *State.Health*) echo unhealthy ;;
esac
SH
printf '#!/usr/bin/env bash\nexit 7\n' > "$TMP/bin/curl"
printf '#!/usr/bin/env bash\nexit 0\n' > "$TMP/bin/sleep"
chmod +x "$TMP/bin/"*
if PATH="$TMP/bin:$PATH" bash "$ROOT/scripts/sonda-wacalls-na-imagem.sh" fixture-image >/dev/null 2>&1; then
  echo "not ok - run as a script, a dead image passed"; FAILED=1
else echo "ok - run as a script, a dead image fails"; fi
exit "$FAILED"
