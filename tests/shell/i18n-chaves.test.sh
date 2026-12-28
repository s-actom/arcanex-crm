#!/usr/bin/env bash
# Inglês na linha de comando do kit: t() escolhe a tabela pelo IDIOMA_CLI
# (pt-BR | es | en), _EN espelha _ES, e nenhuma chave literal de t() fica sem
# tradução (a lista é feita por tests/shell/i18n-chaves.py). Precisa de bash >= 4.4.

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
KIT="$ROOT_DIR/selfhost-kit"
FAILS=0

check() {
  local descricao="$1"; shift
  if "$@"; then printf '  ✓ %s\n' "$descricao"; else printf '  ✗ %s\n' "$descricao"; FAILS=$((FAILS + 1)); fi
}
# em <IDIOMA_CLI> <comando bash>: roda com o _i18n.sh carregado, num diretório vazio
em() {
  local idioma="$1" cmd="$2" tmp out
  tmp="$(mktemp -d)"
  out="$(cd "$tmp" && env -i PATH="$PATH" KIT="$KIT" IDIOMA_CLI="$idioma" bash -c 'source "$KIT/_i18n.sh"; '"$cmd" 2>&1)"
  rm -rf "$tmp"
  printf '%s' "$out"
}
igual() { [ "$1" = "$2" ]; }

echo "idioma da CLI: inglês"
for f in _i18n.sh install.sh _common.sh install-single-server.sh; do
  check "sintaxe bash válida em $f" bash -n "$KIT/$f"
done

if [ $((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1])) -lt 404 ]; then
  echo "  (pulado: bash ${BASH_VERSION%%[( ]*} < 4.4, as tabelas só existem a partir daí)"; exit "$FAILS"
fi

check "nenhuma chave de t() sem tradução em es/en, e as duas tabelas em paridade" \
  python3 -I "$ROOT_DIR/tests/shell/i18n-chaves.py" "$KIT"

check "pt-BR devolve a chave" igual "$(em pt-BR 't "Gerando segredos"')" "Gerando segredos"
check "es traduz" igual "$(em es 't "Gerando segredos"')" "Generando secretos"
check "en traduz" igual "$(em en 't "Gerando segredos"')" "Generating secrets"
check "nl localizes installer messages" igual "$(em nl 't "Gerando segredos"')" "Bezig met het genereren van geheime sleutels"
check "en troca os {N}" igual "$(em en 't "✓ {1} → {2} (aponta pra este VPS)" a.com 1.2.3.4')" "✓ a.com → 1.2.3.4 (points to this VPS)"
check "en sem tradução volta a chave em português" igual "$(em en 't "frase que nenhuma tabela conhece"')" "frase que nenhuma tabela conhece"
check "en com chave vazia não aborta" igual "$(em en 't ""; printf fim')" "fim"
check "en mantém as quebras de linha da chave" \
  igual "$(em en 't "Não consegui criar a rede Docker '"'{1}'"'. O Docker respondeu:
  {2}" rede1 falhou')" "I could not create the Docker network 'rede1'. Docker replied:
  falhou"
check "en traduz o prompt da instalação local" igual "$(em en 't "Crie uma senha, minimo 8 caracteres: "')" "Create a password, minimum 8 characters: "
check "es traduz o prompt da instalação local" igual "$(em es 't "O seu e-mail para entrar no CRM: "')" "Tu correo para entrar en el CRM: "

# O .env e a variável aceitam en; valor inválido continua recusado
check "o .env com ARCANEX_IDIOMA_CLI=en é lido" \
  igual "$(em pt-BR 'printf "ARCANEX_IDIOMA_CLI=en\n" > .env; NONINTERACTIVE=1 perguntar_idioma_cli; printf %s "$IDIOMA_CLI"')" en
