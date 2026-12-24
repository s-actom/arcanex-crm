/**
 * The customer never hears the AI without the company's instructions.
 *
 * The double answers like the documented provider (see `fake-realtime-provider.ts`) and every test
 * asks what reached the telephone line, not which method was called.
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("ws", async () => {
  const { FakeRealtimeProvider } = await import("./fake-realtime-provider");
  return { default: FakeRealtimeProvider };
});

import { AudioSocketCallBridge, CONFIRMATION_DEADLINE_MS, type AudioSocketCallContext } from "./audioSocketBridge";
import {
  CUSTOMER_NUMBER,
  CUSTOMER_WORDS,
  FakeLine,
  FakeRealtimeProvider,
  logged,
  PROVIDER_DEFAULT_INSTRUCTIONS,
  ULAW_WITHOUT_INSTRUCTIONS,
} from "./fake-realtime-provider";

const INSTRUCTIONS = "COMPANY RULES";
let line: FakeLine;
let bridge: AudioSocketCallBridge;
const ended = vi.fn();
const failed = vi.fn();
const transcript = vi.fn();
const provider = () => FakeRealtimeProvider.last;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function call(ctx: Partial<AudioSocketCallContext> = {}) {
  line = new FakeLine();
  bridge = new AudioSocketCallBridge(line as never, {
    callId: "c",
    organizationId: "o",
    agentInstructions: INSTRUCTIONS,
    voice: "marin",
    voiceSpeed: 1,
    apiKey: "test",
    falaPrimeiro: true,
    onTranscriptTurn: transcript,
    onCallEnded: ended,
    onVoiceFailed: failed,
    knowledgeSourceIdsPromise: Promise.resolve([]),
    searchKnowledge: async () => ({ trechos: [] }),
    ...ctx,
  });
}

/** `VOICE_REALTIME_*`: an installation with a compatible service, declared or not to hide the instructions. */
function ownService(hides: "true" | "") {
  vi.stubEnv("VOICE_REALTIME_BASE_URL", "https://voice.example.com/private-path/v1");
  vi.stubEnv("VOICE_REALTIME_API_KEY", "key-of-the-service");
  vi.stubEnv("VOICE_REALTIME_HIDES_INSTRUCTIONS", hides);
}

/** The customer hears the notice, the call ends once and the team is told why. */
async function endsWithNotice(cause: string, before: string[] = []) {
  await pass(5_000);
  expect(line.heard()).toEqual([...before, "notice"]);
  expect(line.hungUp).toBe(true);
  expect(ended).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ cause }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("VOICE_SILENCE_SECONDS", "");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const spy of [ended, failed, transcript]) spy.mockClear();
});
afterEach(() => {
  bridge.close();
  const written = logged();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const secret of [INSTRUCTIONS, CUSTOMER_NUMBER, CUSTOMER_WORDS]) expect(written).not.toContain(secret);
});

