#!/usr/bin/env bash
# AUTH_TRUSTED_PROXIES goes into the Caddyfile as text: a comma or a typo keeps Caddy
# from starting and takes the site down. The kit reads and fixes it before any `up`.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
FALHAS=0
ok() { local d="$1"; shift; if "$@"; then printf '  ✓ %s\n' "$d"; else printf '  ✗ %s\n' "$d"; FALHAS=$((FALHAS + 1)); fi; }
# shellcheck disable=SC1091
source "$ROOT/selfhost-kit/_common.sh"; set +e
# shellcheck disable=SC1091
source "$ROOT/selfhost-kit/_proxies-confiaveis.sh"

conferir() { # conferir <value> -> rc, saida, gravado
  : > "$tmp/.env"; [ -z "$1" ] || printf "AUTH_TRUSTED_PROXIES='%s'\n" "$1" > "$tmp/.env"
  saida="$(conferir_proxies_confiaveis "$tmp/.env" 2>&1)"; rc=$?
  gravado="$(valor_do_env "$tmp/.env" AUTH_TRUSTED_PROXIES)"
}
for valor in '' '203.0.113.0/24' '203.0.113.7 198.51.100.0/22' '2001:db8::/32 ::1' '2606:4700:0:0:0:0:0:1/128'; do
  conferir "$valor"
  ok "aceita sem mexer: [$valor]" test "$rc" = 0 -a "$gravado" = "$valor" -a -z "$saida"
done
conferir '203.0.113.0/24, 198.51.100.7,2001:db8::/32'
ok "vírgulas viram espaços no .env" test "$rc" = 0 -a "$gravado" = '203.0.113.0/24 198.51.100.7 2001:db8::/32'
for valor in 'exemplo.test' '203.0.113.0/33' '300.1.1.1' '203.0.113' '2001:db8::/129' '1::2::3' '2001:db8:zz::1' \
  '0.0.0.0/0' '::/0' 'private_ranges' '203.0.113.0/24;' '*' '203.0.113.0/24 {$X}'; do
  conferir "$valor"
  ok "recusa e diz qual: [$valor]" test "$rc" != 0 -a -n "$(grep -F 'AUTH_TRUSTED_PROXIES' <<<"$saida")" -a "$gravado" = "$valor"
done
printf "REVERSE_PROXY='npm'\n" > "$tmp/.env"
saida="$(aviso_do_teto_do_proxy "$tmp/.env" 2>&1)"
ok "NPM: diz a linha a colar" grep -qF 'proxy_set_header X-Real-IP $remote_addr;' <<<"$saida"
printf "REVERSE_PROXY='traefik'\n" > "$tmp/.env"
saida="$(aviso_do_teto_do_proxy "$tmp/.env" 2>&1)"
ok "Traefik atras de outro proxy: pede o X-Real-IP" grep -qF 'X-Real-IP' <<<"$saida"
ok "Traefik: diz o que acontece sem isso" grep -qF 'forwardedHeaders.trustedIPs' <<<"$saida"
printf "REVERSE_PROXY='caddy'\n" > "$tmp/.env"
ok "Caddy: calado" test -z "$(aviso_do_teto_do_proxy "$tmp/.env" 2>&1)"
[ "$FALHAS" = 0 ] && echo "ok" || { echo "$FALHAS falha(s)"; exit 1; }
