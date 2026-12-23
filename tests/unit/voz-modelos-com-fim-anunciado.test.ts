// IA-04: nothing chosen by the operator may point at a model the provider switches off in 2027;
// whatever the operator did choose is kept, and they are told about the end date.
// Source: https://developers.openai.com/api/docs/deprecations (read 2026-12-23).
import { describe, expect, it } from "vitest";

import { AGENT_VOICE_MODEL_OPTIONS, agentConfigSchema } from "@/lib/ai/guardrails-schema";
import { fimAnunciado } from "@/lib/ai/modelos-com-fim";
import { apiTranscriptionProvider, modeloDeTranscricaoEmVigor } from "@/lib/messaging/media/transcription";
import { transcricaoDaChamada } from "@/workers/voice-agent/idioma-da-transcricao";

async function modeloPedido(creds: { apiKey: string; model?: string; baseUrl?: string }) {
  let pedido = "";
  await apiTranscriptionProvider(creds, (async (_url: string, init: RequestInit) => {
    pedido = String((init.body as FormData).get("model"));
    return Response.json({ text: "" });
  }) as never).transcribe(Buffer.from("x"), "audio/ogg");
  return pedido;
}

describe("defaults", () => {
  it("voice note on OpenAI", async () => {
    expect(await modeloPedido({ apiKey: "k" })).toBe("gpt-transcribe");
    expect(modeloDeTranscricaoEmVigor({ model: "", apiKey: "", baseUrl: "" })).toBe("gpt-transcribe");
  });

  it("a compatible service the operator pointed at keeps what it was getting", async () => {
    expect(await modeloPedido({ apiKey: "k", baseUrl: "https://stt.example.test/v1" })).toBe("whisper-1");
  });

  it("phone call", () => {
    expect(agentConfigSchema.parse({}).voice_model).toBe("gpt-realtime-2.1");
    expect(transcricaoDaChamada("es-AR", false)).toEqual({ model: "gpt-transcribe", languages: ["es"] });
    expect(transcricaoDaChamada("es-AR", true)).toEqual({ model: "whisper-1", language: "es" });
  });
});

describe("what the operator configured", () => {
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
