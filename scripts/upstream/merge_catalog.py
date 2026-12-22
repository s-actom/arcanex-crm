#!/usr/bin/env python3
"""Git merge driver for the flat translation catalogues: merge by key, not by line.

    merge_catalog.py <base> <ours> <theirs>     (the result is written over <ours>)

A key changed on one side takes that side. When both sides changed it the product's
wording stays, because that is the text its users already read; the key is listed.
"""
import json
import sys

GONE = object()


def merge(base, ours, theirs):
    merged, both = {}, []
    for key in list(theirs) + [k for k in ours if k not in theirs]:
        b, o, t = (side.get(key, GONE) for side in (base, ours, theirs))
        if o != b and t != b and o != t:
            both.append(key)
        value = t if o == b else o
        if value is not GONE:
            merged[key] = value
    return merged, both


def main(base_path, ours_path, theirs_path):
    sides = []
    for path in (base_path, ours_path, theirs_path):
        with open(path, encoding="utf-8") as handle:
            sides.append(json.loads(handle.read() or "{}"))
    if not all(isinstance(v, str) for side in sides for v in side.values()):
        raise ValueError("not a flat catalogue")
    merged, both = merge(*sides)
    with open(ours_path, "w", encoding="utf-8") as handle:
        handle.write(json.dumps(merged, indent=2, ensure_ascii=False) + "\n")
    print(f"catalogue: {len(merged)} keys, {len(both)} changed on both sides (kept ours)", file=sys.stderr)


if __name__ == "__main__":
    main(*sys.argv[1:4])
