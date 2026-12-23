/** A suppression or doubt list that cannot be read, or comes back cut, is never read as empty. */
import { describe, expect, it } from "vitest";

import { hashesExcluidos } from "@/lib/campanhas/exclusoes";
import { contatosEmDuvida } from "@/lib/opt-out/revisao";

type Answer = { data: unknown; error: { message: string } | null; count?: number };

/** Every read of `table` answers what `answer` says for the page that starts at `from`. */
function admin(answer: (table: string, from: number) => Answer) {
  return {
    from: (table: string) => {
      let start = 0;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "in", "order"]) q[m] = () => q;
      q.range = (de: number) => ((start = de), q);
      q.then = (ok: (r: unknown) => unknown) => ok(answer(table, start));
      return q;
    },
  } as never;
}
const broken: Answer = { data: null, error: { message: "timeout" } };
/** One row per page and a total no number of pages reaches: the list is always cut. */
const cut = (row: (n: number) => unknown) => (from: number): Answer => ({
  data: [row(from)],
  error: null,
  count: 10_000_000,
});

describe("suppression list", () => {
  it("throws when it cannot be read", async () => {
    await expect(hashesExcluidos(admin(() => broken), "org")).rejects.toThrow("timeout");
  });

  it("throws when it comes back cut", async () => {
    const page = cut((n) => ({ contact_id: null, recipient_address_hash: `h${n}` }));
    await expect(hashesExcluidos(admin((_t, from) => page(from)), "org")).rejects.toThrow("lista incompleta");
  });
});

describe("possible opt-outs waiting for a person", () => {
  it("throws when the conversations of the contacts come back cut", async () => {
    const page = cut((n) => ({ id: `c${n}`, contact_id: "ana" }));
    const base = admin((table, from) =>
      table === "conversations" ? page(from) : { data: [{ ref_id: "c0" }], error: null },
    );
    await expect(contatosEmDuvida(base, "org", ["ana"])).rejects.toThrow("opt_out_review_unreadable: truncated");
  });

  it("throws when the notices cannot be read", async () => {
    await expect(contatosEmDuvida(admin(() => broken), "org", ["ana"])).rejects.toThrow("opt_out_review_unreadable");
  });
});
