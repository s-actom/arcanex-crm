#!/usr/bin/env bash
# With no room left on the disk, the .env stays whole: it holds the keys that decrypt what
# customers stored, and there is no other copy of them. The limit on the size of a file
# makes a write fail halfway, as a full disk does.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
FALHAS=0
ok() { local d="$1"; shift; if "$@"; then printf '  ✓ %s\n' "$d"; else printf '  ✗ %s\n' "$d"; FALHAS=$((FALHAS + 1)); fi; }
# shellcheck disable=SC1091
source "$ROOT/selfhost-kit/_common.sh"; set +e
cd "$tmp" || exit 1
encher() { { printf 'APP_IMAGE=x/app:1\n'; for i in $(seq 1 90); do printf 'CHAVE_%s=%s\n' "$i" segredo-que-nao-se-perde; done; } > .env; chmod 600 .env; cp .env antes; }
sem_espaco() { ( trap '' XFSZ; ulimit -f 1; "$@" ) >/dev/null 2>&1; }
so_o_env() { [ -z "$(find . -name '.env.*')" ]; }

encher; sem_espaco set_env_var .env APP_IMAGE x/app:2; rc=$?
ok "set_env_var: falha" test "$rc" != 0
ok "  e o .env fica inteiro" cmp -s .env antes
ok "  sem deixar uma segunda cópia dos segredos" so_o_env
set_env_var .env APP_IMAGE x/app:2
ok "com espaço: troca a chave e guarda as outras" test "$(grep -c '^CHAVE_' .env)$(grep '^APP_IMAGE' .env)" = 90APP_IMAGE=x/app:2
ok "  e só o dono lê" test -n "$(find .env -perm 600)"
printf 'SO_ESTA=1\n' > .env; set_env_var .env SO_ESTA 2
ok "uma só linha: troca-a" test "$(cat .env)" = SO_ESTA=2

encher; armar_rollback_de_versao .env; cp antes .env
sem_espaco restaurar_versao_anterior
ok "restaurar_versao_anterior: o .env fica inteiro" cmp -s .env antes
ok "  sem deixar uma segunda cópia dos segredos" so_o_env
sed 's/app:1/app:9/' antes > .env; ROLLBACK_ENV_SNAPSHOT="$PWD/$SNAPSHOT_DE_VERSAO" ROLLBACK_ENV_ARQUIVO=.env; restaurar_versao_anterior
ok "com espaço: volta a versão de antes" test "$(grep -c '^CHAVE_' .env)$(grep '^APP_IMAGE' .env)" = 90APP_IMAGE=x/app:1

# The installer writes the whole file again: its own lines, with no answer in them.
encher
guiao="$ROOT/selfhost-kit/install.sh"
bloco="$(sed -n '/^ENV_NOVO="/,/^mv -f \.env\.novo \.env$/p' "$guiao")"
[ -n "$bloco" ] || { echo "the block that writes the .env was not found in install.sh"; exit 1; }
eval "$(sed -n '/^envq() *{/,/^}/p' "$guiao")"
escrever() { set -e +u; eval "$bloco"; }
sem_espaco escrever; rc=$?
ok "o instalador pára" test "$rc" != 0
ok "  e o .env fica inteiro" cmp -s .env antes
( escrever ) >/dev/null 2>&1
ok "com espaço: o ficheiro novo toma o lugar, e só o dono lê" test -n "$(grep '^AI_CRED_AES_KEY=' .env)" -a -n "$(find .env -perm 600)"

[ "$FALHAS" = 0 ] || { echo "$FALHAS falha(s)"; exit 1; }
echo ok
