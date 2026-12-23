// The provider answers `usage` in one of two shapes; neither may leave a paid call silently free.
// Source: https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
import { spawnSync } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

// OpenAI serves `whisper-1` until 2027-02-26; from then on the replacement is asked for. The day is fixed.
vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));

const aviso = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ logger: { warn: aviso, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { apiTranscriptionProvider } from "@/lib/messaging/media/transcription";
import { duracaoDoAudioEmSegundos } from "@/lib/messaging/media/voice-transcode";

const tokens = { type: "tokens", input_tokens: 1000, input_token_details: { audio_tokens: 900, text_tokens: 100 }, output_tokens: 200 };

function medir(model: string, usage: unknown, segundos: number | null = 90) {
  return apiTranscriptionProvider(
    { apiKey: "k", model },
    (async () => Response.json({ text: "oi", usage })) as never,
    async () => segundos,
  ).transcribeMedindo!(Buffer.from("x"), "audio/ogg");
}

beforeEach(() => aviso.mockClear());

describe("token usage", () => {
  it("gpt-transcribe is priced per minute of the measured audio, and keeps the token counts", async () => {
    const r = await medir("gpt-transcribe", tokens);
    expect(r.custoCents).toBeCloseTo(0.675, 6); // 90 s x US$0.0045/min
    expect(r.uso).toMatchObject({ inputTokens: 1000, outputTokens: 200 });
    expect(aviso).not.toHaveBeenCalled();
  });

  it("a model with published token prices is priced by its tokens", async () => {
    const r = await medir("gpt-4o-transcribe", tokens, null);
    // 900 x 6 + 100 x 2.5 + 200 x 10, per million, in cents
    expect(r.custoCents).toBeCloseTo(0.765, 6);
  });

  it("audio that cannot be measured is warned about, not recorded as free", async () => {
    const r = await medir("gpt-transcribe", tokens, null);
    expect(r.custoCents).toBeNull();
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("cost unknown"), expect.anything());
  });
});

describe("other shapes", () => {
  it("duration usage is still priced by the seconds the provider billed", async () => {
    const r = await medir("whisper-1", { type: "duration", seconds: 60 }, 999);
    expect(r.custoCents).toBeCloseTo(0.6, 6);
  });

  it.each([[{ type: "characters", characters: 10 }], [undefined]])("unknown usage %j is warned about", async (usage) => {
    const r = await medir("gpt-transcribe", usage);
    expect(r.custoCents).toBeNull();
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("cost unknown"), expect.anything());
  });
});

describe("measuring the recording", () => {
  /** One second of 8 kHz mono 16-bit silence. */
  function umSegundoDeWav() {
    const dados = Buffer.alloc(16_000);
    const cab = Buffer.alloc(44);
    cab.write("RIFF", 0);
    cab.writeUInt32LE(36 + dados.length, 4);
    cab.write("WAVEfmt ", 8);
    cab.writeUInt32LE(16, 16);
    cab.writeUInt16LE(1, 20);
    cab.writeUInt16LE(1, 22);
    cab.writeUInt32LE(8000, 24);
    cab.writeUInt32LE(16000, 28);
    cab.writeUInt16LE(2, 32);
    cab.writeUInt16LE(16, 34);
    cab.write("data", 36);
    cab.writeUInt32LE(dados.length, 40);
    return Buffer.concat([cab, dados]);
  }

  it.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("reads the length of a real file, and null for junk", async () => {
    expect(await duracaoDoAudioEmSegundos(umSegundoDeWav())).toBeCloseTo(1, 1);
    expect(await duracaoDoAudioEmSegundos(Buffer.from("not audio"))).toBeNull();
  });
});
