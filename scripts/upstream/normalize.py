#!/usr/bin/env python3
"""Turn one origin release into the vendor tree this product merges from.

    normalize.py <repo> <commit> [--expect <counts.json>]

Reads git objects only: it never checks out or runs origin code. It prunes what
this product does not carry, renames paths, applies the rules of manifest.json
and prints the id of the resulting tree. Same commit and manifest, same tree.

Exit: 0 clean | 3 a person must look (`subject<TAB>reason` lines on stderr) |
1 the counts recorded for this commit and this tool no longer match | 2 error.

The origin brand never appears literally here or in the manifest: patterns use a
character class, and the account and names are read from the origin tree itself.
"""
import argparse
import hashlib
import json
import os
import posixpath
import re
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
COUNTS_PATH = "scripts/upstream/counts.json"
# The published catalogue and the captures of it that the contract tests read.
CATALOGS = re.compile(r"(extensoes/catalogo|tests/fixtures/extensoes/catalogo-[^/]+)\.json")
PACKAGES_DIR = "extensoes/pacotes/"
STAMP = re.compile(r"\A<!-- traduzido-de: (\S+)@[0-9a-f]{12} -->")
MD_LINK = re.compile(r"\[([^\]\n]*)\]\((?!https?:|#|mailto:)([^)#\s]+)(#[^)\s]*)?\)")
MD_CODE_PATH = re.compile(r"`([\w.][\w./@+-]*/[\w./@+-]*\.\w+)`")
CREDIT = re.compile(r"(?<![\w./`-])@([A-Za-z][A-Za-z0-9-]{2,38})")


class Repo:
    def __init__(self, path):
        self.path = str(path)

    def git(self, *args, data=None, env=None):
        done = subprocess.run(["git", "-C", self.path, *args], input=data, check=True,
                              stdout=subprocess.PIPE, env={**os.environ, **(env or {})})
        return done.stdout

    def tree(self, rev):
        """path -> (mode, blob id)"""
        out = self.git("ls-tree", "-r", "-z", "--full-tree", rev).decode("utf-8", "surrogateescape")
        entries = (line.split("\t", 1) for line in out.split("\0") if line)
        return {path: (meta.split()[0], meta.split()[2]) for meta, path in entries}

    def blobs(self, ids):
        out = self.git("cat-file", "--batch", data=("\n".join(sorted(ids)) + "\n").encode())
        found, at = {}, 0
        while at < len(out):
            end = out.index(b"\n", at)
            sha, _, size = out[at:end].decode().split()
            found[sha] = out[end + 1:end + 1 + int(size)]
            at = end + 2 + int(size)
        return found

    def write_tree(self, files, tmp):
        """files: path -> (mode, blob id or new bytes)"""
        new = sorted({body for _, body in files.values() if isinstance(body, bytes)})
        marks = Path(tmp, "marks")
        stream = b"".join(b"blob\nmark :%d\ndata %d\n%s\n" % (n, len(b), b) for n, b in enumerate(new, 1))
        self.git("fast-import", "--quiet", f"--export-marks={marks}", data=stream)
        ids = dict(line.split() for line in marks.read_text().splitlines())
        id_of = {body: ids[f":{n}"] for n, body in enumerate(new, 1)}
        index = b"".join(
            f"{mode} {id_of[body] if isinstance(body, bytes) else body}\t{path}\0".encode("utf-8", "surrogateescape")
            for path, (mode, body) in sorted(files.items()))
        env = {"GIT_INDEX_FILE": str(Path(tmp, "index"))}
        self.git("update-index", "-z", "--index-info", data=index, env=env)
        return self.git("write-tree", env=env).decode().strip()


