#!/usr/bin/env bash
# What install.sh says about telemetry is what the app does: off unless the
# operator gives the DSN of their own Sentry (the old "community" token is
# rejected by lib/sentry/dsn.ts, so nothing may announce it as on).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FALHAS=0
ok() { local d="$1"; shift; if "$@"; then printf '  ✓ %s\n' "$d"; else printf '  ✗ %s\n' "$d"; FALHAS=$((FALHAS + 1)); fi; }

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
# The two pieces of install.sh, as they are.
sed -n '/^# ── Telemetria: perguntar/,/^# ── Canal de recados/p' "$ROOT/selfhost-kit/install.sh" > "$tmp/pergunta.sh"
sed -n '/^telemetria_no_banner() {/,/^}/p' "$ROOT/selfhost-kit/install.sh" > "$tmp/banner.sh"
cat > "$tmp/base.sh" <<STUB
source "$ROOT/selfhost-kit/_i18n.sh"
step() { echo "== \$*"; }; c_grn() { echo "\$*"; }; c_ylw() { echo "\$*"; }; c_dim() { echo "\$*"; }
resposta_sim() { case "\$1" in s|S|y|Y) return 0 ;; *) return 1 ;; esac; }
dc_files() { echo "-f compose.yml"; }
STUB

perguntar() { # perguntar <resposta> [NONINTERACTIVE]
  saida="$(printf '%s\n' "$1" | env -u SENTRY_DSN bash -c 'set -euo pipefail; source "$0"; NONINTERACTIVE="$2"; source "$1"; echo "DSN=$SENTRY_DSN"' "$tmp/base.sh" "$tmp/pergunta.sh" "${2:-0}" 2>&1)"
}
dsn() { grep -qx "DSN=$1" <<<"$saida"; }
diz() { grep -qiE "$1" <<<"$saida"; }
nao() { ! "$@"; }

perguntar ''
ok "Enter deixa a telemetria desligada" dsn off
ok "não promete que não há rastreamento de desempenho" nao diz 'não há rastreamento de desempenho'
ok "não fala no Sentry do projeto" nao diz 'ajuda o projeto|todo mundo|comunidade'
ok "diz que é o Sentry de quem instala" diz 'seu próprio Sentry|SEU Sentry'
ok "diz o que seria enviado: desempenho" diz 'desempenho'
ok "diz que não há gravação contínua" diz 'sem gravação contínua|não há gravação contínua'
perguntar 's'
ok "um 's' não é um DSN: fica desligada" dsn off
perguntar 'https://abc@sentry.example/1'
ok "o DSN de quem instala é guardado" dsn 'https://abc@sentry.example/1'
perguntar '' 1
ok "sem perguntas: desligada" dsn off

banner() { saida="$(SENTRY_DSN="$1" bash -c 'source "$0"; source "$1"; telemetria_no_banner' "$tmp/base.sh" "$tmp/banner.sh" 2>&1)"; }
for v in off '' comunidade; do
  banner "$v"; ok "ecrã final com SENTRY_DSN='$v': desligada" diz 'DESLIGADA'
done
banner 'https://abc@sentry.example/1'
ok "ecrã final com DSN próprio: ligada, para o seu Sentry" diz 'LIGADA.*(seu|SEU)'
ok "nada de 'comunidade' no .env que o instalador escreve" nao grep -q "printf '#   \"comunidade\"" "$ROOT/selfhost-kit/install.sh"

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo ok
