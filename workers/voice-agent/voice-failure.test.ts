/**
 * A failed call, through the real wiring of `index.ts`: what the customer hears, what the team gets
 * in Central, and what the call list says. Only the provider, the database and the network are doubles.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type * as FileSystem from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  locale: "pt-PT" as string,
  voice: null as null | { voice_id: string },
  key: null as null | Record<string, string>,
  contactId: "contact-1" as string | null,
  insertFails: false as false | "refused" | "broken",
  inserted: [] as Array<{ table: string; row: Record<string, unknown> }>,
  updated: [] as Array<Record<string, unknown>>,
  filters: [] as Array<{ table: string; column: string; value: unknown }>,
}));

/** The recordings are read from the real disk, which does not follow the fake clock. */
const disk = vi.hoisted(() => ({ delayMs: 0, reads: [] as Array<Promise<unknown>> }));

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof FileSystem>();
  const realTimeout = globalThis.setTimeout;
  const readFile = (...args: Parameters<typeof real.readFile>) => {
    const read = new Promise((done) => realTimeout(done, disk.delayMs)).then(() => real.readFile(...args));
    disk.reads.push(read.catch(() => undefined));
    return read;
  };
  return { ...real, readFile, default: { ...real, readFile } };
});
vi.mock("ws", async () => ({ default: (await import("./fake-realtime-provider")).FakeRealtimeProvider }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const answer = () => {
        if (table === "ai_provider_credentials") return db.key;
        if (table === "organizations") return { status: "active", locale: db.locale, settings: { voz: db.voice } };
        return { id: "call-1", organization_id: "org-1", contact_id: db.contactId, direction: "inbound", peer_phone: "+351900000000" };
      };
      const query: Record<string, unknown> = {
        insert: async (row: Record<string, unknown>) => {
          db.inserted.push({ table, row });
          if (db.insertFails === "broken") throw new Error("socket closed");
          return { error: db.insertFails ? { message: "down" } : null };
        },
        update: (row: Record<string, unknown>) => {
          db.updated.push(row);
          return query;
        },
        eq: (column: string, value: unknown) => {
          db.filters.push({ table, column, value });
          return query;
        },
        single: async () => ({ data: answer(), error: null }),
        maybeSingle: async () => ({ data: answer(), error: null }),
        then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [{ id: "call-1" }], error: null }).then(ok),
      };
      for (const same of ["select", "in", "not", "order", "limit"]) query[same] = () => query;
      return query;
    },
  }),
}));
vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: () => undefined,
  setChannelVariable: () => undefined,
  continueDialplan: () => undefined,
}));
vi.mock("@/lib/ai/agents", () => ({
  getActiveVoiceAgent: async () => ({ id: "agent-1", systemPrompt: "COMPANY RULES", voice: "marin", voiceSpeed: 1, apiKey: "k" }),
}));
vi.mock("@/lib/ai/knowledge/busca", () => ({ buscarConhecimento: vi.fn(), resolverAcervoDoAgente: async () => [] }));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));
vi.mock("@/lib/ai/usage/registrar-chamada", () => ({ registrarChamadaDeIa: vi.fn(async () => undefined) }));
vi.mock("@/lib/crypto/aes_gcm", () => ({ byteaToBuffer: (v: string) => v, decryptKey: () => "elevenlabs-key" }));

import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { resolverDestinosDosAvisos } from "@/lib/ai/inbox-destino";
import { IDIOMAS } from "@/lib/i18n/idiomas";
import { FakeLine, FakeRealtimeProvider } from "./fake-realtime-provider";
import { handleAudioSocketConnection } from "./index";
import { failurePhrase, failureTone } from "./voice-failure";

const network = vi.fn();
let line: FakeLine;
let calls = 0;

/** To be awaited before the clock moves: otherwise the 3 s for the phrase can end before the disk answers. */
async function diskAnswered() {
  while (disk.reads.length > 0) await disk.reads.shift();
}

async function refusedCall() {
  line = new FakeLine();
  await handleAudioSocketConnection(line as never, `uuid-${++calls}`, Buffer.alloc(0));
  const provider = FakeRealtimeProvider.last;
  await provider.open();
  provider.refuse({ naming: false });
  provider.refuse({ naming: false });
  expect(disk.reads).not.toHaveLength(0);
  await diskAnswered();
}

