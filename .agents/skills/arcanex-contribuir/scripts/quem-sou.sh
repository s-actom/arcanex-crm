#!/usr/bin/env bash
# quem-sou.sh — diz se quem está neste clone é o mantenedor do Arcanex CRM ou um
# contribuidor, e POR QUÊ. A skill arcanex-contribuir (e os hooks) usam a
# primeira palavra da saída; o resto é para gente ler.
#
# Sinais, em ordem de custo (nenhum toca a rede sem `gh` já logado):
#   1. o e-mail do git é de uma conta do mantenedor;
#   2. o `gh` está logado com a conta da ARCANEX;
#   3. o `origin` é o repositório principal ou um clone externo (informativo).
#
# Uso: bash quem-sou.sh            → "mantenedor — ..." ou "contribuidor — ..."
#      bash quem-sou.sh --curto    → só a palavra
# Sai sempre com 0: identidade é informação, não veredito.
set -uo pipefail

raiz="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "$raiz" ]; then
  [ "${1:-}" = "--curto" ] && echo "contribuidor" || echo "contribuidor — fora de um clone git"
  exit 0
fi

email="$(git -C "$raiz" config user.email 2>/dev/null || true)"
origin="$(git -C "$raiz" remote get-url origin 2>/dev/null || true)"
motivo=""

# 1) e-mail de uma conta do mantenedor.
case "$email" in
  *s-actom@users.noreply.github.com | *@arcanexlabs.com)
    motivo="o e-mail do git ($email) é de uma conta do mantenedor" ;;
esac

# 2) gh logado como o dono (só se o gh existe; nunca pede login).
if [ -z "$motivo" ] && command -v gh >/dev/null 2>&1; then
  login="$(gh api user --jq .login 2>/dev/null || true)"
  [ "$login" = "s-actom" ] && motivo="o gh está logado com a conta da ARCANEX"
fi

case "$origin" in
  *github.com[:/]s-actom/arcanexcrm*) remoto="origin é o repositório principal" ;;
  "")                                       remoto="sem origin configurado" ;;
  *)                                        remoto="origin é um clone externo ($origin)" ;;
esac

if [ -n "$motivo" ]; then
  [ "${1:-}" = "--curto" ] && echo "mantenedor" || echo "mantenedor — $motivo; $remoto"
else
  [ "${1:-}" = "--curto" ] && echo "contribuidor" || echo "contribuidor — e-mail do git: ${email:-não configurado}; $remoto"
fi
exit 0
