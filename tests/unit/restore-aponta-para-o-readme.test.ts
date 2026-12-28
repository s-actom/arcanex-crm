/** What `restore.sh` tells somebody to read has to be there, with the lines of the .env that lead to another project. */
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

it("restore.sh names a section of the kit's README that says how to restore into another project", () => {
  const named = [...readFileSync("selfhost-kit/restore.sh", "utf8").matchAll(/Veja \\"([^"\\]+)\\" em selfhost-kit\/README\.md/g)].map((m) => m[1]!);
  expect(named).toHaveLength(1);
  const section = readFileSync("selfhost-kit/README.md", "utf8").split(/^## /m).find((s) => s.startsWith(`${named[0]}\n`));
  expect(section, named[0]).toBeDefined();
  const another = section!.split("\n\n").find((p) => p.startsWith("**Into another Supabase project.**"));
  for (const line of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL"]) expect(another).toContain(`\`${line}\``);
});
