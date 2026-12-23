import { describe, expect, it } from "vitest";

import { leadComRespostas } from "@/lib/leads/lead-ads/payload";
import { mapElementorPayload } from "@/lib/webhooks/elementor";
import { mapHotmartPayload } from "@/lib/webhooks/hotmart";
import { mapInboundPayload } from "@/lib/webhooks/inbound";
import { mapRdStationPayload } from "@/lib/webhooks/rdstation";
import { mapRespondiPayload } from "@/lib/webhooks/respondi";

/** A national Portuguese number must not be completed as Brazilian, whatever the door. */
const national = "912345678";

describe("S06: Lead Ads and webhooks use the company's country", () => {
  it("Lead Ads", () => {
    const lead = leadComRespostas({} as never, [{ campo: "phone_number", valor: national }] as never, "PT");
    expect(lead.telefone).toBe("+351912345678");
  });

  it("generic webhook", () => {
    expect(mapInboundPayload({ phone: national }, {}, "PT").phone).toBe("+351912345678");
    expect(mapInboundPayload({ phone: "11988887777" }, {}, "BR").phone).toBe("+5511988887777");
  });

  it("RD Station, Hotmart, Respondi and Elementor", () => {
    expect(mapRdStationPayload({ leads: [{ mobile_phone: national }] }, {}, "PT").phone).toBe("+351912345678");
    expect(mapHotmartPayload({ data: { buyer: { checkout_phone: national } } }, "PT").phone).toBe("+351912345678");
    expect(mapElementorPayload({ "fields[phone][id]": "phone", "fields[phone][value]": national, "fields[phone][type]": "tel" }, "PT").phone).toBe(
      "+351912345678",
    );
    const answers = { "Qual é o melhor WhatsApp para falarmos sobre essa análise?": national };
    expect(mapRespondiPayload({ form: {}, respondent: { answers } } as never, "PT").phone).toBe("+351912345678");
  });
});

describe("a number that cannot be completed", () => {
  it("stays among the Lead Ads answers", () => {
    const lead = leadComRespostas({} as never, [{ campo: "phone_number", valor: "11 98888-7777" }] as never, "PT");
    expect(lead.telefone).toBeNull();
    expect(lead.campos.phone_number).toBe("11 98888-7777");
  });
});
