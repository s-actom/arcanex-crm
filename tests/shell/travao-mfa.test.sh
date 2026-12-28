#!/usr/bin/env bash
# The hooks that count sign-in attempts go on only after the database says its function is there.
# The database itself is exercised by teto-gotrue-real.sh.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
FALHAS=0
ok() { local d="$1"; shift; if "$@"; then printf '  ✓ %s\n' "$d"; else printf '  ✗ %s\n' "$d"; FALHAS=$((FALHAS + 1)); fi; }
# shellcheck disable=SC1091
source "$ROOT/selfhost-kit/_common.sh"; set +e
# shellcheck disable=SC1091
source "$ROOT/selfhost-kit/_travao-mfa.sh"
dir_do_supabase() { printf '%s' "$tmp"; }
psql_run() { [ "$BASE" != ilegivel ] && printf '%s\n' "$BASE"; }
dc_supabase() { echo "$*" >>"$tmp/dc"; [ "$DC" = ok ]; }

chama() { # chama <database answer: t|f|ilegivel> <current value or empty> [docker: ok|falha]
  BASE="$1" DC="${3:-ok}" SINGLE_SERVER=1
  : >"$tmp/dc"; : >"$tmp/.env"; [ -z "$2" ] || echo "LIMITE_DE_TENTATIVAS_NO_AUTH=$2" >"$tmp/.env"
  saida="$(ligar_limite_de_tentativas 2>&1)"; rc=$?
  valor="$(valor_do_env "$tmp/.env" LIMITE_DE_TENTATIVAS_NO_AUTH)"
  subidas="$(grep -c 'up -d --no-deps auth' "$tmp/dc")"
}
chama t "";      ok "função na base: liga e recria o auth" test "$rc $valor $subidas" = "0 true 1"
chama t true;    ok "já ligado: não recria nada" test "$rc $valor $subidas" = "0 true 0"
chama f true;    ok "função sumiu: desliga e recria" test "$rc $valor $subidas" = "0 false 1"
ok "função sumiu: avisa" test -n "$saida"
chama f "";      ok "nunca ligado e sem função: não recria" test "$rc $subidas" = "0 0"
chama ilegivel true; ok "base ilegível: fica como estava e diz por quê" test "$rc $valor $subidas" = "1 true 0" -a -n "$saida"
chama t false falha; ok "o auth não subiu: volta ao valor anterior para tentar de novo" test "$rc $valor" = "1 false"
SINGLE_SERVER=0; : >"$tmp/dc"; ligar_limite_de_tentativas
ok "fora do single-server: não toca em nada" test "$? $(wc -l <"$tmp/dc" | tr -d ' ')" = "0 0"
[ "$FALHAS" = 0 ] && echo ok || { echo "$FALHAS falha(s)"; exit 1; }
