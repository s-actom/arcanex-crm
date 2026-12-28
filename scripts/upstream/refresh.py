#!/usr/bin/env python3
"""Rebuild, in the current directory, the tracked files that are computed from other files.

After a merge the extension catalogue and the translation stamps belong to neither side:
they must match the merged packages and the merged source document.
"""
import subprocess
from pathlib import Path

from normalize import derived

tracked = subprocess.run(["git", "ls-files", "-z", "--", "extensoes", "tests/fixtures/extensoes", "*.md"],
                         check=True, stdout=subprocess.PIPE).stdout.decode().split("\0")
# A link is skipped: a release must not be able to make this step write outside the tree.
files = {path: Path(path).read_bytes() for path in tracked
         if path and Path(path).is_file() and not Path(path).is_symlink()}
for path, data in derived(files).items():
    if data != files[path]:
        Path(path).write_bytes(data)
        print(path)