describe("start of the call", () => {
  it("asks for speech and sends the customer's sound only after the confirmation", async () => {
    call();
    line.customerSpeaks();
    await provider().open();
    await pass(500);
    expect(provider().received.map((m) => m.type)).toEqual(["session.update"]);

    provider().confirm();
    expect(provider().received.map((m) => m.type)).toEqual([
      "session.update",
      "response.create",
      "input_audio_buffer.append",
    ]);
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("opens the conversation once, even if the confirmation is repeated", async () => {
    call();
    await provider().open();
    provider().confirm();
    provider().confirm();
    expect(provider().sent("response.create")).toHaveLength(1);
  });

  it("a confirmation that shows other instructions does not count", async () => {
    call();
    await provider().open();
    provider().confirm({ instructions: PROVIDER_DEFAULT_INSTRUCTIONS });
    provider().emitEvent({ type: "session.updated" });
    provider().speak();
    await pass(500);
    expect(line.heard()).toEqual([]);
    expect(provider().sent("response.create")).toHaveLength(0);
    provider().confirm();
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("accepts the same instructions with the white space rearranged by the provider", async () => {
    call({ agentInstructions: `  ${INSTRUCTIONS}\r\n\r\nBe brief. ` });
    await provider().open();
    const asked = provider().sent("session.update")[0]!.session as { instructions: string };
    provider().confirm({ ...asked, instructions: asked.instructions.trim().replace(/\r\n/g, "\n") });
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("an agent with blank instructions does not talk", async () => {
    call({ agentInstructions: "   " });
    await provider().open();
    expect(provider().sent("session.update")).toHaveLength(0);
    await endsWithNotice("no_instructions");
  });
});

describe("a service declared to leave the instructions out of `session.updated`", () => {
  beforeEach(() => ownService("true"));
  const silent = { type: "session.updated", session: { type: "realtime" } };
  const notes = () => vi.mocked(console.warn).mock.calls.map(([text]) => String(text)).filter((t) => t.includes("does not show"));

  it("answers our request: the call goes on, and what was said before stays mute", async () => {
    call();
    await provider().open();
    const early = provider().startResponse();
    provider().confirmWithoutShowing();
    provider().sound(early);
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
    expect(provider().sent("response.cancel")).toEqual([expect.objectContaining({ response_id: early })]);
    expect(failed).not.toHaveBeenCalled();
  });

  it("is noted once per call, by the name of the service and nothing else about it", async () => {
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    provider().confirmWithoutShowing();
    provider().confirm({ instructions: PROVIDER_DEFAULT_INSTRUCTIONS });
    provider().confirmWithoutShowing();
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toContain("voice.example.com");
    expect(notes()[0]).not.toMatch(/key-of-the-service|private-path|model=/);
  });

  it("a service that shows them is not noted", async () => {
    call();
    await provider().open();
    provider().confirm();
    provider().emitEvent(silent);
    expect(notes()).toEqual([]);
  });

  it("before our request it proves nothing", async () => {
    let ready: (ids: string[]) => void = () => undefined;
    call({ knowledgeSourceIdsPromise: new Promise((resolve) => (ready = resolve)) });
    await provider().open();
    provider().emitEvent(silent);
    provider().speak();
    ready([]);
    await pass(500);
    expect(provider().sent("session.update")).toHaveLength(1);
    expect(provider().sent("response.create")).toHaveLength(0);
    provider().speak();
    await pass(500);
    expect(line.heard()).toEqual([]);
  });

  it("`session.created` without them proves nothing", async () => {
    call();
    await provider().open({ announce: false });
    provider().emitEvent({ type: "session.created", session: { type: "realtime" } });
    provider().speak();
    await pass(CONFIRMATION_DEADLINE_MS);
    expect(provider().sent("response.create")).toHaveLength(0);
    await endsWithNotice("unconfirmed");
  });

  it.each([
    ["other words", PROVIDER_DEFAULT_INSTRUCTIONS],
    ["an empty text", ""],
    ["a null", null],
  ])("%s is not the same as leaving them out: refused, whatever comes after", async (_, instructions) => {
    call();
    await provider().open();
    provider().emitEvent({ type: "session.updated", session: { instructions } });
    provider().emitEvent(silent);
    provider().speak();
    await pass(CONFIRMATION_DEADLINE_MS);
    expect(provider().sent("response.create")).toHaveLength(0);
    await endsWithNotice("unconfirmed");
  });

  it("in the middle of the call, one more without them loses nothing", async () => {
    call();
    await provider().open();
    provider().confirm();
    const answer = provider().startResponse();
    provider().emitEvent(silent);
    provider().sound(answer);
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
    expect(provider().sent("session.update")).toHaveLength(1);
    expect(provider().sent("response.cancel")).toHaveLength(0);
  });

  it("lost in the middle of the call, they are asked for again and the answer counts", async () => {
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    await pass(500);
    provider().confirm({ instructions: PROVIDER_DEFAULT_INSTRUCTIONS });
    provider().speak();
    provider().confirmWithoutShowing();
    line.forget();
    provider().speak();
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
    expect(provider().sent("session.update")).toHaveLength(2);
  });

  it("one that names an earlier request of ours proves nothing", async () => {
    call();
    await provider().open();
    const first = provider().sent("session.update")[0]!.event_id;
    provider().refuse({ naming: false });
    provider().emitEvent({ ...silent, event_id: first });
    provider().speak();
    await pass(500);
    expect(line.heard()).toEqual([]);
    expect(provider().sent("response.create")).toHaveLength(0);
    provider().confirmWithoutShowing({ event_id: provider().sent("session.update")[1]!.event_id });
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("the service's own number for the event says nothing about our request", async () => {
    call();
    await provider().open();
    provider().confirmWithoutShowing({ event_id: "event_Bz31kP" });
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
  });

  const transcriptionAsked = () =>
    provider().sent("session.update").map((m) => "transcription" in (m.session as { audio: { input: object } }).audio.input);

  it("a refusal that does not name our request takes the confirmation back, as one that names it", async () => {
    call();
    await provider().open();
    provider().answers = false;
    provider().emitEvent(silent); // the service kept its own instructions
    const early = provider().startResponse();
    provider().refuse({ naming: false });
    provider().sound(early);
    provider().speak();
    await pass(500);
    expect(line.heard()).toEqual([]);
    expect(transcriptionAsked()).toEqual([true, false]);

    provider().answers = true;
    provider().confirmWithoutShowing();
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
    expect(failed).not.toHaveBeenCalled();
  });

  it("refused without a name after each confirmation: the notice, and never the AI", async () => {
    call();
    await provider().open();
    provider().answers = false;
    for (let i = 0; i < 2; i++) {
      provider().emitEvent(silent);
      provider().refuse({ naming: false });
      provider().speak();
      await pass(500);
    }
    await endsWithNotice("refused");
    expect(provider().sent("session.update")).toHaveLength(2);
  });

  it("refused by name, then confirmed and refused without one: one more request before the notice", async () => {
    call();
    await provider().open();
    provider().answers = false;
    provider().refuse();
    provider().emitEvent(silent);
    provider().refuse({ naming: false });
    expect(transcriptionAsked()).toEqual([true, false, false]);
    expect(failed).not.toHaveBeenCalled();
    provider().emitEvent(silent);
    provider().refuse({ naming: false });
    await endsWithNotice("refused");
  });

  it.each([
    ["by name, after the confirmation", () => (provider().emitEvent(silent), provider().refuse())],
    ["without a name, before it", () => provider().refuse({ naming: false })],
  ])("refused %s: the first unnamed error after the next confirmation is still asked about", async (_, refused) => {
    call();
    await provider().open();
    provider().answers = false;
    refused();
    provider().emitEvent(silent);
    await pass(60_000);
    provider().refuse({ naming: false });
    provider().speak();
    line.forget();
    await pass(500);
    expect(line.heard()).toEqual([]);
    expect(transcriptionAsked()).toEqual([true, false, false]);
  });

  it("in the middle of the call the first one is asked about, once; the others are about the conversation", async () => {
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    await pass(60_000);
    line.forget();
    const answer = provider().startResponse();
    provider().refuse({ naming: false });
    provider().sound(answer);
    await pass(500);
    expect(line.heard()).toEqual([]);
    expect(transcriptionAsked()).toEqual([true, true]); // too late to be about the transcription
    provider().confirmWithoutShowing();
    await pass(CONFIRMATION_DEADLINE_MS);

    line.forget();
    const later = provider().startResponse();
    provider().refuse({ naming: false });
    provider().refuse({ naming: false });
    provider().sound(later);
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
    expect(provider().sent("session.update")).toHaveLength(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it("a refusal of our request after it takes the confirmation back", async () => {
    call();
    await provider().open();
    provider().answers = false;
    provider().emitEvent(silent); // the service kept its own instructions
    const early = provider().startResponse();
    provider().refuse();
    provider().sound(early);
    provider().speak();
    await pass(500);
    expect(line.heard()).toEqual([]);
    const [first, second] = provider().sent("session.update").map((m) => (m.session as { audio: { input: object } }).audio.input);
    expect(first).toHaveProperty("transcription");
    expect(second).not.toHaveProperty("transcription");

    provider().answers = true;
    provider().confirmWithoutShowing();
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("shown later after all, not even an error that names our request cuts the talk", async () => {
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    provider().confirm();
    const answer = provider().startResponse();
    provider().refuse({ naming: false });
    provider().refuse();
    provider().sound(answer);
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
    expect(provider().sent("session.update")).toHaveLength(1);
    expect(provider().sent("response.cancel")).toHaveLength(0);
  });

  it("refused twice after it: the notice, and nothing else", async () => {
    call();
    await provider().open();
    provider().answers = false;
    provider().emitEvent(silent);
    provider().refuse();
    provider().refuse();
    provider().speak();
    await endsWithNotice("refused");
  });
});

describe("a service that leaves the instructions out and is not declared to", () => {
  it("is never heard: the notice at the deadline, and the team is told which option is missing", async () => {
    ownService("");
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    provider().speak();
    await pass(CONFIRMATION_DEADLINE_MS);
    expect(provider().sent("response.create")).toHaveLength(0);
    await endsWithNotice("instructions_not_shown");
  });

  it("at OpenAI, where the option does not exist, it is a confirmation that never came", async () => {
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    provider().speak();
    await pass(CONFIRMATION_DEADLINE_MS);
    await endsWithNotice("unconfirmed");
  });

  it("shown afterwards, in time: the call goes on", async () => {
    ownService("");
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    await pass(CONFIRMATION_DEADLINE_MS - 1);
    provider().confirm();
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
    expect(failed).not.toHaveBeenCalled();
  });

  it("shown once, a later request without an answer is not blamed on the option", async () => {
    ownService("");
    call();
    await provider().open();
    provider().confirmWithoutShowing();
    provider().confirm();
    await pass(500);
    provider().confirm({ instructions: PROVIDER_DEFAULT_INSTRUCTIONS });
    await pass(CONFIRMATION_DEADLINE_MS);
    await endsWithNotice("unconfirmed", ["ai"]);
  });

  it("in the middle of the call: cut and mute until they are shown again", async () => {
    ownService("");
    call();
    await provider().open();
    provider().confirm();
    await pass(500);
    line.forget();
    const answer = provider().startResponse();
    provider().emitEvent({ type: "session.updated", session: {} });
    provider().sound(answer);
    provider().speak();
    await pass(500);
    expect(line.heard()).toEqual([]);
    expect(provider().sent("session.update")).toHaveLength(2);
    provider().confirm();
    await pass(500);
    expect(line.heard()).toEqual(["ai"]);
  });
});

/** The rest of the file checks after every test that the instructions and the customer are not in the log. */
describe("the log of a failure", () => {
  const private_ = `${INSTRUCTIONS} ${CUSTOMER_NUMBER} ${CUSTOMER_WORDS}`;

  it("keeps the type, the code, the parameter and the id of a provider error, and nothing else", async () => {
    call();
    await provider().open();
    provider().emitEvent({
      type: "error",
      error: { type: "invalid_request_error", code: "invalid_value", param: "session.tools[0].name", event_id: "event_9f", message: private_, detail: { private_ } },
    });
    expect(logged()).toContain("type=invalid_request_error code=invalid_value param=session.tools[0].name event_id=event_9f");
  });

  it("does not take a text for a code, whatever the field", async () => {
    call();
    await provider().open();
    const fields = [INSTRUCTIONS, CUSTOMER_NUMBER, CUSTOMER_NUMBER.slice(1), "351-900-000-000", Number(CUSTOMER_NUMBER), CUSTOMER_WORDS, { private_ }];
    for (const value of fields) {
      provider().emitEvent({ type: "error", error: { type: value, code: value, param: value, event_id: value } });
      provider().emitEvent({ type: value as string });
    }
    expect(logged()).not.toMatch(/351.?900/);
  });

  it("a refused connection keeps the status and the code, not the text of the answer", async () => {
    call();
    const refusal = Object.assign(new EventEmitter(), { statusCode: 400 });
    provider().emit("unexpected-response", {}, refusal);
    refusal.emit("data", JSON.stringify({ error: { type: "invalid_request_error", code: "model_not_found", message: private_ } }));
    refusal.emit("end");
    expect(logged()).toContain("HTTP 400: type=invalid_request_error code=model_not_found");
    await endsWithNotice("connection");
  });

  it.each([
    ["a refused connection that is not JSON", () => {
      const refusal = Object.assign(new EventEmitter(), { statusCode: 502 });
      provider().emit("unexpected-response", {}, refusal);
      refusal.emit("data", private_);
      refusal.emit("end");
    }],
    ["an error of the connection", () => provider().emit("error", Object.assign(new Error(private_), { code: "ECONNRESET" }))],
    ["a reason to close", () => provider().emit("close", 1008, Buffer.from(private_))],
    ["an error of the line", () => line.emit("error", new Error(private_))],
  ])("%s", async (_, breaks) => {
    call();
    await provider().open();
    provider().confirm();
    breaks();
    await pass(200);
  });

  it.each([
    ["not JSON", private_],
    ["nothing", "null"],
    ["a number", CUSTOMER_NUMBER.slice(1)],
    ["sound that is a number", `{"type":"response.output_audio.delta","delta":${CUSTOMER_NUMBER.slice(1)}}`],
  ])("a message that cannot be read (%s) is dropped, and the call goes on", async (_, text) => {
    call();
    await provider().open();
    provider().confirm();
    expect(() => provider().emit("message", Buffer.from(text))).not.toThrow();
    await pass(200);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("a tool that fails with what the customer asked for", async () => {
    const breaks = async () => {
      throw new Error(private_);
    };
    call({ searchKnowledge: breaks, knowledgeSourceIdsPromise: Promise.resolve(["s"]), agenda: { listarTipos: breaks } as never });
    await provider().open();
    provider().confirm();
    const tools = [
      ["consultar_conhecimento", JSON.stringify({ pergunta: CUSTOMER_WORDS })],
      ["listar_tipos_de_atendimento", "{}"],
    ];
    for (const [name, args] of tools) {
      const id = provider().startResponse();
      provider().emitEvent({ type: "response.output_item.added", response_id: id, item: { type: "function_call", call_id: name, name } });
      provider().emitEvent({ type: "response.function_call_arguments.done", response_id: id, call_id: name, arguments: args });
      provider().finish(id);
    }
    await pass(200);
    expect(logged()).toMatch(/busca de conhecimento falhou/);
    expect(logged()).toMatch(/agenda \(listar_tipos_de_atendimento\) falhou/);
  });
});

describe("what the provider says before the confirmation", () => {
  it("is cancelled by id and never heard, nor acted upon", async () => {
    const executar = vi.fn(async () => "ok");
    call({ agenda: { listarTipos: executar } as never });
    await provider().open();
    provider().honoursCancel = false;
    const early = provider().startResponse();
    expect(provider().sent("response.cancel")).toEqual([expect.objectContaining({ response_id: early })]);
    provider().sound(early);
    provider().emitEvent({ type: "response.output_audio_transcript.done", response_id: early, transcript: "encerrar_chamada" });
    provider().emitEvent({
      type: "response.output_item.added",
      response_id: early,
      item: { type: "function_call", call_id: "f", name: "listar_tipos_de_atendimento" },
    });
    provider().emitEvent({ type: "response.function_call_arguments.done", response_id: early, call_id: "f", arguments: "{}" });
    provider().finish(early, [{ type: "function_call", name: "encerrar_chamada" }]);
    await pass(500);

    expect(line.heard()).toEqual([]);
    expect(line.hungUp).toBe(false);
    expect(transcript).not.toHaveBeenCalled();
    expect(executar).not.toHaveBeenCalled();
  });

  it("swapped order: a response born before the confirmation stays mute after it, and the greeting waits for its end", async () => {
    call();
    await provider().open();
    provider().honoursCancel = false;
    const early = provider().startResponse();
    provider().confirm();
    provider().sound(early);
    await pass(300);
    expect(line.heard()).toEqual([]);
    expect(provider().sent("response.create")).toHaveLength(0);
    provider().finish(early);
    await pass(300);
    expect(provider().sent("response.create")).toHaveLength(1);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("swapped order: sound that arrives before its `response.created`, and before the confirmation", async () => {
    call();
    await provider().open();
    const noise = Buffer.alloc(480, ULAW_WITHOUT_INSTRUCTIONS).toString("base64");
    provider().emitEvent({ type: "response.output_audio.delta", response_id: "ghost", delta: noise });
    provider().emitEvent({ type: "response.output_audio.delta", response_id: "ghost", delta: noise }); // one cancel is enough
    expect(provider().sent("response.cancel")).toEqual([expect.objectContaining({ response_id: "ghost" })]);
    provider().confirm();
    provider().emitEvent({ type: "response.output_audio.delta", response_id: "ghost", delta: noise });
    provider().emitEvent({ type: "response.created", response: { id: "ghost" } });
    provider().emitEvent({ type: "response.output_audio.delta", response_id: "ghost", delta: noise });
    await pass(300);
    expect(line.heard()).toEqual(["ai"]); // the greeting, and nothing of the ghost
  });

  it("swapped order: `session.created` after the confirmation does not lose the greeting", async () => {
    call();
    await provider().open({ announce: false });
    provider().answers = false;
    provider().confirm(); // the greeting is asked for, and has not started yet
    provider().emitEvent({ type: "session.created", session: { instructions: PROVIDER_DEFAULT_INSTRUCTIONS } });
    provider().speak(); // it starts now, with the configuration in doubt
    provider().answers = true;
    provider().confirm();
    await pass(300);
    expect(provider().sent("response.create")).toHaveLength(2);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("a response born without instructions that never ends does not leave the customer in silence", async () => {
    call();
    await provider().open();
    provider().honoursCancel = false;
    provider().startResponse();
    provider().confirm();
    await pass(CONFIRMATION_DEADLINE_MS);
    await endsWithNotice("unconfirmed");
  });
});

describe("a service that does not number its responses", () => {
  const sound = () =>
    provider().emitEvent({
      type: "response.output_audio.delta",
      delta: Buffer.alloc(480, ULAW_WITHOUT_INSTRUCTIONS).toString("base64"),
    });

  it("sound from before the confirmation is mute until its response ends, and the call goes on", async () => {
    call();
    await provider().open();
    provider().honoursCancel = false;
    sound();
    provider().confirm();
    sound();
    await pass(200);
    expect(line.heard()).toEqual([]);
    provider().emitEvent({ type: "response.done", response: {} });
    await pass(200);
    expect(line.heard()).toEqual(["ai"]);
  });
});

describe("refusal", () => {
  for (const naming of [true, false]) {
    const how = naming ? "naming the event" : "without `event_id`";

    it(`${how}: tried again without the transcription, and the call goes on when that is confirmed`, async () => {
      call();
      await provider().open();
      provider().refuse({ naming });
      provider().speak(); // the sound that arrives right after the first refusal
      const [first, second] = provider().sent("session.update") as unknown as Array<{
        session: { instructions: string; audio: { input: object } };
      }>;
      expect(first!.session.audio.input).toHaveProperty("transcription");
      expect(second!.session.audio.input).not.toHaveProperty("transcription");
      expect(second!.session.instructions).toContain(INSTRUCTIONS);
      expect(provider().sent("response.create")).toHaveLength(0);
      await pass(200);
      expect(line.heard()).toEqual([]);
      provider().confirm();
      await pass(200);
      expect(line.heard()).toEqual(["ai"]);
      expect(failed).not.toHaveBeenCalled();
    });

    it(`${how}, twice: the customer hears the notice at once and the team is told`, async () => {
      call();
      await provider().open();
      provider().refuse({ naming });
      provider().refuse({ naming });
      expect(failed).toHaveBeenCalledOnce();
      provider().speak();
      await endsWithNotice("refused");
    });
  }

  it("a late refusal of a request already replaced changes nothing", async () => {
    call();
    await provider().open();
    const first = provider().sent("session.update")[0]!.event_id;
    provider().refuse({ naming: false });
    provider().emitEvent({ type: "error", error: { event_id: first, message: "refused" } });
    expect(failed).not.toHaveBeenCalled();
    expect(provider().sent("session.update")).toHaveLength(2);
  });

  it("a refusal that arrives when ours are already shown in force changes nothing", async () => {
    call();
    await provider().open();
    provider().refuse({ naming: false });
    provider().confirm(); // the first request had been accepted after all
    provider().refuse({ naming: true });
    provider().refuse({ naming: false });
    await pass(200);
    expect(failed).not.toHaveBeenCalled();
    expect(line.heard()).toEqual(["ai"]);
  });

  it("an error about a cancellation is not a refusal of the configuration", async () => {
    call();
    await provider().open();
    provider().speak();
    provider().refuse({ naming: false }); // may be about either: asks again
    provider().refuse({ naming: false }); // still may be: the deadline decides
    provider().emitEvent({ type: "error", error: { event_id: provider().sent("response.cancel")[0]!.event_id } });
    expect(failed).not.toHaveBeenCalled();
    provider().confirm();
    await pass(200);
    expect(line.heard()).toEqual(["ai"]);
  });
});

describe("silence of the provider", () => {
  it("never confirmed, with the provider talking by itself: only the notice is heard", async () => {
    call();
    await provider().open();
    for (let t = 0; t < CONFIRMATION_DEADLINE_MS; t += 500) {
      provider().speak();
      await pass(500);
    }
    await endsWithNotice("unconfirmed");
  });

  it("total silence after opening", async () => {
    call();
    await provider().open({ announce: false });
    await pass(CONFIRMATION_DEADLINE_MS - 1);
    expect(failed).not.toHaveBeenCalled();
    await pass(1);
    await endsWithNotice("unconfirmed");
  });

  it("the connection never opens", async () => {
    call();
    await pass(CONFIRMATION_DEADLINE_MS);
    await endsWithNotice("connection");
  });

  it("the knowledge sources never answer", async () => {
    call({ knowledgeSourceIdsPromise: new Promise(() => undefined) });
    await provider().open();
    await pass(CONFIRMATION_DEADLINE_MS);
    await endsWithNotice("unconfirmed");
  });

  it("the customer hangs up after waiting in silence: the team is told; after a moment, it is not", async () => {
    call();
    await provider().open();
    await pass(1_000);
    line.emit("close");
    expect(ended).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();

    call();
    await provider().open();
    await pass(4_000);
    line.emit("close");
    expect(ended).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledOnce();
    expect(failed.mock.invocationCallOrder[0]).toBeLessThan(ended.mock.invocationCallOrder[1]!);
  });

  it("the deadline does not touch a call that was confirmed", async () => {
    call();
    await provider().open();
    provider().confirm();
    await pass(CONFIRMATION_DEADLINE_MS * 3);
    expect(failed).not.toHaveBeenCalled();
    expect(line.hungUp).toBe(false);
  });
});

describe("in the middle of the call", () => {
  async function talking() {
    call();
    await provider().open();
    provider().confirm();
    await pass(300);
    expect(line.heard()).toEqual(["ai"]);
  }

  for (const type of ["session.updated", "session.created"]) {
    it(`${type} with other instructions: the sound is cut, the configuration is asked for again and the call resumes`, async () => {
      await talking();
      const before = provider().startResponse();
      provider().sound(before, 2_000);
      provider().inForce = { instructions: PROVIDER_DEFAULT_INSTRUCTIONS };
      provider().emitEvent({ type, session: provider().inForce });
      expect(provider().sent("response.cancel")).toEqual([expect.objectContaining({ response_id: before })]);
      line.forget();
      provider().speak();
      line.customerSpeaks();
      await pass(500);
      expect(line.heard()).toEqual([]);
      expect(provider().received.at(-1)!.type).not.toBe("input_audio_buffer.append");

      const again = provider().sent("session.update").at(-1) as unknown as {
        session: { instructions: string; audio: { output: object } };
      };
      expect(provider().sent("session.update")).toHaveLength(2);
      expect(again.session.instructions).toContain(INSTRUCTIONS);
      // The provider does not accept a voice once it has spoken.
      expect(again.session.audio.output).not.toHaveProperty("voice");

      const asked = provider().sent("response.create").length;
      provider().confirm();
      expect(provider().sent("response.create")).toHaveLength(asked + 1);
      expect(provider().received.at(-1)!.type).toBe("input_audio_buffer.append");
      await pass(300);
      expect(line.heard()).toEqual(["ai"]);
    });
  }

  it("what is left of a response cut by the loss stays mute after the new confirmation", async () => {
    await talking();
    provider().honoursCancel = false;
    const cut = provider().startResponse();
    provider().emitEvent({ type: "session.updated", session: { instructions: "other" } });
    line.forget();
    provider().confirm();
    provider().sound(cut, 500);
    await pass(300);
    expect(line.heard()).toEqual([]);
    provider().sound(cut);
    provider().finish(cut);
    await pass(300);
    expect(line.heard()).toEqual(["ai"]); // the response asked for to resume
  });

  it("a person who was talking when the configuration was lost does not stop the silence watch", async () => {
    vi.stubEnv("VOICE_SILENCE_SECONDS", "5");
    await talking();
    provider().emitEvent({ type: "input_audio_buffer.speech_started" });
    provider().emitEvent({ type: "session.updated", session: { instructions: "other" } });
    provider().confirm();
    const asked = provider().sent("response.create").length;
    await pass(5_100);
    expect(provider().sent("response.create")).toHaveLength(asked + 1);
  });

  it("the new configuration is never confirmed: notice and end", async () => {
    await talking();
    provider().emitEvent({ type: "session.created", session: { instructions: PROVIDER_DEFAULT_INSTRUCTIONS } });
    await pass(CONFIRMATION_DEADLINE_MS);
    await endsWithNotice("unconfirmed", ["ai"]);
  });

  it("the provider drops the connection: notice and end", async () => {
    await talking();
    provider().emit("close", 1006, "");
    await endsWithNotice("connection", ["ai"]);
  });

  it("the connection breaks with an error: notice and end", async () => {
    await talking();
    provider().emit("error", new Error("ECONNRESET"));
    provider().emit("close", 1006, "");
    await endsWithNotice("connection", ["ai"]);
  });

  it("the goodbye already said is played to the end when the provider closes after it", async () => {
    await talking();
    const bye = provider().startResponse();
    provider().sound(bye, 400);
    provider().finish(bye, [{ type: "function_call", name: "encerrar_chamada" }]);
    provider().emit("close", 1000, "");
    await pass(200);
    expect(line.hungUp).toBe(false);
    await pass(400);
    expect(line.hungUp).toBe(true);
    expect(line.heard()).toEqual(["ai"]);
    expect(failed).not.toHaveBeenCalled();
  });

  it("an ordinary error without `event_id` does not disturb a confirmed call", async () => {
    await talking();
    provider().refuse({ naming: false });
    provider().speak();
    await pass(300);
    expect(provider().sent("session.update")).toHaveLength(1);
    expect(line.heard()).toEqual(["ai"]);
  });

  it("the result of a tool that ends while the configuration is in doubt is answered after the confirmation", async () => {
    let found: (r: { trechos: never[] }) => void = () => undefined;
    call({
      knowledgeSourceIdsPromise: Promise.resolve(["k"]),
      searchKnowledge: () => new Promise((ok) => (found = ok)),
    });
    await provider().open();
    provider().confirm();
    const asks = provider().startResponse();
    provider().emitEvent({
      type: "response.output_item.added",
      response_id: asks,
      item: { type: "function_call", call_id: "f", name: "consultar_conhecimento" },
    });
    provider().emitEvent({
      type: "response.function_call_arguments.done",
      response_id: asks,
      call_id: "f",
      arguments: '{"pergunta":"price"}',
    });
    provider().finish(asks);
    provider().emitEvent({ type: "session.updated", session: { instructions: "other" } });
    const asked = provider().sent("response.create").length;
    found({ trechos: [] });
    await pass(20);
    expect(provider().sent("response.create")).toHaveLength(asked);
    provider().confirm();
    expect(provider().sent("response.create")).toHaveLength(asked + 1);
  });
});

describe("the notice", () => {
  /** A phrase: any sound that is not constant. */
  const phrase = (ms: number) => {
    const pcm = Buffer.alloc(ms * 16);
    for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE((i % 200) - 100, i);
    return pcm;
  };

  it("plays the phrase it is given to the end, and only then hangs up", async () => {
    call({ failureAudio: async () => phrase(1_000) });
    await provider().open();
    provider().refuse();
    provider().refuse();
    await pass(900);
    expect(line.hungUp).toBe(false);
    await pass(300);
    expect(line.heard()).toEqual(["notice"]);
    expect(line.hungUp).toBe(true);
  });

  it.each([
    ["nothing", async () => null],
    ["an error", async () => Promise.reject(new Error("no voice"))],
    ["silence, forever", () => new Promise<null>(() => undefined)],
  ])("falls back to a tone when the phrase source gives %s", async (_what, failureAudio) => {
    call({ failureAudio });
    await provider().open();
    provider().refuse();
    provider().refuse();
    await pass(3_000);
    await endsWithNotice("refused");
  });

  it("the customer hangs up during the notice: the call ends once", async () => {
    call();
    await pass(CONFIRMATION_DEADLINE_MS + 200);
    line.emit("close");
    await pass(5_000);
    expect(ended).toHaveBeenCalledOnce();
  });
});

describe("any order of events", () => {
  /** Small seeded generator: a failure is reproducible by its seed. */
  function random(seed: number) {
    let state = seed + 1;
    return (max: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % max;
    };
  }

  it("150 random calls: never the AI without the instructions, and never silence without an end", async () => {
    let talked = 0;
    for (let seed = 0; seed < 150; seed += 1) {
      const pick = random(seed);
      for (const spy of [ended, failed]) spy.mockClear();
      call({ falaPrimeiro: pick(2) === 0 });
      const p = provider();
      const live: string[] = [];
      const steps: Array<() => unknown> = [
        () => p.open({ announce: pick(2) === 0 }),
        () => p.confirm(),
        () => p.confirm(),
        () => p.confirm({ instructions: PROVIDER_DEFAULT_INSTRUCTIONS }),
        () => p.emitEvent({ type: "session.created", session: (p.inForce = { instructions: PROVIDER_DEFAULT_INSTRUCTIONS }) }),
        () => p.refuse({ naming: pick(2) === 0 }),
        () => live.push(p.startResponse()),
        () => live.push(p.startResponse()),
        () => live.length > 0 && p.sound(live[pick(live.length)]!),
        () => live.length > 0 && p.sound(live[pick(live.length)]!),
        () => live.length > 0 && p.finish(live[pick(live.length)]!),
        () => (p.honoursCancel = !p.honoursCancel),
        () => line.customerSpeaks(),
        () => pass(pick(1_500)),
      ];
      await p.open();
      for (let i = 0; i < 25; i += 1) await steps[1 + pick(steps.length - 1)]!();
      expect(line.heard(), `seed ${seed}`).not.toContain("ai-without-instructions");
      if (line.heard().includes("ai")) talked += 1;

      // From here on the provider says nothing more: the call is either working or it ends.
      await pass(CONFIRMATION_DEADLINE_MS + 6_000);
      expect(line.heard(), `seed ${seed}`).not.toContain("ai-without-instructions");
      const working = p.inForce.instructions !== PROVIDER_DEFAULT_INSTRUCTIONS && failed.mock.calls.length === 0;
      expect(working || (line.hungUp && line.heard().at(-1) === "notice"), `seed ${seed}`).toBe(true);
      bridge.close();
    }
    // The generator has to reach calls that work, or the property above proves nothing.
    expect(talked).toBeGreaterThan(20);
  }, 60_000);
});
