import { beforeAll, describe, expect, it } from "vitest";

import { apiTranscriptionProvider } from "@/lib/messaging/media/transcription";

import { sql } from "./gov-helpers";

/**
 * IA-04 — `gpt-transcribe` answers with token counts, not billed seconds. The cost computed for that
 * shape must reach the one function the budget gate reads (`fn_gasto_de_ia_do_mes`).
 */
const ORG = "9710a000-0000-4000-8000-0000000000a4";

const gasto = () => Number(sql(`select public.fn_gasto_de_ia_do_mes('${ORG}'::uuid);`));

describe("transcription cost counts towards the organization budget", () => {
  beforeAll(() => {
    sql(`insert into public.organizations (id, slug, legal_name, display_name)
         values ('${ORG}', 'custo-voz', 'Custo Voz', 'Custo Voz') on conflict (id) do nothing;`);
  });

  it("a token-shaped answer is priced and summed", async () => {
    const resposta = { text: "oi", usage: { type: "tokens", input_tokens: 900, output_tokens: 100 } };
    const r = await apiTranscriptionProvider(
      { apiKey: "k", model: "gpt-transcribe" },
      (async () => Response.json(resposta)) as never,
      async () => 120,
    ).transcribeMedindo!(Buffer.from("x"), "audio/ogg");
    const antes = gasto();

    sql(`insert into public.llm_calls
           (organization_id, purpose, provider, model, input_tokens, output_tokens, cost_cents, latency_ms, origem_da_escolha)
         values ('${ORG}', 'transcricao_de_audio', 'openai', 'gpt-transcribe',
                 ${r.uso!.inputTokens}, ${r.uso!.outputTokens}, ${r.custoCents}, 10, 'padrao_openai_compativel');`);

    expect(r.custoCents).toBeCloseTo(0.9, 6); // 120 s x US$0.0045/min
    expect(gasto() - antes).toBeCloseTo(0.9, 6);
  });
});
