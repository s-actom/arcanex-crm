// TL17 (owner decision): the three new write tools of the Atendente role ship off; an administrator
// can switch them on for the company.
import { describe, expect, it } from "vitest";

import { deCapacidadeDesligada } from "@/lib/mcp/tools/catalog";
import { capacidadesLigadas } from "@/lib/organizacao/capacidades";

const NOVAS = ["crm_link_contact_to_lead", "crm_upload_conversation_media", "crm_create_contact"];

describe.each(NOVAS)("%s", (nome) => {
  it.each([undefined, {}, { atendimento: { escritas_novas: "true" } }])("is off with settings %j", (s) => {
    expect(deCapacidadeDesligada(nome, capacidadesLigadas(s, []))).toBe(true);
  });

  it("is on once the administrator turns it on", () => {
    const ligadas = capacidadesLigadas({ atendimento: { escritas_novas: true } }, []);
    expect(deCapacidadeDesligada(nome, ligadas)).toBe(false);
  });
});
