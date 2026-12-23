// IA-04: nothing chosen by the operator may point at a model the provider switches off in 2027;
// whatever the operator did choose is kept, and they are told about the end date.
// Source: https://developers.openai.com/api/docs/deprecations (read 2026-12-23).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_VOICE_MODEL_OPTIONS, agentConfigSchema } from "@/lib/ai/guardrails-schema";
import { fimAnunciado } from "@/lib/ai/modelos-com-fim";
import { apiTranscriptionProvider, modeloDeTranscricaoEmVigor } from "@/lib/messaging/media/transcription";
import { sessaoDeVoz } from "@/workers/voice-agent/destino-da-voz";
import { transcricaoDaChamada } from "@/workers/voice-agent/idioma-da-transcricao";

async function corpoPedido(creds: { apiKey: string; model?: string; baseUrl?: string; languages?: string[] }) {
  let pedido: Record<string, unknown> = {};
  await apiTranscriptionProvider(creds, (async (_url: string, init: RequestInit) => {
    pedido = Object.fromEntries(init.body as FormData);
    return Response.json({ text: "" });
  }) as never).transcribe(Buffer.from("x"), "audio/ogg");
  return pedido;
}
const modeloPedido = async (creds: Parameters<typeof corpoPedido>[0]) => (await corpoPedido(creds)).model;

describe("defaults", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // The replacement asks for a paid OpenAI account ("Free: Not supported", model page read 2026-12-23),
  // so an installation that transcribes today only moves on the day `whisper-1` stops answering.
  it.each([
    ["2027-02-25T23:59:00Z", "whisper-1", { language: "es" }],
    ["2027-02-26T00:00:00Z", "gpt-transcribe", { "languages[]": "es" }],
  ])("voice note on OpenAI at %s asks for %s, and the screen names the same one", async (agora, modelo, idioma) => {
    vi.useFakeTimers({ now: new Date(agora), toFake: ["Date"] });
    const semNada = { model: "", apiKey: "", baseUrl: "" };
    const naTela = modeloDeTranscricaoEmVigor(semNada);
    expect(naTela).toBe(modelo);
    // Nothing in .env; a leftover model of another service; the installation's own OpenAI key with no model.
    expect(modeloDeTranscricaoEmVigor({ ...semNada, model: "whisper-large-v3", baseUrl: "https://stt.example.test/v1" })).toBe(modelo);
    expect(modeloDeTranscricaoEmVigor({ ...semNada, apiKey: "k" })).toBe(modelo);
    for (const model of [undefined, naTela]) {
      const { model: pedido, file: _file, ...resto } = await corpoPedido({ apiKey: "k", model, languages: ["es"] });
      expect({ pedido, ...resto }).toEqual({ pedido: modelo, ...idioma });
    }
  });

  it("the end of a model is written once for each model, not at every voice note", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-23T12:00:00Z"), toFake: ["Date"] });
    vi.resetModules();
    const { logger } = await import("@/lib/logger");
    const { apiTranscriptionProvider: novo } = await import("@/lib/messaging/media/transcription");
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const nota = novo({ apiKey: "k" }, (async () => Response.json({ text: "", usage: { type: "duration", seconds: 1 } })) as never);
    const outra = novo({ apiKey: "k", model: "gpt-4o-transcribe" }, (async () => Response.json({ text: "" })) as never);
    for (const n of [nota, nota, outra, outra]) await n.transcribe(Buffer.from("x"), "audio/ogg");
    expect(aviso.mock.calls.filter(([frase]) => String(frase).includes("shut"))).toEqual(
      ["whisper-1", "gpt-4o-transcribe"].map((model) => [
        "transcription model has an announced shutdown date",
        { model, shutdown: "2027-02-26" },
      ]),
    );
  });

  it("a compatible service the operator pointed at keeps what it was getting", async () => {
    expect(await modeloPedido({ apiKey: "k", baseUrl: "https://stt.example.test/v1" })).toBe("whisper-1");
  });

  it("phone call", () => {
    expect(agentConfigSchema.parse({}).voice_model).toBe("gpt-realtime-2.1");
    // Until its shutdown date the call keeps what works today; a realtime key is needed to prove the other.
    const vespera = new Date("2027-02-25T23:59:00Z");
    expect(transcricaoDaChamada("es-AR", false, vespera)).toEqual({ model: "whisper-1", language: "es" });
    const fim = new Date("2027-02-26T00:00:00Z");
    expect(transcricaoDaChamada("es-AR", false, fim)).toEqual({ model: "gpt-transcribe", languages: ["es"] });
    expect(transcricaoDaChamada("es-AR", true, fim)).toEqual({ model: "whisper-1", language: "es" });
  });
});