/** 1 s of a 24 kHz phrase, as ElevenLabs sends it (raw PCM). */
const spoken = () => {
  const pcm = Buffer.alloc(48_000);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE((i % 600) * 10, i);
  return new Response(pcm, { status: 200 });
};
const handovers = () => db.inserted.filter((i) => i.table === "agent_inbox_items").map((i) => i.row);

beforeEach(() => {
  vi.useFakeTimers();
  disk.delayMs = 0;
  vi.stubGlobal("fetch", network);
  network.mockReset();
  Object.assign(db, { locale: "pt-PT", voice: null, key: null, contactId: "contact-1", insertFails: false, inserted: [], updated: [], filters: [] });
  vi.mocked(registrarChamadaDeIa).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(async () => {
  line?.emit("close");
  await diskAnswered();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a call that cannot go on", () => {
  it("without any voice to speak: the customer hears the tone, the team gets a handover with the cause", async () => {
    await refusedCall();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(line.heard()).toEqual(["notice"]);
    expect(line.hungUp).toBe(true);
    expect(network).not.toHaveBeenCalled();
    expect(handovers()).toEqual([
      {
        id: "call-1",
        organization_id: "org-1",
        kind: "handoff",
        severity: "critical",
        title: "A IA não conseguiu continuar uma chamada — ligue de volta ao cliente",
        body: "A chamada terminou antes do fim do atendimento.\nCausa: O fornecedor de voz recusou a configuração: confirme o modelo em IA, Agentes, separador Voz",
        ref_kind: "contact",
        ref_id: "contact-1",
      },
    ]);
    expect(db.updated.at(-1)).toMatchObject({ status: "ended", end_reason: "failed" });
  });

  it("in Central, the handover links to the customer", async () => {
    db.contactId = "6f1d2c3b-4a59-4e68-8d77-0123456789ab";
    await refusedCall();
    const reader = {
      from: () => {
        const query: Record<string, unknown> = {
          then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [{ id: db.contactId }], error: null }).then(ok),
        };
        for (const same of ["select", "eq", "in", "is"]) query[same] = () => query;
        return query;
      },
    };
    const [item] = await resolverDestinosDosAvisos(reader as never, "org-1", "agent", [
      handovers()[0]! as { kind: string; ref_kind: string; ref_id: string },
    ]);
    expect(item!.destination).toMatchObject({ estado: "disponivel", href: expect.stringContaining(db.contactId) });
  });

  it("an unknown caller still gets a handover, without a link", async () => {
    db.contactId = null;
    await refusedCall();
    expect(handovers()[0]).not.toHaveProperty("ref_id");
  });

  it.each(["refused", "broken"] as const)("a handover that cannot be written (%s) does not leave the customer on the line", async (how) => {
    db.insertFails = how;
    await refusedCall();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(line.heard()).toEqual(["notice"]);
    expect(line.hungUp).toBe(true);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("not written in the database"));

    Object.assign(db, { insertFails: false, inserted: [] });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(handovers()).toHaveLength(1);
  });

  it("a call that ends normally is not marked as failed", async () => {
    line = new FakeLine();
    await handleAudioSocketConnection(line as never, "uuid-normal", Buffer.alloc(0));
    await FakeRealtimeProvider.last.open();
    FakeRealtimeProvider.last.confirm();
    line.emit("close");
    await vi.advanceTimersByTimeAsync(20);
    expect(db.updated.at(-1)).toMatchObject({ end_reason: "user_ended" });
    expect(handovers()).toEqual([]);
  });
});

