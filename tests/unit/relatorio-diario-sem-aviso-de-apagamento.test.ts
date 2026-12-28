/** The daily report is read by managers and built with the service role. */
import { describe, expect, it } from "vitest";

import { montarOperacaoDoDia } from "@/lib/operacao/operacao-do-dia";
import { lerConfiguracao } from "@/lib/operacao/regras";

describe("daily operations report", () => {
  it("leaves LGPD notices out of the open notices", async () => {
    const filtros: string[] = [];
    const tabela = (nome: string) => {
      const q: Record<string, unknown> = {};
      const passa = new Proxy(q, {
        get: (_t, m: string) => {
          if (m === "then") return (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r);
          return (...args: unknown[]) => {
            if (nome === "agent_inbox_items" && m === "or") filtros.push(String(args[0]));
            return passa;
          };
        },
      });
      return passa;
    };
    const db = {
      from: tabela,
      rpc: () => {
        const q: unknown = new Proxy({}, {
          get: (_t, m) =>
            m === "then"
              ? (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r)
              : () => q,
        });
        return q;
      },
    };
    const agora = new Date("2026-03-10T12:00:00Z");

    await montarOperacaoDoDia({
      db: db as never,
      admin: db as never,
      userId: null,
      orgId: "o1",
      dia: "2026-03-10",
      fuso: "UTC",
      config: lerConfiguracao({}),
      agora,
    });

    // The session read carries the filter; the other two reads are the window mark and the recipient rule.
    expect(filtros).toContain("ref_kind.is.null,ref_kind.not.in.(lgpd_request,lgpd_apagamento,money_repair)");
  });
});
