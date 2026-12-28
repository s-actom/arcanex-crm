#!/usr/bin/env python3
"""Lists untranslated t("...") calls and checks all three locale tables.

Uso: python3 -I tests/shell/i18n-chaves.py [pasta-do-kit]   (padrão: selfhost-kit)
Saída: uma linha `arquivo:linha [es|en] "chave"` por falta; resumo no fim.
Código de saída 0 só com zero faltas e tabelas em paridade.

Só lê chaves LITERAIS de `t "..."` / `t '...'` (a mesma regra do teste TS de
tests/unit/instalador-idioma-da-cli.test.ts). Chaves dinâmicas ($var, $(...))
não dá para conferir por texto: saem listadas como `dinamica`, sem contar como falta.
"""
import os, re, sys

KIT = sys.argv[1] if len(sys.argv) > 1 else "selfhost-kit"
ARQUIVOS = ["install.sh", "_common.sh", "install-single-server.sh",
            "update.sh", "backup.sh", "restore.sh", "healthcheck.sh",
            "reset-mfa.sh", "reset-password.sh", "scheduled-backup.sh", "_backup-schedule.sh", "_proxies-confiaveis.sh", "_travao-mfa.sh"]


def unesc(s):
    return re.sub(r'\\(["\\$`])', r"\1", s)


def string_bash(src, i):
    """src[i] é a aspa de abertura; devolve (texto_bruto, indice_apos_fecho)."""
    q, j, buf = src[i], i + 1, []
    while j < len(src):
        c = src[j]
        if q == '"' and c == "\\" and j + 1 < len(src):
            buf.append(src[j:j + 2]); j += 2; continue
        if q == "'" and src.startswith("'\"'\"'", j):  # empalme = apóstrofo literal
            buf.append("'"); j += 5; continue
        if c == q:
            return "".join(buf), j + 1
        buf.append(c); j += 1
    return None


def tabela(src, nome):
    m = re.search(r"declare -A " + nome + r"=\(\n", src)
    if not m:
        return {}
    i, t = m.end(), {}
    while True:
        while src[i] in " \n":
            i += 1
        if src[i] == "#":
            i = src.index("\n", i); continue
        if src[i] == ")":
            return t
        assert src[i:i + 2] == '["', f"{nome}: entrada inesperada: {src[i:i+40]!r}"
        k, e = string_bash(src, i + 1)
        assert src[e:e + 2] == "]=", f"{nome}: falta ]= depois de {k[:40]!r}"
        v, i = string_bash(src, e + 2)
        t[unesc(k)] = unesc(v)


def chaves_usadas(src):
    """[(chave, dinamica, linha)] das chamadas literais de t, fora de comentários."""
    achadas = []
    for m in re.finditer(r"(?<![A-Za-z0-9_$])t (?=[\"'])", src):
        ini = src.rfind("\n", 0, m.start()) + 1
        if src[ini:m.start()].lstrip().startswith("#"):
            continue
        r = string_bash(src, m.end())
        if not r:
            continue
        bruto, q = r[0], src[m.end()]
        dinamica = q == '"' and re.search(r'(?<!\\)(\$[A-Za-z_{(@*#?0-9])|(?<!\\)`', bruto)
        achadas.append((unesc(bruto) if q == '"' else bruto, bool(dinamica), src.count("\n", 0, m.start()) + 1))
    return achadas


def prompts_de_fields(src):
    """Os prompts de FIELDS=( "VAR|prompt|..." ) passam por t "$F_PROMPT" no install.sh."""
    m = re.search(r"^FIELDS=\(\n(.*?)^\)", src, re.S | re.M)
    if not m:
        return []
    saida = []
    for linha in m.group(1).split("\n"):
        mm = re.match(r'\s*"([A-Z_]+)\|([^|]*)\|', linha)
        if mm and "$" not in mm.group(2):
            saida.append((mm.group(2), src.count("\n", 0, m.start(1) + m.group(1).index(linha)) + 1))
    return saida


def main():
    i18n = open(os.path.join(KIT, "_i18n.sh"), encoding="utf-8").read()
    es, en, nl = tabela(i18n, "_ES"), tabela(i18n, "_EN"), tabela(i18n, "_NL")
    faltas, dinamicas, problemas = 0, [], []
    for k in es.keys() ^ en.keys():
        problemas.append(f"chave só numa das tabelas ({'_ES' if k in es else '_EN'}): {k[:70]!r}")
    for k in en.keys() ^ nl.keys():
        problemas.append(f"key missing from {'_NL' if k in en else '_EN'}: {k[:70]!r}")
    for k in en.keys() & nl.keys():
        if sorted(re.findall(r"\{\d+\}", k)) != sorted(re.findall(r"\{\d+\}", nl[k])):
            problemas.append(f"mismatched placeholders in _NL: {k[:70]!r}")
        if not nl[k].strip() or k.count("\n") != nl[k].count("\n"):
            problemas.append(f"invalid whitespace or missing translation in _NL: {k[:70]!r}")
    for k in es.keys() & en.keys():
        if sorted(re.findall(r"\{\d+\}", k)) != sorted(re.findall(r"\{\d+\}", en[k])):
            problemas.append(f"placeholders diferentes em _EN: {k[:70]!r}")
        if sorted(re.findall(r"\{\d+\}", k)) != sorted(re.findall(r"\{\d+\}", es[k])):
            problemas.append(f"placeholders diferentes em _ES: {k[:70]!r}")
        if k.count("\n") != en[k].count("\n"):
            problemas.append(f"quebras de linha diferentes em _EN: {k[:70]!r}")
        if re.search(r"[—–]", en[k]):
            problemas.append(f"travessão em _EN: {k[:70]!r}")
    for arq in ARQUIVOS:
        caminho = os.path.join(KIT, arq)
        if not os.path.exists(caminho):
            continue
        src = open(caminho, encoding="utf-8").read()
        usadas = chaves_usadas(src)
        if arq == "install.sh":
            usadas += [(k, False, l) for k, l in prompts_de_fields(src)]
        for chave, dinamica, linha in usadas:
            if dinamica:
                dinamicas.append(f"{arq}:{linha} dinamica {chave[:60]!r}")
            else:
                for nome, tab in (("es", es), ("en", en), ("nl", nl)):
                    if chave not in tab:
                        print(f"{arq}:{linha} [{nome}] {chave[:100]!r}")
                        faltas += 1
    for d in dinamicas:
        print(d)
    for p in problemas:
        print("TABELAS:", p)
    print(f"resumo: _ES={len(es)} _EN={len(en)} _NL={len(nl)} faltas={faltas} dinamicas={len(dinamicas)} problemas_de_tabela={len(problemas)}")
    return 0 if faltas == 0 and not problemas else 1


sys.exit(main())
