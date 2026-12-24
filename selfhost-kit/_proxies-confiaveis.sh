#!/usr/bin/env bash
# AUTH_TRUSTED_PROXIES goes into Caddyfile.single-server as text: a comma or a typo
# keeps Caddy from starting and takes the site down. Call this before any `up`.
# Needs _common.sh (valor_do_env, set_env_var, t).

_faixa_ipv4() {
  local ip="${1%/*}" octeto
  [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}(/([1-9]|[12][0-9]|3[0-2]))?$ ]] || return 1
  for octeto in ${ip//./ }; do [ "$((10#$octeto))" -le 255 ] || return 1; done
}

_faixa_ipv6() {
  local ip="${1%/*}" grupos dois
  [[ "$1" =~ ^[0-9A-Fa-f:]+(/([1-9]|[1-9][0-9]|1[01][0-9]|12[0-8]))?$ ]] || return 1
  [[ "$ip" == *:*:* && "$ip" != *:::* && ! "$ip" =~ [0-9A-Fa-f]{5} ]] || return 1
  dois="${ip//::/}"; dois=$(((${#ip} - ${#dois}) / 2))
  [ "$dois" -le 1 ] || return 1
  grupos="$(tr ':' '\n' <<<"$ip" | grep -c .)"
  if [ "$dois" = 1 ]; then
    [ "$grupos" -le 7 ]
  else
    [ "$grupos" = 8 ] && [[ "$ip" != :* && "$ip" != *: ]]
  fi
}

# conferir_proxies_confiaveis [envfile]: 0 when the value is empty or valid (commas are
# rewritten as spaces in the file); 1 with the reason on stderr, and nothing changed.
conferir_proxies_confiaveis() {
  local envfile="${1:-.env}" valor limpo="" faixa faixas
  valor="$(valor_do_env "$envfile" AUTH_TRUSTED_PROXIES)"
  [ -n "$valor" ] || return 0
  read -r -a faixas <<<"${valor//,/ }"
  for faixa in ${faixas[@]+"${faixas[@]}"}; do
    _faixa_ipv4 "$faixa" || _faixa_ipv6 "$faixa" || {
      printf '%s\n' "$(t "AUTH_TRUSTED_PROXIES no .env tem um valor que o Caddy não aceita: {1}. Use endereços ou faixas como 203.0.113.0/24, separados por espaço, ou deixe vazio. Nada mudou." "$faixa")" >&2
      return 1
    }
    limpo="${limpo:+$limpo }$faixa"
  done
  [ "$limpo" = "$valor" ] || set_env_var "$envfile" AUTH_TRUSTED_PROXIES "$limpo"
}

# aviso_do_teto_do_proxy [envfile]: with a proxy of the person's own, the limit counts
# whatever it puts in X-Real-IP, and the kit cannot check that proxy: it says so.
aviso_do_teto_do_proxy() {
  local envfile="${1:-.env}"
  case "$(valor_do_env "$envfile" REVERSE_PROXY)" in
    npm)
      c_ylw "$(t "Com o Nginx Proxy Manager, o limite de tentativas em /auth/v1 usa o endereço que o NPM envia em X-Real-IP, o que ele faz por padrão.")"
      c_ylw "$(t "Se você configurou o local /auth/v1 à mão, confira que ele tem esta linha: {1}" 'proxy_set_header X-Real-IP $remote_addr;')"
      ;;
    traefik)
      c_ylw "$(t "Com o Traefik, o limite de tentativas em /auth/v1 é contado pelo endereço de quem se liga a ele. Atrás de outro proxy (Cloudflare, balanceador), todos dividem o mesmo limite, mas o login do CRM não é afetado.")"
      c_ylw "$(t "Se você marcou esse outro proxy como confiável no Traefik (forwardedHeaders.trustedIPs), ele precisa escrever o endereço do visitante em X-Real-IP, por cima do que vier. Sem isso, o limite pode ser burlado.")"
      ;;
  esac
}
