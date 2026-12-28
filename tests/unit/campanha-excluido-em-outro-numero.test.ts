import { describe, expect, it } from "vitest";

import { classificarAudiencia } from "@/lib/campanhas/elegibilidade";
import { contatosExcluidos, hashDoEndereco } from "@/lib/campanhas/exclusoes";

/** An exclusion follows the person, not the number the surviving record happens to keep. */
function banco(linhas: Record<string, Record<string, unknown>[]>) {
  return {
    from: (tabela: string) => {
      const filtros: ((l: Record<string, unknown>) => boolean)[] = [];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
        in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
        order: () => q,
        range: () => q,
        then: (ok: (r: unknown) => unknown) => {
          const data = (linhas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
          return ok({ data, count: data.length, error: null });
        },
      };
      return q;
    },
  } as never;
}

const org = "org";

describe("contatosExcluidos", () => {
  it("follows the merged record's number, extra numbers and the linked contact", async () => {
    const supressao = (contact_id: string | null, phone: string) => ({
      organization_id: org,
      contact_id,
      recipient_address_hash: hashDoEndereco(phone),
    });
    const admin = banco({
      campaign_suppressions: [supressao(null, "+351911111111"), supressao(null, "+351922222222"), supressao("rui", "+351900000000")],
      contacts: [{ organization_id: org, is_merged_into: "ana", phone_number: "+351911111111" }],
      contact_phones: [{ organization_id: org, contact_id: "eva", phone_number: "+351922222222" }],
    });
    expect([...(await contatosExcluidos(admin, org, ["ana", "eva", "rui", "ze"]))].sort()).toEqual(["ana", "eva", "rui"]);
  });

  it("keeps them out of the audience", () => {
    const [linha] = classificarAudiencia(
      [{ contactId: "ana", nome: "Ana", telefone: "+351933333333", bloqueado: false, pessoal: false, anonimizado: false, recusouMarketing: false }] as never,
      {
        excluidosAMao: new Set(),
        jaEmCampanha: new Set(),
        suprimidos: new Set(),
        contatosSuprimidos: new Set(["ana"]),
        hashDoEndereco,
        canal: "whatsapp",
        renderizar: () => ({ texto: "oi", faltando: [] }),
      } as never,
    );
    expect(linha?.motivo).toBe("suprimido");
  });
});
