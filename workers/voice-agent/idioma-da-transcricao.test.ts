/**
 * O IDIOMA DA TRANSCRIÇÃO DA LIGAÇÃO (#6030).
 *
 * Duas metades, como no resto do worker: a função PURA que traduz
 * `organizations.locale` para o código que o Whisper espera, e a PONTE que
 * põe esse código no `session.update` — o payload que vai de verdade para a
 * OpenAI. Só a segunda prova que a primeira está ligada em algo.
 *
 * O que continua igual de propósito: o modelo (`whisper-1`) e a FIXAÇÃO do
 * idioma. A issue não pede detecção automática de volta — sem `language`, o
 * Whisper re-detecta a cada trecho e troca de idioma no meio da ligação.
 * Only a company whose language is not known goes without one: forcing another is worse.
 *
 * SABOTAGEM: trocar `language: idiomaDaTranscricao(this.ctx.locale)` pelo
 * literal `"pt"` deixa o caso `es-AR` VERMELHO e os demais verdes — é o
 * experimento registrado em /root/workspace/10039-6030-sabotagem.log.
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// OpenAI serves `whisper-1` until 2027-02-26; from then on the replacement is asked for. The day is fixed.
vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));

const fakes = vi.hoisted(() => ({
  ultimoWs: null as (EventEmitter & { send: ReturnType<typeof vi.fn>; readyState: number }) | null,
}));

// WebSocket de brinquedo: nenhum byte sai para a OpenAI.
vi.mock("ws", async () => {
  const { EventEmitter: Emissor } = await import("node:events");
  class FakeWs extends Emissor {
    static OPEN = 1;
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
    constructor() {
      super();
      fakes.ultimoWs = this as never;
    }
  }
  return { default: FakeWs };
});

import { AudioSocketCallBridge, type AudioSocketCallContext } from "./audioSocketBridge";
import type { idiomaDaTranscricao, transcricaoDaChamada } from "./idioma-da-transcricao";

// The product's default language is another one under test: a Portuguese company was transcribed as English
// in every installation, and only there. Whatever is said here has to hold in both.
describe.each(["test", "production"])("idiomaDaTranscricao, with NODE_ENV=%s", (environment) => {
  let language: typeof idiomaDaTranscricao;
  let transcription: typeof transcricaoDaChamada;
  beforeEach(async () => {
    vi.stubEnv("NODE_ENV", environment);
    vi.resetModules();
    ({ idiomaDaTranscricao: language, transcricaoDaChamada: transcription } = await import("./idioma-da-transcricao"));
  });
  afterEach(() => void vi.unstubAllEnvs());

  it.each([
    ["pt-BR", "pt"], ["pt-PT", "pt"], ["pt", "pt"], ["pt_BR", "pt"],
    ["es", "es"], ["es-AR", "es"], ["en", "en"], ["en-US", "en"], ["fr", "fr"], ["fr-CA", "fr"],
    ["tr", "tr"], ["zh-CN", "zh"], ["nl", "nl"], ["nl-BE", "nl"], ["nl-NL", "nl"],
  ])("%s is transcribed as %s", (locale, code) => {
    expect(language(locale)).toBe(code);
  });

  it.each([[null], [undefined], [""], ["de-DE"], ["-"]])("%s: no language is forced, the service detects it", (locale) => {
    expect(language(locale)).toBeNull();
    expect(transcription(locale, false)).toEqual({ model: "whisper-1" });
    expect(transcription(locale, true)).toEqual({ model: "whisper-1" });
    expect(transcription(locale, false, new Date("2027-03-01T00:00:00Z"))).toEqual({ model: "gpt-transcribe" });
  });

  it("every language of the product is one that the transcription receives", async () => {
    const { REGISTRO_DE_IDIOMAS } = await import("@/lib/i18n/registro");
    for (const { codigo } of REGISTRO_DE_IDIOMAS) expect(language(codigo), codigo).toBe(codigo.split("-")[0]);
  });
});

function socketDeBrinquedo() {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  s.setNoDelay = vi.fn();
  s.write = vi.fn();
  s.end = vi.fn();
  s.destroy = vi.fn();
  s.destroyed = false;
  return s;
}

let ponte: AudioSocketCallBridge | null = null;
afterEach(() => {
  ponte?.close();
  ponte = null;
});
beforeEach(() => {
  fakes.ultimoWs = null;
});

/**
 * Abre a ponte com o contexto de uma ligação e devolve o `transcription` do
 * `session.update` — exatamente o que o Whisper recebe.
 * `locale` ausente do objeto = contexto sem o campo (os testes antigos).
 */
async function transcriptionDaSessao(locale?: string | null, Bridge = AudioSocketCallBridge) {
  const socket = socketDeBrinquedo();
  const contexto: AudioSocketCallContext = {
    callId: "call1",
    organizationId: "org1",
    agentInstructions: "Você é a Ana.",
    voice: "marin",
    voiceSpeed: 1,
    voiceModel: "gpt-realtime",
    apiKey: "sk-teste",
    onTranscriptTurn: () => {},
    onCallEnded: () => {},
    knowledgeSourceIdsPromise: Promise.resolve([]),
    searchKnowledge: async () => ({ trechos: [] }),
    ...(locale === undefined ? {} : { locale }),
  };
  ponte = new Bridge(socket as never, contexto);

  fakes.ultimoWs!.emit("open");
  await vi.waitFor(() => expect(fakes.ultimoWs!.send.mock.calls.length).toBeGreaterThan(0));

  const sessao = JSON.parse(fakes.ultimoWs!.send.mock.calls[0]![0] as string) as {
    session: { audio: { input: { transcription: { model: string; language: string } } } };
  };
  return sessao.session.audio.input.transcription;
}

describe("a ponte manda o idioma da organização no payload da sessão", () => {
  it("organização em espanhol (es-AR): language es, modelo whisper-1 intacto", async () => {
    const transcription = await transcriptionDaSessao("es-AR");
    expect(transcription).toEqual({ model: "whisper-1", language: "es" });
  });

  it("outside the tests, a Portuguese company is transcribed in Portuguese", async () => {
    // The same default as in an installation, without the variables that `production` requires.
    vi.stubEnv("NODE_ENV", "development");
    vi.resetModules();
    const { AudioSocketCallBridge: Bridge } = await import("./audioSocketBridge");
    vi.unstubAllEnvs();
    expect(await transcriptionDaSessao("pt-BR", Bridge)).toEqual({ model: "whisper-1", language: "pt" });
  });

  it("contexto SEM o campo (como os testes antigos montam): no language", async () => {
    const transcription = await transcriptionDaSessao();
    expect(transcription).toEqual({ model: "whisper-1" });
  });

  it("the language of the company could not be read: no language", async () => {
    const transcription = await transcriptionDaSessao(null);
    expect(transcription).toEqual({ model: "whisper-1" });
  });
});
