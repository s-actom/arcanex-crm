import { describe, expect, it } from "vitest";

import { codigoDoPaisDaImportacao } from "@/lib/legal/perfil-do-pais";
import { processCompaniesPeopleImport } from "@/lib/crm-b2b/import-process";

/** Without the company's country a number would be completed as Brazilian: stop instead. */
function banco(error: { message: string } | null) {
  const escritas: { tabela: string; linha: Record<string, unknown> }[] = [];
  const from = (tabela: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) q[m] = () => q;
    q.update = (linha: Record<string, unknown>) => (escritas.push({ tabela, linha }), q);
    q.insert = q.update;
    q.maybeSingle = async () => ({ data: error ? null : { country: "PT" }, error });
    q.then = (ok: (r: unknown) => unknown) => ok({ data: [], error: null });
    return q;
  };
  return { admin: { from } as never, escritas };
}

describe("unreadable country", () => {
  it("stops the import before any row and marks the batch failed", async () => {
    const { admin, escritas } = banco({ message: "timeout" });
    await expect(
      processCompaniesPeopleImport(admin, {
        organizationId: "o",
        batchId: "b",
        userId: "u",
        sheet: { headers: ["phone"], rows: [["912345678"]] },
        mapping: {},
      } as never),
    ).rejects.toThrow("country_unreadable");
    expect(escritas.map((e) => e.tabela)).toEqual(["import_batches", "import_batches"]);
    expect(escritas[1]!.linha.status).toBe("failed");
  });

  it("the other importers read it the same way", async () => {
    await expect(codigoDoPaisDaImportacao(banco({ message: "timeout" }).admin, "o")).rejects.toThrow("country_unreadable");
    expect(await codigoDoPaisDaImportacao(banco(null).admin, "o")).toBe("PT");
  });
});