check "ARCANEX_IDIOMA_CLI=en no ambiente vence, mesmo com --yes" \
  igual "$(em pt-BR 'ARCANEX_IDIOMA_CLI=en NONINTERACTIVE=1 perguntar_idioma_cli; printf %s "$IDIOMA_CLI"')" en
check "Dutch CLI locale survives an unattended rerun" \
  igual "$(em pt-BR 'printf "ARCANEX_IDIOMA_CLI=nl\n" > .env; NONINTERACTIVE=1 perguntar_idioma_cli; printf %s "$IDIOMA_CLI"')" nl
check "valor inválido no .env é ignorado (pt-BR)" \
  igual "$(em pt-BR 'printf "ARCANEX_IDIOMA_CLI=fr\n" > .env; NONINTERACTIVE=1 perguntar_idioma_cli; printf %s "$IDIOMA_CLI"')" pt-BR
check "--yes sem idioma guardado continua em pt-BR" \
  igual "$(em pt-BR 'NONINTERACTIVE=1 perguntar_idioma_cli; printf %s "$IDIOMA_CLI"')" pt-BR

# A pergunta de verdade, num terminal (pty): Enter = English, 2 = Português, 3 = Español
pergunta() {
  python3 -I - "$KIT" "$1" <<'PY'
import os, pty, sys
kit, resposta = sys.argv[1], sys.argv[2]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(os.environ.get("TMPDIR", "/tmp"))
    os.execvpe("bash", ["bash", "-c", 'cd "$(mktemp -d)"; source "$KIT/_i18n.sh"; perguntar_idioma_cli; echo "IDIOMA=$IDIOMA_CLI"'],
               {"PATH": os.environ["PATH"], "KIT": kit})
os.write(fd, (resposta + "\n").encode())
saida = b""
while True:
    try:
        d = os.read(fd, 4096)
    except OSError:
        break
    if not d:
        break
    saida += d
print(saida.decode(errors="replace").replace("\r", ""))
PY
}
for caso in ":en" "1:en" "2:pt-BR" "3:es" "4:nl" "Nederlands:nl" "xyz:en"; do
  r="${caso%%:*}"; esperado="${caso##*:}"
  saida="$(pergunta "$r")"
  check "pergunta com resposta '${r:-Enter}' escolhe $esperado" bash -c 'printf "%s" "$1" | grep -q "IDIOMA=$2\$"' _ "$saida" "$esperado"
done
check "the language prompt includes English, Portuguese, Spanish and Dutch" \
  bash -c 'o="$(cat)"; for t in "1) English" "2) Português" "3) Español" "4) Nederlands" "Enter = 1"; do printf "%s" "$o" | grep -q -- "$t" || exit 1; done' <<<"$(pergunta "")"

# O instalador de uma pergunta fala inglês (recusa antes de qualquer efeito colateral)
ss() { SUBSTITUIR_SUPABASE_NUVEM=1 ARCANEX_IDIOMA_CLI="$1" bash "$KIT/install-single-server.sh" "${@:2}" 2>&1 || true; }
check "install-single-server.sh em en: --domain sem valor" bash -c 'printf "%s" "$1" | grep -q -- "--domain requires a domain."' _ "$(ss en --domain)"
check "install-single-server.sh em en: domínio inválido" bash -c 'printf "%s" "$1" | grep -q "Invalid domain. Enter only the host"' _ "$(ss en --domain 'http://x')"
check "install-single-server.sh em es: domínio inválido" bash -c 'printf "%s" "$1" | grep -q "Dominio inválido"' _ "$(ss es --domain 'http://x')"
check "install-single-server.sh sem idioma: continua em português" bash -c 'printf "%s" "$1" | grep -q "Dominio invalido. Informe somente o host"' _ "$(ss pt-BR --domain 'http://x')"

if [[ "$FAILS" -ne 0 ]]; then printf '\n%d teste(s) falharam.\n' "$FAILS"; exit 1; fi
printf '\nTodos os testes de idioma da CLI passaram.\n'
