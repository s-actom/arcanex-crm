import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A workflow that can write packages, and every local action it uses, runs third-party
 * code with that token. A tag like `@v4` can be moved by its owner; a commit SHA cannot.
 * `actions/*` belongs to the runner's owner and stays on tags.
 */
const read = (file: string): string => readFileSync(join(process.cwd(), file), "utf8");

function uses(yml: string): string[] {
  return [...yml.matchAll(/^\s*(?:-\s+)?uses:\s*(.+?)\s*$/gm)].map((match) => match[1]!);
}

const unpinned = (refs: string[]): string[] =>
  refs.filter(
    (ref) =>
      !ref.startsWith("./") &&
      !ref.startsWith("actions/") &&
      !/^[^@\s]+@[0-9a-f]{40} +# v\d+\.\d+\.\d+$/.test(ref),
  );

const publishers = readdirSync(".github/workflows")
  .map((name) => `.github/workflows/${name}`)
  .filter((file) => /^\s+packages:\s*write\s*$/m.test(read(file)));

const files = [
  ...publishers,
  ...publishers.flatMap((file) =>
    uses(read(file))
      .filter((ref) => ref.startsWith("./.github/actions/"))
      .map((ref) => `${ref.slice(2)}/action.yml`),
  ),
];

describe("third-party actions in publishing workflows are pinned by SHA", () => {
  it("finds the publishers and the local action they use", () => {
    expect(publishers).toContain(".github/workflows/publish-image.yml");
    expect(files).toContain(".github/actions/buildx-pelo-espelho/action.yml");
  });

  it("tells a moving tag from a pinned SHA", () => {
    const pinned = `docker/login-action@${"a".repeat(40)} # v4.8.0`;
    expect(unpinned(["docker/login-action@v4", pinned, "actions/checkout@v7", "./x"])).toEqual([
      "docker/login-action@v4",
    ]);
  });

  it.each([...new Set(files)])("%s", (file) => {
    expect(unpinned(uses(read(file)))).toEqual([]);
  });
});