describe("the phrase", () => {
  const withVoice = () => Object.assign(db, { voice: { voice_id: "voice-1" }, key: { api_key_encrypted: "x", api_key_iv: "x", api_key_tag: "x" } });
  const admin = async () => (await import("@/lib/supabase/admin")).createAdminClient();

  it("is spoken by the organization's own ElevenLabs voice, in its language, and its cost is recorded", async () => {
    withVoice();
    disk.delayMs = 1_000; // far slower than the fake clock: a test that does not wait for it always fails
    network.mockImplementation(async () => spoken());
    await refusedCall();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(line.heard()).toEqual(["notice"]);
    expect(network).toHaveBeenCalledOnce();
    const [url, init] = network.mock.calls[0]!;
    expect(String(url)).toContain("voice-1");
    expect(JSON.parse(init.body).text).toBe(
      "Desculpe, não foi possível continuar esta chamada. A nossa equipa já foi avisada. Até logo.",
    );
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(registrarChamadaDeIa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ organization_id: "org-1", provider: "elevenlabs", cost_cents: expect.any(Number) }),
    );
    expect(db.filters).toContainEqual({ table: "ai_provider_credentials", column: "organization_id", value: "org-1" });
  });

  it("comes at the telephone rate and is asked for once per organization and language", async () => {
    withVoice();
    network.mockImplementation(async () => spoken());
    const first = await failurePhrase(await admin(), "org-cache", "fr");
    expect(first).toHaveLength(16_000); // 1 s at 8 kHz, 16 bits
    await failurePhrase(await admin(), "org-cache", "fr");
    expect(network).toHaveBeenCalledOnce();
    await failurePhrase(await admin(), "org-other", "fr");
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("a refusal of that provider gives the tone, never silence, and is tried again on the next call", async () => {
    withVoice();
    network.mockImplementation(async () => new Response("no credit", { status: 401 }));
    expect(await failurePhrase(await admin(), "org-refused", "en")).toBeNull();
    network.mockImplementation(async () => spoken());
    expect(await failurePhrase(await admin(), "org-refused", "en")).not.toBeNull();
  });

  it("a recording in the repository comes first, and needs no provider", async () => {
    withVoice();
    const root = mkdtempSync(join(tmpdir(), "failure-phrase-"));
    const dir = join(root, "workers/voice-agent/failure-phrases");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "es.ulaw"), Buffer.alloc(8_000, 0x20));
    vi.spyOn(process, "cwd").mockReturnValue(root);
    expect(await failurePhrase(await admin(), "org-1", "es")).toHaveLength(16_000);
    expect(network).not.toHaveBeenCalled();
    rmSync(root, { recursive: true });
  });

  it("the tone is loud enough to be noticed and shorter than three seconds", () => {
    const tone = failureTone();
    const loudest = Math.max(...Array.from({ length: tone.length / 2 }, (_, i) => Math.abs(tone.readInt16LE(i * 2))));
    expect(loudest).toBeGreaterThan(5_000);
    expect(tone.length / 16).toBeLessThan(3_000);
  });
});

describe("the texts", () => {
  it("each language says it in its own words", async () => {
    const said = new Set<string>();
    for (const locale of IDIOMAS) {
      Object.assign(db, { locale, inserted: [] });
      await refusedCall();
      const { title, body } = handovers()[0]!;
      said.add(`${title}\n${body}`);
      line.emit("close");
    }
    expect(said.size).toBe(IDIOMAS.length);
  });

  it("a service that hides the instructions: each language names the option that is missing", async () => {
    vi.stubEnv("VOICE_REALTIME_BASE_URL", "https://voice.example.com/v1");
    vi.stubEnv("VOICE_REALTIME_API_KEY", "key-of-the-service");
    const said = new Set<string>();
    for (const locale of IDIOMAS) {
      Object.assign(db, { locale, inserted: [] });
      line = new FakeLine();
      await handleAudioSocketConnection(line as never, `uuid-${++calls}`, Buffer.alloc(0));
      await FakeRealtimeProvider.last.open();
      FakeRealtimeProvider.last.confirmWithoutShowing();
      await vi.advanceTimersByTimeAsync(8_000); // the confirmation deadline: only then is the phrase looked up
      expect(disk.reads).not.toHaveLength(0);
      await diskAnswered();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(line.heard()).toEqual(["notice"]);
      expect(handovers()).toHaveLength(1);
      expect(handovers()[0]!.body).toContain("VOICE_REALTIME_HIDES_INSTRUCTIONS=true");
      said.add((handovers()[0]!.body as string).split("\n")[1]!.replace(/^[^:：]+[:：]\s*/, ""));
    }
    vi.unstubAllEnvs();
    expect(said.size).toBe(IDIOMAS.length);
  });
});
