"""Brakes of the reviewed update. Reads git objects only; never extracts or runs origin code.

Usage: python3 -I brakes.py pre|post <request.json>
Writes the findings to <request.report> and exits with the code of the first brake nobody accepted.
The brake names are the keys of .atualizacao/aceites.tsv, so they are kept as they are.
"""
import concurrent.futures
import hashlib
import json
import re
import subprocess
import sys
import urllib.parse
import urllib.request

CODES = {"etiqueta-reescrita": 10, "quarentena": 11, "migracao-repetida": 12,
         "rota-publica": 13, "script-de-instalacao": 14, "licenca": 15,
         "endereco-da-origem": 16}
PUBLIC_PATHS = "lib/auth/public-paths.ts"
MIGRATIONS = "supabase/migrations/"
LIFECYCLE = ("preinstall", "install", "postinstall", "prepare")
NPM_NAME = re.compile(r"^(@[a-z0-9~-][a-z0-9._~-]*/)?[a-z0-9~-][a-z0-9._~-]*$", re.I)
NPM_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$")

request = {}
findings = []


def git(*args, data=None):
    return subprocess.run(["git", "-C", request["repo"], *args], input=data,
                          check=True, stdout=subprocess.PIPE).stdout


def text(data):
    return data.decode("utf-8", "surrogateescape")


def tree(rev):
    """path -> blob sha"""
    out = text(git("ls-tree", "-r", "-z", "--full-tree", rev))
    lines = (line.split("\t", 1) for line in out.split("\0") if line)
    return {path: meta.split()[2] for meta, path in lines}


def read(files, path):
    if path not in files:
        return ""
    return text(git("cat-file", "blob", files[path]))


def digest(value):
    return hashlib.sha256(value.encode("utf-8", "surrogateescape")).hexdigest()


def finding(brake, subject, mark, message):
    key = (brake, subject, mark)
    if any(f["key"] == key for f in findings):
        return
    findings.append({"key": key, "brake": brake, "subject": subject, "hash": mark,
                     "message": message, "reason": request["accepted"].get(key)})


def accepted(path):
    """brake<TAB>subject<TAB>hash<TAB>reason; a line without a reason accepts nothing."""
    with open(path, encoding="utf-8", errors="surrogateescape") as f:
        fields = (line.rstrip("\n").split("\t") for line in f if not line.startswith("#"))
        return {tuple(c[:3]): c[3].strip() for c in fields if len(c) == 4 and c[3].strip()}


def tags():
    with open(request["registry"], encoding="utf-8") as f:
        seen = [line.rstrip("\n").split("\t") for line in f if line.strip()]
    current = dict(request["current"])
    for name, obj in sorted(current.items()):
        if any(s[0] == name and s[1] != obj for s in seen):
            finding("etiqueta-reescrita", name, obj,
                    f"tag {name!r} now points to an object other than the recorded one")
    name = request["tag"]
    obj = current[name]
    first = min(int(s[3]) for s in seen if s[0] == name and s[1] == obj)
    age = (request["now"] - max(first, request["tag_date"])) / 3600
    minimum = request["quarantine_hours"]
    if minimum > 0 and age < minimum:
        finding("quarentena", name, obj,
                f"first seen {age:.1f} h ago; the quarantine asks for {minimum} h")


def licence(before, after):
    names = {p for p in (*before, *after)
             if "/" not in p and re.match(r"(?i)(licen[cs]e|copying)", p)}
    for p in sorted(names):
        if before.get(p) != after.get(p):
            finding("licenca", p, after.get(p, "removed"), f"{p!r} changed")


def renames(product):
    """The path rules the step applies (manifest.json), so both see the same migration names."""
    spec = read(product, "scripts/upstream/manifest.json")
    rules = [(re.compile(r["find"]), r["put"]) for r in json.loads(spec)["paths"]] if spec else []

    def rename(path):
        for find, put in rules:
            path = find.sub(put, path)
        return path
    return rename


