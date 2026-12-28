/**
 * A service that holds the address of the database has to stop while a restore or an update changes
 * it, and be created again with the .env of now. One that the kit forgets goes on writing in the
 * database of before, with nothing on the screen: the voice agent did, and its calls were lost.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/** The services that get the address of the database: the whole .env, or one of its keys. */
function readers(compose: string): string[] {
  // No YAML parser is a dependency here. A service is a name at two spaces, up to the next one.
  const lines = compose.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#"));
  const found = new Set<string>();
  let section = "", service = "";
  for (const line of lines) {
    if (/^\S/.test(line)) [section, service] = [line.trim(), ""];
    if (section !== "services:") continue;
    service = /^ {2}([\w-]+):/.exec(line)?.[1] ?? service;
    if (service && /\benv_file:|SUPABASE_/.test(line)) found.add(service);
  }
  return [...found];
}

describe("the services that hold the address of the database", () => {
  const known = execFileSync("bash", ["-c", 'source selfhost-kit/_common.sh; printf %s "$SERVICOS_DO_BANCO"'], { encoding: "utf8" }).split(" ");
  // `docker-compose.yml` is for whoever writes code here: the kit never brings it up.
  const files = readdirSync(".").filter((f) => /^docker-compose\..+\.ya?ml$/.test(f));

  it("are all in the list the kit stops, records and creates again", () => {
    expect(files).toContain("docker-compose.prod.yml");
    const found = new Set(files.flatMap((f) => readers(readFileSync(f, "utf8"))));
    expect([...found]).toEqual(expect.arrayContaining(["app", "worker", "voice-agent"]));
    expect([...found].filter((s) => !known.includes(s))).toEqual([]);
  });

  it("a new one is seen, by the .env or by one key", () => {
    expect(readers("services:\n  a: { env_file: .env }\n  b: { environment: { SUPABASE_DB_URL: x } }\n  c: { environment: [NEXT_PUBLIC_SUPABASE_URL=x] }\n  d: { environment: { TZ: x } }\n")).toEqual(["a", "b", "c"]);
  });
});
