/**
 * S02 / N1: a broadcast on a topic without `private` is open to anyone holding the anon key.
 *
 * `alerts-platform`, `tenant-agents-<org>` and `tenant-health-<org>` had listeners and no publisher;
 * `org:<org>:queue` had a publisher, with a conversation id and a handoff reason, and no listener.
 * All four were removed. A new one needs `realtime.messages` policies, which this product does not ship.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const arquivos = ["app", "lib", "hooks", "components", "workers"].flatMap((raiz) =>
  (readdirSync(raiz, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => join(raiz, f)),
);

describe("canais broadcast sem dono", () => {
  it("no source file names any of the four removed topics", () => {
    const topicos = /alerts-platform|tenant-agents-|tenant-health-|[`"']org:\$\{[^}]+\}:queue/;
    expect(arquivos.length).toBeGreaterThan(1000);
    expect(arquivos.filter((f) => topicos.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});