def migrations(before, after, product):
    def keys(path):
        m = re.match(r"(\d{14})_(\d+)_", path[len(MIGRATIONS):])
        return [("timestamp", m.group(1)), ("number", m.group(2))] if m else []

    every = lambda files: {p for p in files if p.startswith(MIGRATIONS) and p.endswith(".sql")}
    new = every(after) - every(before) - every(product)
    owners = {}
    for path in every(product) | new:
        for key in keys(path):
            owners.setdefault(key, set()).add(path)
    for path in sorted(new):
        for kind, value in keys(path):
            others = owners[(kind, value)] - {path}
            # A rename (the old file is gone from the result) is not a repetition.
            if request["phase"] == "post":
                others &= set(after)
            if others:
                finding("migracao-repetida", value, after[path],
                        f"migration {kind} {value} repeated: {path!r} and {sorted(others)[0]!r}")


def code_without_comments(source):
    no_blocks = re.sub(r"^\s*/\*.*?\*/", "", source, flags=re.S | re.M)
    lines = (line.strip() for line in no_blocks.split("\n"))
    return [line for line in lines if line and not line.startswith("//")]


def public_expressions(source):
    out = []
    for line in code_without_comments(source):
        m = re.match(r"^/(.+)/[a-z]*,?\s*(//.*)?$", line)
        if m:
            try:
                out.append(re.compile(m.group(1)))
            except re.error:
                finding("rota-publica", line, digest(line), "public expression that cannot be evaluated")
    return out


def urls_of(path):
    m = re.match(r"^(?:src/)?app/(?:(.*)/)?(?:route|page)\.[jt]sx?$", path)
    if not m:
        return []
    parts = [p for p in (m.group(1) or "").split("/") if p and not re.match(r"^[(@]", p)]
    samples = ("a" * 40, "00000000-0000-4000-8000-000000000000", "123", "abc")
    return ["/" + "/".join(s if p.startswith("[") else p for p in parts) for s in samples]


def routes(before, after, product):
    source = read(after, PUBLIC_PATHS)
    known = set(code_without_comments(read(before, PUBLIC_PATHS)))
    known |= set(code_without_comments(read(product, PUBLIC_PATHS)))
    if PUBLIC_PATHS in before and PUBLIC_PATHS not in after:
        finding("rota-publica", PUBLIC_PATHS, "removed", "the list of public routes is gone")
    for line in code_without_comments(source):
        # Closing lines ("];", "}") open no access.
        if line not in known and re.search(r"[A-Za-z0-9]", line):
            finding("rota-publica", line, digest(line), f"new line in {PUBLIC_PATHS}: {line!r}")
    public = public_expressions(source)
    for path in sorted(set(after) - set(before) - set(product)):
        if any(r.search(u) for u in urls_of(path) for r in public):
            finding("rota-publica", path, after[path], f"new public route: {path!r}")

    def matcher(files):
        m = re.search(r"export const config\b.*?\n};?", read(files, "proxy.ts"), re.S)
        return code_without_comments(m.group(0)) if m else []

    new = matcher(after)
    if new != matcher(before) and new != matcher(product):
        finding("rota-publica", "proxy.ts", after.get("proxy.ts", "removed"),
                "the matcher of proxy.ts changed")


def packages(source):
    """(name@version) -> integrity, from the packages section of a pnpm-lock v9."""
    out, inside, current = {}, False, None
    for line in source.split("\n"):
        if line and not line[0].isspace():
            inside = line == "packages:"
        elif inside and re.match(r"^  \S.*:\s*$", line):
            current = line.strip()[:-1].strip("'\"")
            out[current] = ""
        elif inside and current and line.startswith("    resolution:"):
            m = re.search(r"integrity: ([^,}\s]+)", line)
            out[current] = m.group(1) if m else "no-integrity:" + digest(line)
    return out


def has_script(key):
    """None when it has none; the reason when it has one or when that cannot be known."""
    name, _, version = key.rpartition("@")
    if not (NPM_NAME.match(name) and NPM_VERSION.match(version)):
        return "comes from outside the npm registry, cannot be checked"
    base = request["npm_registry"].rstrip("/")
    if urllib.parse.urlparse(base).scheme not in ("https", "file"):
        return "invalid registo_npm, cannot be checked"
    try:
        with urllib.request.urlopen(f"{base}/{name}/{version}", timeout=20) as r:
            meta = json.load(r)
        names = [k for k in LIFECYCLE[:3] if k in (meta.get("scripts") or {})]
        if names or meta.get("hasInstallScript") or meta.get("gypfile"):
            return "has an install script " + ",".join(names)
        return None
    except Exception as error:  # fails closed: no answer does not pass
        return f"cannot be checked at the registry ({type(error).__name__})"


