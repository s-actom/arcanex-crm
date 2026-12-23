import { describe, expect, it } from "vitest";

import { normalizePhoneForCountry } from "@/lib/channels/phone-variants";
import { mapHeader, mapLinha } from "@/lib/contacts/csv";
import { classificarLinhas } from "@/lib/crm-b2b/import-previa";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import { lerPlanilhaDeLeads } from "@/lib/leads/planilha";

/** An imported number without `+` belongs to the organization's country, not to Brazil. */
describe("normalizePhoneForCountry", () => {
  it.each([
    ["912 345 678", "PT", "+351912345678"],
    ["212 345 678", "pt", "+351212345678"],
    ["351912345678", "PT", "+351912345678"],
    ["00351 912 345 678", "PT", "+351912345678"],
    ["+351 912 345 678", "PT", "+351912345678"],
    ["+44 20 7946 0958", "PT", "+442079460958"],
    ["+55 11 98888-7777", "PT", "+5511988887777"],
    ["5511988887777", "PT", "+5511988887777"],
    ["+351 912 345 678", "BR", "+351912345678"],
    ["(11) 98888-7777", "BR", "+5511988887777"],
    ["(11) 98888-7777", null, "+5511988887777"],
    ["+244 923 456 789", "XX", "+244923456789"],
  ])("%s in %s becomes %s", (raw, country, expected) => {
    expect(normalizePhoneForCountry(raw, country)).toBe(expected);
  });

  it.each([
    ["(11) 98888-7777", "PT"],
    ["12345", "PT"],
    ["923 456 789", "XX"],
  ])("does not guess a country code for %s in %s", (raw, country) => {
    expect(normalizePhoneForCountry(raw, country)).toBeNull();
  });
});

describe("every spreadsheet import uses the organization's country", () => {
  const pt = perfilDoPais("PT");

  it("contacts", () => {
    const header = mapHeader(["nome", "telefone"], (x) => x, pt.documento);
    if (header.motivo !== null) throw new Error(header.motivo);
    const { contato } = mapLinha(["Ana", "912 345 678"], header.indices, (x) => x, pt.documento, pt.telefoneExemplo, "PT");
    expect(contato?.phone_number).toBe("+351912345678");
  });

  it("leads", () => {
    const read = lerPlanilhaDeLeads("contato,telefone\nAna,912 345 678\n", undefined, "PT");
    if ("erro" in read) throw new Error(read.erro);
    expect(read.leads[0]?.telefone).toBe("+351912345678");
  });

  it("companies and people", () => {
    const mapped = { person_name: "Ana", job_title: "", phone: "912 345 678", cnpj: "", email: "", company_name: "", legal_name: "", trade_name: "" };
    const [line] = classificarLinhas(
      [{ rowNumber: 2, mapped: mapped as never }],
      { contatosPorCelular: new Map(), contatosPorEmail: new Map(), empresasPorCnpj: new Map() },
      "PT",
    );
    expect(line?.status).toBe("nova");
  });
});
