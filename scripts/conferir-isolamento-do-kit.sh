#!/usr/bin/env bash
# conferir-isolamento-do-kit.sh — roda a conferência de regras de isolamento do
# kit contra um banco que acabou de receber o `supabase/baseline.sql` deste
# checkout (issue #1909).
#
#   bash scripts/conferir-isolamento-do-kit.sh <container> <banco>
#
# Chamado por `scripts/test-db.sh` (job obrigatório `invariants`), depois das
# passadas de install e update.
#
# ## O incidente
#
# O #1578 escreveu `create policy` dentro do corpo de `fn_honorarios_provisionar()`.
# A conferência do `update.sh` lê as regras esperadas do TEXTO do baseline e passou
# a cobrar 8 regras de tabelas que só existem com o módulo instalado: da v1.61.0 à
# v1.63.0 a atualização de quase toda instalação parava com o CRM atrás da página de
# manutenção (#1893, #1897, #1899). Os cinco checks obrigatórios estavam verdes: o
# `test:db` aplicava o baseline, mas ninguém rodava a conferência do kit contra ele.
#
# ## As versões conferidas, e por que não só a deste checkout
#
# 1. a do kit DESTE checkout — pega conferência nova com defeito;
# 2. a do `update.sh` da ÚLTIMA RELEASE PUBLICADA — pega baseline novo que o script
#    antigo não entende. É ela que roda na VPS: o `update.sh` em execução é o do
#    disco, lido antes do `git checkout` da versão nova.
#
# The origin also checks v1.63.0, the last one that asks for every rule in the text
# without asking whether its table exists. Arcanex never published a kit like that.
#
# ## Como: o trecho REAL do script, nunca uma cópia
#
# In this checkout, and in every release published after v1.0.2, the check is a function:
# `aplicar_banco`, which applies the baseline and checks the rules in the same transaction.
# See `conferir_pela_funcao`.
#
# Nas versões publicadas até à v1.0.2 a conferência não é função chamável — é código
# corrido dentro do passo do banco. Copiá-la para cá envelheceria na primeira mudança
# dela. O trecho é recortado do próprio `update.sh` entre dois marcadores que existem em
# TODA versão até lá que tem a conferência (v1.39.0 em diante, medido tag a tag): o cabeçalho
# `E AS REGRAS DE ISOLAMENTO SÃO CONFERIDAS` e a PRIMEIRA atribuição de `faltando`.
#
# O recorte para na primeira comparação de propósito: o que vem depois é a
# RECRIAÇÃO das regras que faltam, e ela curaria em silêncio um banco recém-
# instalado com regra ausente. Aqui o banco acabou de receber o baseline inteiro —
# qualquer ausência na primeira comparação é defeito, do baseline ou do script.
#
# O acesso ao banco é a única peça trocada: `pg_container` (no kit, `docker run
# postgres:17-alpine psql <url> …`) vira `docker exec` no container do test:db,
# com os MESMOS argumentos de psql que o trecho passou.
#
# ## Qual é a última release
#
# `CONFERENCIA_KIT_RELEASE=vX.Y.Z` escolhe à mão (é o botão para provar contra uma
# release anterior). Sem ele: `gh release view` quando há `GH_TOKEN` (o CI — a API
# anônima tem teto de 60 consultas/hora por IP, e o executor próprio é um IP só);
# senão `ultima_release_estavel` do próprio kit (`/releases/latest`). Nunca a maior
# tag: tag não é release publicada (ver o cabeçalho dessa função em _common.sh).
# Sem resposta, REPROVA — gate que pula em silêncio não é gate.
#
# Num FORK sem release própria, o `gh release view` pergunta ao fork e volta
# vazio, e as tags novas também não estão nele — o CI de todo fork reprovava
# aqui com o baseline verde. Então, sem release no próprio repositório, a
# pergunta vai ao repositório PAI (`gh repo view`), e a tag é buscada lá. Fork
# com release própria continua respondendo pela sua.
set -euo pipefail

if [ "${1:-}" != --prepare-releases ]; then
  CONTAINER="${1:?uso: $0 <container> <banco>}"
  BANCO="${2:?uso: $0 <container> <banco>}"
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KIT="$ROOT/selfhost-kit"