def tokens(origin_text, manifest):
    """Account, handles and names, read from the origin tree so they are never written here."""
    names = manifest["tokens"]
    account = re.search(names["account"]["find"], origin_text(names["account"]["path"])).group(1)
    people = json.loads(origin_text(names["people"]["path"]))["contributors"]
    owner = next(p["name"] for p in people if p["login"].lower() == account.lower())
    first, last = owner.split()[0], owner.split()[-1]
    plain = "".join(c for c in unicodedata.normalize("NFD", first + last) if not unicodedata.combining(c))
    credited = set(CREDIT.findall(origin_text(names["credits"]["path"]))) - set(names["credits"]["not_people"])
    handles = sorted({p["login"] for p in people} | credited, key=lambda h: (-len(h), h))
    return {"ACCOUNT": re.escape(account), "FIRST": re.escape(first), "LAST": re.escape(last),
            "UNIX": re.escape(plain.lower()), "HANDLES": "|".join(map(re.escape, handles)),
            "NAMES": "|".join(re.escape(p["name"]) for p in people if " " in p["name"].strip())}


def fill(pattern, known):
    for name, value in known.items():
        pattern = pattern.replace("{" + name + "}", value)
    return re.compile(pattern, re.M)


def anchors(spec, known):
    """Lowercase literals: a text with none of them cannot match, so the slow pattern is skipped."""
    return [re.sub(r"\\(.)", r"\1", known[n[1:-1]]).lower() if n[0] == "{" else n for n in spec["needs"]]


class Rule:
    def __init__(self, spec, known):
        self.id, self.put, self.fixed = spec["id"], spec["put"], spec.get("fixed", False)
        self.find, self.needs = fill(spec["find"], known), anchors(spec, known)
        self.only = re.compile(spec["only"]) if "only" in spec else None
        self.skip = re.compile(spec["not"]) if "not" in spec else None

    def applies(self, path, lowered):
        if not any(n in lowered for n in self.needs):
            return False
        return (not self.only or self.only.search(path)) and not (self.skip and self.skip.search(path))


def is_text(data):
    return b"\0" not in data[:8000]


def decode(data):
    return data.decode("utf-8", "surrogateescape")


def encode(text):
    return text.encode("utf-8", "surrogateescape")


class Unmapped:
    """Origin addresses the manifest does not know. They pass through untouched and end up as residue:
    a general brand rule would turn them into an address nobody has checked."""

    def __init__(self, spec, known):
        self.find, self.known = fill(spec["find"], known), fill(spec["known"], known)
        self.needs = anchors(spec, known)

    def hide(self, text, lowered):
        held = []
        if "\0" in text or not any(n in lowered for n in self.needs):
            return text, held

        def swap(m):
            if self.known.fullmatch(m.group(0)):
                return m.group(0)
            held.append(m.group(0))
            return f"\0{len(held) - 1}\0"

        return self.find.sub(swap, text), held

    @staticmethod
    def show(text, held):
        return re.sub("\0(\\d+)\0", lambda m: held[int(m.group(1))], text) if held else text


def unlink_pruned(path, text, exists, pruned):
    """A link or code path to a file this product does not carry becomes plain text."""
    count = 0

    def gone(target):
        near = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
        return not exists(near) and (pruned(near) or pruned(posixpath.normpath(target)))

    def link(m):
        nonlocal count
        if not gone(m.group(2)):
            return m.group(0)
        count += 1
        return m.group(1).replace("`", "")

    def code(m):
        nonlocal count
        if exists(m.group(1)) or not gone(m.group(1)):
            return m.group(0)
        count += 1
        return m.group(1)

    return MD_CODE_PATH.sub(code, MD_LINK.sub(link, text)), count


def derived(files):
    """path -> new bytes, for the files that are computed from other files."""
    made = {path: refresh_catalog(path, files) for path in files if CATALOGS.fullmatch(path)}
    for path, data in files.items():
        stamp = STAMP.match(decode(data[:200])) if path.endswith(".md") else None
        if stamp and stamp.group(1) in files:
            digest = translation_stamp(decode(files[stamp.group(1)]))
            line = f"<!-- traduzido-de: {stamp.group(1)}@{digest} -->"
            made[path] = encode(STAMP.sub(line, decode(data), count=1))
    return made