def install_scripts(before, after, product):
    new = {}
    for path in sorted(set(after)):
        name = path.rsplit("/", 1)[-1]
        if after[path] in (before.get(path), product.get(path)):
            continue
        if name == "pnpm-lock.yaml":
            known = {**packages(read(before, path)), **packages(read(product, path))}
            new.update({k: v for k, v in packages(read(after, path)).items()
                        if known.get(k) != v})
        elif name in ("package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"):
            finding("script-de-instalacao", path, after[path],
                    f"lock file that cannot be read: {path!r}")
        elif name in (".npmrc", ".pnpmfile.cjs", "pnpm-workspace.yaml", "binding.gyp"):
            finding("script-de-instalacao", path, after[path],
                    f"{path!r} changes what runs on install")
        elif name == "package.json":
            def lifecycle(files):
                try:
                    scripts = json.loads(read(files, path) or "{}").get("scripts") or {}
                    return {k: scripts[k] for k in LIFECYCLE if k in scripts}
                except (ValueError, AttributeError, TypeError):
                    return {"unreadable": files.get(path)}
            for k, v in lifecycle(after).items():
                if v not in (lifecycle(before).get(k), lifecycle(product).get(k)):
                    finding("script-de-instalacao", f"{path}#{k}", digest(str(v)),
                            f"new {k!r} script in {path!r}")
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        for key, reason in zip(sorted(new), pool.map(has_script, sorted(new))):
            if reason:
                finding("script-de-instalacao", key, new[key], f"{key!r}: {reason}")


def addresses(before, after):
    patterns = [re.compile(p, re.I) for p in request["addresses"]]
    count = lambda s: sum(len(p.findall(s)) for p in patterns)
    for path in sorted(after):
        if after[path] == before.get(path) or path.startswith(".atualizacao/"):
            continue
        new = count(read(after, path)) + count(path)
        if new and new > count(read(before, path)) + (count(path) if path in before else 0):
            finding("endereco-da-origem", path, after[path], f"origin address in {path!r}")


def main():
    phase, request_file = sys.argv[1], sys.argv[2]
    with open(request_file, encoding="utf-8") as f:
        request.update(json.load(f), phase=phase)
    request["accepted"] = accepted(request["accepted_file"])
    product = tree(request["product"])
    if phase == "pre":
        tags()
        rename = renames(product)
        base, target = tree(request["origin_base"]), tree(request["target"])
        licence(base, target)
        pairs = [(base, target)]
        if request["hashes"]:
            pairs = [(tree(h + "^1"), tree(h)) for h in request["hashes"]]
        for before, after in pairs:
            licence(before, after)
            migrations(*({rename(p): sha for p, sha in files.items()} for files in (before, after)), product)
            routes(before, after, product)
            install_scripts(before, after, product)
    else:
        result = tree(request["result"])
        licence(product, result)
        migrations(product, result, product)
        routes(product, result, product)
        install_scripts(product, result, product)
        addresses(product, result)

    findings.sort(key=lambda f: CODES[f["brake"]])
    # Names that come from the origin: no control characters and no closing of blocks in the report.
    clean = lambda s: "".join(c if c.isprintable() and c != "`" else repr(c)[1:-1] for c in s)
    with open(request["report"], "a", encoding="utf-8") as out:
        out.write(f"\n## Brakes {'before' if phase == 'pre' else 'after'} the step\n\n")
        if not findings:
            out.write("None fired.\n")
        for f in findings:
            state = f"ACCEPTED ({clean(f['reason'])})" if f["reason"] else "STOPPED"
            out.write(f"- **{f['brake']}** [{CODES[f['brake']]}] {state}: {clean(f['message'])}\n")
            if not f["reason"] and not re.search(r"[\t\n]", f["subject"]):
                out.write("  Line for `.atualizacao/aceites.tsv` (TAB separated, the reason is missing):\n\n"
                          f"      {f['brake']}\t{f['subject']}\t{f['hash']}\t\n\n")
    stopped = [f for f in findings if not f["reason"]]
    for f in stopped:
        print(f"BRAKE {f['brake']}: {clean(f['message'])}", file=sys.stderr)
    return CODES[stopped[0]["brake"]] if stopped else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # any failure of the analysis stops the update
        print(f"ERROR in the brakes: {type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(2)
