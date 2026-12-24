import { describe, expect, it } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";

import { abrirDuvidaDeSaida, contatosEmDuvida, temDuvidaDeSaidaAberta } from "@/lib/opt-out/revisao";

/** A doubt is an open notice on a conversation; it holds sends until a person resolves it. */
function banco() {
  const linhas: Record<string, Record<string, unknown>[]> = {
    agent_inbox_items: [],
    conversations: [{ id: "conv-1", organization_id: "org", contact_id: "ana" }],
    organizations: [{ id: "org", locale: "pt-BR" }],
  };
  const from = (tabela: string) => {
    const filtros: ((l: Record<string, unknown>) => boolean)[] = [];
    let faixa: [number, number] = [0, Number.MAX_SAFE_INTEGER];
    const achadas = () => (linhas[tabela] ?? []).filter((l) => filtros.every((f) => f(l))).slice(...faixa);
    const q = {
      select: () => q,
      limit: () => q,
      order: () => q,
      range: (de: number, ate: number) => ((faixa = [de, ate + 1]), q),
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
      neq: (c: string, v: unknown) => (filtros.push((l) => l[c] !== v), q),
      in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
      maybeSingle: async () => ({ data: achadas()[0] ?? null, error: null }),
      insert: async (l: Record<string, unknown>) => (linhas[tabela]!.push({ status: "open", ...l }), { error: null }),
      then: (ok: (r: unknown) => unknown) => ok({ data: achadas(), error: null }),
    };
    return q;
  };
  return { admin: { from } as never, avisos: linhas.agent_inbox_items! };
}

describe("possible opt-out waiting for a person", () => {
  const entrada = { organizationId: "org", contactId: "ana", conversationId: "conv-1" };

  it("holds the contact once, and releases when the notice is resolved", async () => {
    const { admin, avisos } = banco();
    await abrirDuvidaDeSaida(admin, entrada);
    await abrirDuvidaDeSaida(admin, entrada);
    expect(avisos).toHaveLength(1);
    expect(await temDuvidaDeSaidaAberta(admin, "org", "ana")).toBe(true);
    expect(await temDuvidaDeSaidaAberta(admin, "org", "rui")).toBe(false);
    expect([...(await contatosEmDuvida(admin, "org", ["ana", "rui"]))]).toEqual(["ana"]);
    avisos[0]!.status = "resolved";
    expect(await temDuvidaDeSaidaAberta(admin, "org", "ana")).toBe(false);
  });
});

describe("sendMessageHandler while a doubt is open", () => {
  const conversa = { id: "conv-1", organization_id: "org", contact_id: "ana" };
  function admin() {
    const from = (tabela: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "in", "limit", "is", "order"]) q[m] = () => q;
      const linha =
        tabela === "conversations" ? conversa : tabela === "organizations" ? { status: "active" } : null;
      const lista = tabela === "agent_inbox_items" ? [{ ref_id: "conv-1" }] : tabela === "conversations" ? [conversa] : [];
      const unico = async () => ({ data: linha, error: null });
      q.single = unico;
      q.maybeSingle = unico;
      let inicio = 0;
      q.range = (de: number) => ((inicio = de), q);
      q.then = (ok: (r: unknown) => unknown) => ok({ data: lista.slice(inicio), error: null });
      return q;
    };
    return { from } as never;
  }
  const enviar = (actor: Record<string, unknown>) =>
    sendMessageHandler(admin(), { organization_id: "org", actor, requestId: "r" } as never, {
      conversation_id: "conv-1",
      type: "text",
      body: "promo",
    } as never);

  it.each(["webhook_source", "ai_agent"])("refuses the automated sender %s", async (type) => {
    await expect(enviar({ type, id: "rule" })).rejects.toMatchObject({ status: 403 });
  });
});