describe("what the operator configured", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-23T12:00:00Z"), toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  it("is sent as configured", async () => {
    expect(await modeloPedido({ apiKey: "k", model: "whisper-1" })).toBe("whisper-1");
    expect(agentConfigSchema.parse({ voice_model: "gpt-realtime" }).voice_model).toBe("gpt-realtime");
    expect(AGENT_VOICE_MODEL_OPTIONS).toContain("gpt-realtime");
  });

  it.each([
    ["whisper-1", "2027-02-26"],
    ["gpt-4o-mini-transcribe", "2027-02-26"],
    ["gpt-realtime", "2027-01-20"],
    ["gpt-realtime-mini", "2027-01-20"],
    ["gpt-4o-realtime-preview", "2026-05-07"],
    ["gpt-realtime-2.1", null],
    ["gpt-realtime-2.1-mini", null],
    ["gpt-transcribe", null],
    ["whisper-large-v3", null],
  ])("%s ends on %s", (modelo, fim) => {
    expect(fimAnunciado(modelo)).toBe(fim);
  });
});

// Four weeks to the first date: past it, the official replacement is used instead of a dead name.
describe("from the shutdown date on", () => {
  afterEach(() => vi.useRealTimers());
  const em = (dia: string) => vi.useFakeTimers({ now: new Date(`${dia}T00:00:00Z`), toFake: ["Date"] });
  const chamada = (modelo: string) => sessaoDeVoz({ modelo, apiKey: "k" }, null).modelo;

  it.each([
    ["gpt-realtime", "2027-01-19", "gpt-realtime"],
    ["gpt-realtime", "2027-01-20", "gpt-realtime-2.1"],
    ["gpt-realtime", "2027-03-01", "gpt-realtime-2.1"],
    ["gpt-realtime-mini", "2027-01-19", "gpt-realtime-mini"],
    ["gpt-realtime-mini", "2027-01-20", "gpt-realtime-2.1-mini"],
    ["gpt-realtime-2.1", "2027-03-01", "gpt-realtime-2.1"],
  ])("call with %s on %s opens %s", (gravado, dia, usado) => {
    em(dia);
    expect(chamada(gravado)).toBe(usado);
  });

  it.each([
    ["whisper-1", "2027-02-25", "whisper-1"],
    ["whisper-1", "2027-02-26", "gpt-transcribe"],
    ["gpt-4o-transcribe", "2027-02-27", "gpt-transcribe"],
    ["gpt-4o-mini-transcribe", "2027-02-26", "gpt-transcribe"],
  ])("voice note with %s on %s asks for %s", async (gravado, dia, usado) => {
    em(dia);
    expect(await modeloPedido({ apiKey: "k", model: gravado })).toBe(usado);
  });

  it("an agent with no recorded model gets a current one", () => {
    em("2027-03-01");
    expect(chamada(agentConfigSchema.parse({}).voice_model)).toBe("gpt-realtime-2.1");
  });

  it("a service at another address is left as it is", async () => {
    em("2027-03-01");
    expect(await modeloPedido({ apiKey: "k", model: "whisper-1", baseUrl: "https://stt.example.test" })).toBe("whisper-1");
    expect(modeloDeTranscricaoEmVigor({ model: "whisper-1", apiKey: "k", baseUrl: "https://stt.example.test" })).toBe("whisper-1");
    const proprio = { baseUrl: new URL("https://voz.example.test/v1"), apiKey: "p", modelo: "" };
    expect(sessaoDeVoz({ modelo: "gpt-realtime", apiKey: "k" }, proprio).modelo).toBe("gpt-realtime");
  });
});
