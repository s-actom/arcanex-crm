/**
 * `ensure_encryption_key` (selfhost-kit/_common.sh) against the real schema: the two
 * keys reach the database exactly as they are in .env, and when the database refuses
 * them the operator is told without either key being shown.
 * That no key is an argument of a process is pinned in tests/shell/reset-password.test.sh.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sql } from "./gov-helpers";

const STORE = "store-key-with-'quote-and-\\backslash";
const CPF = "cpf+key/with=signs";

function seed(role = "postgres"): string {
  const dir = mkdtempSync(join(tmpdir(), "encryption-keys-"));
  try {
    writeFileSync(join(dir, ".env"), "");
    const run = spawnSync(
      "bash",
      [
        "-c",
        `KIT_DIR=selfhost-kit; source selfhost-kit/_common.sh; set -euo pipefail
         # Only the transport is replaced: same psql flags, against the test database.
         psql_run(){ docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d postgres -c 'set role ${role}' -v ON_ERROR_STOP=1 -f - "$@"; }
         ensure_encryption_key "$1"`,
        "kit",
        join(dir, ".env"),
      ],
      { env: { ...process.env, NUVEMSHOP_OAUTH_ENCRYPTION_KEY: STORE, CPF_ENCRYPTION_KEY: CPF }, encoding: "utf8" },
    );
    return `${run.status} ${run.stdout}${run.stderr}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const stored = (name: string) => sql(`select value from private.app_secrets where name = '${name}';`);

describe("ensure_encryption_key", () => {
  it("stores both keys as they are, and again over the ones already there", () => {
    sql("delete from private.app_secrets where name in ('nuvemshop_oauth_key', 'cpf_key');");
    for (let i = 0; i < 2; i++) {
      const said = seed();
      expect(said).toMatch(/^0 /);
      expect(said.match(/✓/g)).toHaveLength(2);
      expect([stored("nuvemshop_oauth_key"), stored("cpf_key")]).toEqual([STORE, CPF]);
    }
  });

  it("refused by the database: says so, and shows neither key", () => {
    const said = seed("anon");
    expect(said).not.toContain("✓");
    expect(said.match(/⚠/g)).toHaveLength(2);
    expect(said).not.toContain(STORE);
    expect(said).not.toContain(CPF);
  });
});
