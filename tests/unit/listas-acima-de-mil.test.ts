/**
 * PostgREST answers at most 1000 rows per request and the gateway refuses a URL above
 * 8192 bytes. Neither limit may decide who receives an automated or campaign send.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { contatosExcluidos, hashDoEndereco, hashesExcluidos } from "@/lib/campanhas/exclusoes";
import { contatosEmDuvida, temDuvidaDeSaidaAberta } from "@/lib/opt-out/revisao";

type Linha = Record<string, unknown>;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A fake PostgREST with the two real limits: 1000 rows per answer, 8192 bytes of URL. */
function banco(tabelas: Record<string, Linha[]>): SupabaseClient {
  return {
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      let bytesDaUrl = 0;
      let faixa: [number, number] | null = null;
      const q = {
        select: () => q,
        order: () => q,
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
        neq: (c: string, v: unknown) => (filtros.push((l) => l[c] !== v), q),
        in: (c: string, v: string[]) => {
          bytesDaUrl += v.join(",").length;
          filtros.push((l) => v.includes(l[c] as string));
          return q;
        },
        range: (de: number, ate: number) => ((faixa = [de, ate]), q),
        then(resolve: (r: unknown) => unknown) {
          if (bytesDaUrl > 8192) return resolve({ data: null, count: null, error: { message: "414" } });
          const todas = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
          const [de, ate] = faixa ?? [0, todas.length];
          return resolve({ data: todas.slice(de, ate + 1).slice(0, 1000), count: todas.length, error: null });
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

const ORG = uuid(1);

describe("more than 1000 open opt-out doubts", () => {
  const numeros = Array.from({ length: 1200 }, (_, i) => i + 1);
  const admin = banco({
    agent_inbox_items: numeros.map((n) => ({
      organization_id: ORG,
      ref_kind: "opt_out_review",
      ref_id: uuid(50_000 + n),
      status: "open",
    })),
    conversations: numeros.map((n) => ({
      id: uuid(50_000 + n),
      organization_id: ORG,
      contact_id: uuid(10_000 + n),
    })),
  });

  it("still holds the contact whose notice is past the first 1000", async () => {
    expect(await temDuvidaDeSaidaAberta(admin, ORG, uuid(11_200))).toBe(true);
    expect(await temDuvidaDeSaidaAberta(admin, ORG, uuid(10_001))).toBe(true);
    expect(await temDuvidaDeSaidaAberta(admin, ORG, uuid(99))).toBe(false);
  });

  it("answers a campaign batch of 1200 contacts", async () => {
    const todos = numeros.map((n) => uuid(10_000 + n));
    expect((await contatosEmDuvida(admin, ORG, todos)).size).toBe(1200);
  });
});

describe("more than 1000 suppressions", () => {
  const alvo = "+5511999990000";
  const lista = [
    ...Array.from({ length: 1500 }, (_, i) => ({
      organization_id: ORG,
      contact_id: null as string | null,
      recipient_address_hash: hashDoEndereco(`+551188${String(i).padStart(7, "0")}`),
    })),
    { organization_id: ORG, contact_id: uuid(7), recipient_address_hash: hashDoEndereco(alvo) },
  ];
  const admin = banco({ campaign_suppressions: lista, contacts: [], contact_phones: [] });

  it("sees the entry past the first 1000, by hash and by linked contact", async () => {
    expect((await hashesExcluidos(admin, ORG)).has(hashDoEndereco(alvo))).toBe(true);
    expect((await contatosExcluidos(admin, ORG, [uuid(7)])).has(uuid(7))).toBe(true);
  });
});