release="${CONFERENCIA_KIT_RELEASE:-}"
origem_das_tags="origin"
if [ -z "$release" ] && [ -n "${GH_TOKEN:-}" ] && command -v gh >/dev/null 2>&1; then
  release="$(cd "$ROOT" && gh release view --json tagName -q .tagName 2>/dev/null || true)"
  if [ -z "$release" ]; then
    pai="$(cd "$ROOT" && gh repo view --json parent -q '.parent | select(. != null) | .owner.login + "/" + .name' 2>/dev/null || true)"
    if [ -n "$pai" ]; then
      release="$(gh release view -R "$pai" --json tagName -q .tagName 2>/dev/null || true)"
      [ -n "$release" ] && origem_das_tags="https://github.com/$pai.git"
    fi
  fi
fi
if [ -z "$release" ]; then
  release="$(cd "$ROOT" && bash -c 'source "$1/_common.sh" >/dev/null 2>&1; ultima_release_estavel' _ "$KIT" || true)"
fi
case "$release" in
  v[0-9]*) ;;
  *) echo "FATAL: não consegui saber qual é a última release publicada (sem rede? API fora?)." >&2
     echo "       Diga qual com CONFERENCIA_KIT_RELEASE=vX.Y.Z e rode de novo." >&2
     exit 1 ;;
esac

# O arquivo de cada release. No CI o checkout é raso e sem tags: busca só a tag,
# rasa também. Numa árvore completa, busca sem --depth — com ele o git marcaria o
# repositório de quem roda como raso.
TMP="$(mktemp -d "${TMPDIR:-/tmp}/arcanex-update-sh.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
update_sh_da() {  # update_sh_da <tag> — caminho de uma cópia do update.sh da tag
  if ! git -C "$ROOT" rev-parse -q --verify "refs/tags/$1^{commit}" >/dev/null; then
    local profundidade=""
    [ "$(git -C "$ROOT" rev-parse --is-shallow-repository)" = true ] && profundidade="--depth=1"
    git -C "$ROOT" fetch -q --no-tags $profundidade "$origem_das_tags" "+refs/tags/$1:refs/tags/$1"
  fi
  git -C "$ROOT" show "$1:selfhost-kit/update.sh" > "$TMP/$1"
  printf '%s' "$TMP/$1"
}

# Resolve the tag while the parent remote is known. The workers still run
# every database check, without racing to fetch the same tag or needing gh.
if [ "$1" = --prepare-releases ]; then
  update_sh_da "$release" >/dev/null
  printf 'CONFERENCIA_KIT_RELEASE=%s\n' "$release"
  exit 0
fi

