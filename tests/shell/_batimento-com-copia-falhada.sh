#!/usr/bin/env bash
# Fixture, not a test: a scheduled backup fails on the host, then the REAL
# agent.sh sends its heartbeat. Prints the heartbeat body.
# uso: _batimento-com-copia-falhada.sh <empty directory>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
P="$1"; K="$P/selfhost-kit"; mkdir -p "$K" "$P/bin"
cp "$ROOT/selfhost-kit/_i18n.sh" "$ROOT/selfhost-kit/_backup-schedule.sh" \
  "$ROOT/selfhost-kit/scheduled-backup.sh" "$ROOT/selfhost-kit/agent.sh" "$K/"
printf '#!/usr/bin/env bash\nexit 1\n' > "$K/backup.sh"
cat > "$K/_common.sh" <<'STUB'
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/_i18n.sh"
PROJECT_DIR="$FIXTURE_PROJECT"
MARCA_SEGREDO_DO_CRON_NOME=.senha-trocada
REFUSED_RC=42
enter_project() { cd "$PROJECT_DIR"; }
die() { echo "ERRO: $*"; exit 1; }
c_ylw() { echo "$*"; }; c_grn() { echo "$*"; }; c_dim() { :; }; step() { :; }
cron_tag() { printf '# arcanex:%s:%s' "$PROJECT_DIR" "$1"; }
recusar_projeto_de_outra_arvore() { return 0; }
ultima_release_estavel() { printf 'v1.0.0'; }
is_already_in_head() { return 0; }
veredito_da_imagem_do_app() { printf presente; }
veredito_das_imagens_da_release() { printf completa; }
completar_pin_ausente() { :; }
pin_incompleto() { :; }
vigia_ler() { :; }
ler_rodada_do_banco() { :; }
flock() { return 0; }
dc() { :; }
git() { case "${1:-}" in describe) echo v1.0.0 ;; rev-parse) echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa ;; show) printf '## [1.0.0]\n' ;; esac; }
curl() {
  while [ "$#" -gt 0 ]; do
    if [ "$1" = -d ]; then case "$2" in *'"kind":"heartbeat"'*) printf '%s' "$2" > "$PROJECT_DIR/batimento.json" ;; esac; break; fi
    shift
  done
  printf '{"data":{"update_requested":false,"run_id":null}}\n200'
}
STUB
sed -n '/^data_do_ficheiro()/,/^}/p' "$ROOT/selfhost-kit/_common.sh" >> "$K/_common.sh"
cat > "$P/bin/crontab" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in
  -l) cat "$FIXTURE_PROJECT/crontab" 2>/dev/null || { echo "no crontab for root" >&2; exit 1; } ;;
  -) cat > "$FIXTURE_PROJECT/crontab" ;;
esac
STUB
printf '#!/bin/sh\n' > "$P/bin/logger"
chmod +x "$P/bin/"*
: > "$P/.senha-trocada"; : > "$P/.env"
export FIXTURE_PROJECT="$P" PATH="$P/bin:$PATH" INTERNAL_SECRET=segredo-sintetico NEXT_PUBLIC_APP_URL=https://fixture.invalid
bash "$K/scheduled-backup.sh" >/dev/null 2>&1 && { echo "a copia devia ter falhado" >&2; exit 1; }
bash "$K/agent.sh" >"$P/agente.log" 2>&1 || { cat "$P/agente.log" >&2; exit 1; }
cat "$P/batimento.json"
