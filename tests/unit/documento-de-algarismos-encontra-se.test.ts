/**
 * E08. A document made only of digits is stored through `hashDoDocumento`, so
 * the search has to look for that same key whatever its length.
 */
import { describe, expect, it } from "vitest";

import { listContactsHandler } from "@/app/api/v1/contacts/_handler";
import { hashDoDocumento } from "@/lib/contacts/cpf";

async function filtroDaBusca(termo: string): Promise<string> {
  const filtros: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chain: any = {
    select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
    contains: () => chain, is: () => chain,
    or: (expr: string) => (filtros.push(expr), chain),
    then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res),
  };
  await listContactsHandler(
    { from: () => chain } as never,
    { organization_id: "11111111-1111-4111-8111-111111111111", actor: { type: "user", id: "u" }, requestId: "r" },
    { search: termo, limit: 20 },
  );
  return filtros.at(-1) ?? ""; // the listing query is the last one
}

describe("digits-only document search", () => {
  it.each(["12345678", "123456789012", "12.345.678"])("looks %s up by the stored key", async (termo) => {
    expect(await filtroDaBusca(termo)).toContain(`cpf_hash.eq.${hashDoDocumento(termo)}`);
  });
});