# conferir <rótulo> <update.sh> — 0 se nenhuma regra falta, 1 se falta.
conferir() {
  local rotulo="$1" script="$2" trecho
  trecho="$(sed -n '/E AS REGRAS DE ISOLAMENTO SÃO CONFERIDAS/,/^  faltando="\$(/p' "$script")"
  # Require both markers before running the excerpt. Feed the text directly to
  # grep so an early match cannot SIGPIPE the producer under pipefail.
  if ! grep -q '^ *esperadas="\$(awk' <<< "$trecho" \
     || ! grep -q '^  faltando="\$(' <<< "$trecho"; then
    echo "  ✗ $rotulo: não achei a conferência entre os marcadores em $script" >&2
    return 1
  fi
  local saida
  if ! saida="$(
    cd "$ROOT"
    # O kit roda sob `set -euo pipefail` (_common.sh), e o trecho também.
    url_do_schema() { printf 'test-db'; }
    pg_container() {
      while [ $# -gt 0 ] && [ "${1#-}" != "$1" ]; do [ "$1" != -e ] || shift; shift; done
      # `psql <url> <args>`, or `sh -c <script> psql <url> <args>` with the script run as written.
      local cmd=(psql)
      if [ "${2:-}" = sh ] && [ "${5:-}" = psql ]; then cmd=(sh -c "$4" psql); shift 3; fi
      [ "${2:-}" = psql ] || { echo "pg_container: chamada inesperada: $*" >&2; return 99; }
      shift 3
      docker exec -i "$CONTAINER" "${cmd[@]}" -U postgres -d "$BANCO" "$@"
    }
    eval "$trecho"
    printf 'declaradas=%s\n' "$(printf '%s\n' "$esperadas" | grep -c . || true)"
    printf '%s\n' "$faltando" | sed '/^$/d; s/^/falta=/'
  )"; then
    echo "  ✗ $rotulo: o trecho da conferência falhou ao rodar" >&2
    return 1
  fi
  local declaradas faltam
  declaradas="$(printf '%s\n' "$saida" | sed -n 's/^declaradas=//p')"
  faltam="$(printf '%s\n' "$saida" | sed -n 's/^falta=//p')"
  if [ -n "$faltam" ]; then
    echo "  ✗ $rotulo: REGRAS DE ISOLAMENTO AUSENTES — a atualização pararia com o CRM fora do ar:" >&2
    printf '%s\n' "$faltam" | sed 's/|/ na tabela /; s/^/      • /' >&2
    return 1
  fi
  # Zero declaradas é o awk que não leu nada — a conferência muda, não a verde.
  if [ "${declaradas:-0}" -eq 0 ]; then
    echo "  ✗ $rotulo: a conferência não declarou regra nenhuma — o instrumento não mediu" >&2
    return 1
  fi
  echo "    ✓ $rotulo: $declaradas regras declaradas, todas no banco"
}

# The kit applies the baseline before it checks, and that puts back whatever the database
# lacks. This database has just received that same file, so nothing may be missing: what
# appears with the kit's step was missing before it, and is named. On a copy, because it writes.
conferir_pela_funcao() {  # <rótulo> <kit>
  local rotulo="$1" kit="$2" copia="${BANCO}_conferencia" antes depois declaradas faltam
  no_banco() { docker exec -i "$CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
  regras() {
    no_banco -d "$copia" -c "select policyname || '|' || tablename from pg_policies
      union all select 'row level security|' || relname from pg_class
       where relrowsecurity and relnamespace = 'public'::regnamespace" </dev/null | LC_ALL=C sort
  }
  no_banco -d template1 -c "drop database if exists $copia" -c "create database $copia template $BANCO" </dev/null || return 1
  antes="$(regras)" || return 1
  if ! declaradas="$(
    cd "$ROOT"
    KIT_DIR="$kit"
    source "$kit/_common.sh" >/dev/null
    PROJECT_DIR="$TMP" SUPABASE_DB_URL=test-db
    pg_container() {  # [-i] [-e VAR=value] <image> psql <url> <args>
      while [ "${1#-}" != "$1" ]; do [ "$1" != -e ] || shift; shift; done
      # `psql <url> <args>`, or `sh -c <script> psql <url> <args>` with the script run as written.
      local cmd=(psql)
      if [ "${2:-}" = sh ] && [ "${5:-}" = psql ]; then cmd=(sh -c "$4" psql); shift 3; fi
      [ "${2:-}" = psql ] || { echo "pg_container: chamada inesperada: $*" >&2; return 99; }
      shift 3
      docker exec -i "$CONTAINER" "${cmd[@]}" -U postgres -d "$copia" "$@"
    }
    if ! aplicar_banco supabase/baseline.sql "$TMP/banco.log" >&2; then
      printf '%s\n' "$BANCO_CAUSA" | sed 's/^/      • /' >&2
      exit 1
    fi
    politicas_do_baseline supabase/baseline.sql | grep -c . || true
  )"; then
    echo "  ✗ $rotulo: o passo do banco recusou o baseline — a atualização pararia" >&2
    return 1
  fi
  depois="$(regras)" || return 1
  no_banco -d template1 -c "drop database $copia" </dev/null
  faltam="$(LC_ALL=C comm -13 <(printf '%s\n' "$antes") <(printf '%s\n' "$depois"))"
  if [ -n "$faltam" ]; then
    echo "  ✗ $rotulo: REGRAS DE ISOLAMENTO AUSENTES do banco que acabou de receber o baseline:" >&2
    printf '%s\n' "$faltam" | sed 's/|/ na tabela /; s/^/      • /' >&2
    return 1
  fi
  if [ "${declaradas:-0}" -eq 0 ]; then
    echo "  ✗ $rotulo: a conferência não declarou regra nenhuma — o instrumento não mediu" >&2
    return 1
  fi
  echo "    ✓ $rotulo: $declaradas regras declaradas, todas no banco"
}

falhas=0
conferir_pela_funcao "kit deste checkout" "$KIT" || falhas=$((falhas + 1))
script="$(update_sh_da "$release")"
git -C "$ROOT" archive "$release" selfhost-kit | tar -xf - -C "$TMP"
if grep -q '^aplicar_banco()' "$TMP/selfhost-kit/_common.sh"; then
  conferir_pela_funcao "kit da última release ($release)" "$TMP/selfhost-kit" || falhas=$((falhas + 1))
else
  conferir "update.sh da última release ($release)" "$script" || falhas=$((falhas + 1))
fi
[ "$falhas" -eq 0 ] || exit 1