def refresh_catalog(path, files):
    """An extension catalogue pins the bytes of each package."""
    catalog = json.loads(files[path])
    packages = {}
    for path, data in files.items():
        if path.startswith(PACKAGES_DIR) and path.endswith(".json"):
            made = json.loads(data)
            packages[(made["publisher"], made["name"], made["version"])] = data
    for entry in catalog["entries"]:
        data = packages.get((entry["publisher"], entry["name"], entry["version"]))
        if data is not None:
            entry["sha256"], entry["byte_length"] = hashlib.sha256(data).hexdigest(), len(data)
    return encode(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n")


def translation_stamp(text):
    """Same digest as scripts/selar-traducao.selo.ts."""
    lines = (line.rstrip(" \t") for line in re.sub(r"\r\n?", "\n", text).split("\n"))
    return hashlib.sha256(encode(re.sub(r"\n+\Z", "\n", "\n".join(lines)))).hexdigest()[:12]


def normalize(repo, commit, manifest):
    source = repo.tree(commit)
    body = repo.blobs({sha for mode, sha in source.values() if mode != "160000"})

    def origin_text(pattern):
        return decode(body[next(sha for p, (_, sha) in sorted(source.items()) if re.search(pattern, p))])

    known = tokens(origin_text, manifest)
    renames = [(re.compile(r["find"]), r["put"]) for r in manifest["paths"]]
    rules = [Rule(spec, known) for spec in manifest["rules"]]
    unmapped = Unmapped(manifest["addresses"], known)
    verbatim = re.compile("|".join(manifest["verbatim"]))
    restricted = [(re.compile(r["path"]), set(r["rules"])) for r in manifest["restricted"]]
    prune = re.compile("|".join(manifest["prune"]))
    owned = set(manifest["owned"])

    def rename(path):
        for find, put in renames:
            path = find.sub(put, path)
        return path

    kept = {p: v for p, v in source.items()
            if not prune.search(p) and rename(p) not in owned}
    target = {rename(p): (mode, sha) for p, (mode, sha) in kept.items()}
    if len(target) != len(kept):
        raise ValueError("two origin paths were renamed to the same path")
    folders = {posixpath.dirname(p) for p in target} | owned
    folders |= {"/".join(f.split("/")[:n]) for f in folders for n in range(1, f.count("/") + 1)}
    dropped = {rename(p) for p in source if p not in kept}
    dropped |= {"/".join(p.split("/")[:n]) for p in dropped for n in range(1, p.count("/") + 1)}
    dropped -= owned

    def exists(path):
        return path.rstrip("/") in target or path.rstrip("/") in folders

    counts = {rule.id: 0 for rule in rules}
    counts["unlink-pruned"] = counts["unchain-pruned"] = 0
    files = {}
    for path, (mode, sha) in target.items():
        data = body.get(sha)
        if data is None or not is_text(data):
            files[path] = (mode, sha)
            continue
        text = before = decode(data)
        if not verbatim.search(path):
            lowered = text.lower()
            allowed = next((ids for find, ids in restricted if find.search(path)), None)
            if path == "package.json":
                # Before the rules: `prune` speaks of origin paths.
                text, n = unchain_pruned(text, prune.search)
                counts["unchain-pruned"] += n
                lowered = text.lower()
            text, held = unmapped.hide(text, lowered)
            for rule in rules:
                if rule.applies(path, lowered) and (allowed is None or rule.id in allowed):
                    text, n = rule.find.subn(rule.put, text)
                    counts[rule.id] += n
            text = unmapped.show(text, held)
            if path.endswith(".md"):
                text, n = unlink_pruned(path, text, exists, lambda p: p.rstrip("/") in dropped)
                counts["unlink-pruned"] += n
        files[path] = (mode, sha) if text == before else (mode, encode(text))

    readable = {p: b if isinstance(b, bytes) else body.get(b, b"") for p, (_, b) in files.items()}
    for path, data in derived(readable).items():
        files[path] = (files[path][0], data)
    residue = find_residue(readable, manifest["residue"], known) + find_orphans(readable, dropped)
    owned_here = {rename(p): sha for p, (_, sha) in source.items() if rename(p) in owned}
    return files, counts, residue, owned_here


def find_residue(files, spec, known):
    find, needs = fill(spec["find"], known), anchors(spec, known)
    allow = [(re.compile(a["path"]), fill(a["line"], known)) for a in spec["allow"]]
    left = []
    for path, data in sorted(files.items()):
        text = path + "\n" + (decode(data) if is_text(data) else "")
        lowered = text.lower()
        if not any(n in lowered for n in needs):
            continue
        for number, line in enumerate(text.split("\n")):
            if find.search(line) and not any(p.search(path) and l.search(line) for p, l in allow):
                left.append((path, f"origin brand left on line {number}"))
    return left


CHAINED_TEST = re.compile(r' && bash ([\w./-]+\.sh)(?= &&|")')


def unchain_pruned(text, pruned):
    """A script that names a test this product does not carry would stop at it. Returns (text, how many)."""
    dropped = [m.group(0) for m in CHAINED_TEST.finditer(text) if pruned(m.group(1))]
    for step in dropped:
        text = text.replace(step, "", 1)
    return text, len(dropped)


IMPORT = re.compile(r"""\b(?:from|import|require)\b[\s(]*["']((?:@|\.\.?)/[^"'\n]+)["']""")


def find_orphans(files, dropped):
    """Code that imports a file the product does not carry: it would not build."""
    left = []
    for path, data in sorted(files.items()):
        if not re.search(r"\.[cm]?[jt]sx?$", path):
            continue
        for name in IMPORT.findall(decode(data)):
            goal = name[2:] if name[0] == "@" else posixpath.normpath(posixpath.join(posixpath.dirname(path), name))
            if any(goal + end in dropped for end in ("", ".ts", ".tsx", ".js", ".mjs", ".json")):
                left.append((path, f"imports {name}, which the manifest prunes"))
    return left


def compare(now, before, rules):
    """(differences from the record of this same commit and tool, things a person must look at)"""
    new, old = now["rules"], before["rules"]
    if (now["commit"], now["tool"]) == (before["commit"], before["tool"]):
        return [(r, f"recorded {old.get(r)} matches, found {new.get(r)}")
                for r in sorted(old.keys() | new.keys()) if old.get(r) != new.get(r)], []
    fixed = {r["id"] for r in rules if r.get("fixed")}
    return [], [(f"rule {r}", f"used to match {old[r]} times, now {n}") for r, n in sorted(new.items())
                if old.get(r) and (n == 0 or r in fixed and n != old[r])]


def main():
    ask = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ask.add_argument("repo")
    ask.add_argument("commit")
    ask.add_argument("--expect", help="counts.json of the release already adopted")
    args = ask.parse_args()

    raw = (HERE / "manifest.json").read_bytes()
    manifest, repo = json.loads(raw), Repo(args.repo)
    commit = repo.git("rev-parse", "--verify", args.commit + "^{commit}").decode().strip()
    files, counts, residue, owned = normalize(repo, commit, manifest)
    tool = hashlib.sha256(raw + Path(__file__).read_bytes()).hexdigest()
    record = {"commit": commit, "files": len(files), "owned": owned, "rules": counts, "tool": tool}
    before = json.loads(Path(args.expect).read_text(encoding="utf-8")) if args.expect else record
    mismatch, review = compare(record, before, manifest["rules"])
    review += residue
    files[COUNTS_PATH] = ("100644", encode(json.dumps(record, indent=2, sort_keys=True) + "\n"))
    with tempfile.TemporaryDirectory() as tmp:
        print(repo.write_tree(files, tmp))
    for subject, reason in mismatch + review:
        print(f"{subject}\t{reason}".encode("ascii", "backslashreplace").decode(), file=sys.stderr)
    return 1 if mismatch else 3 if review else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (subprocess.CalledProcessError, ValueError, KeyError, OSError, StopIteration, AttributeError) as error:
        print(f"normalize.py: {type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(2)
