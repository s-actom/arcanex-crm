/**
 * A message of the provider that lacks what it should carry is left out. The worker answers every
 * call in one process, and an exception thrown while a message is handled ends the process: one bad
 * call would hang up on all the others.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("ws", async () => ({ default: (await import("./fake-realtime-provider")).FakeRealtimeProvider }));

import { AudioSocketCallBridge } from "./audioSocketBridge";
import { CUSTOMER_NUMBER, CUSTOMER_WORDS, FakeLine, FakeRealtimeProvider, logged } from "./fake-realtime-provider";

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const calls: Array<{ line: FakeLine; bridge: AudioSocketCallBridge; provider: FakeRealtimeProvider; said: unknown[]; ended: ReturnType<typeof vi.fn> }> = [];

async function talking() {
  const line = new FakeLine();
  const said: unknown[] = [];
  const ended = vi.fn();
  const bridge = new AudioSocketCallBridge(line as never, {
    callId: `call-${calls.length + 1}`,
    organizationId: "o",
    agentInstructions: "COMPANY RULES",
    voice: "marin",
    voiceSpeed: 1,
    apiKey: "test",
    onTranscriptTurn: ({ text }) => said.push(text),
    onCallEnded: ended,
    knowledgeSourceIdsPromise: Promise.resolve([]),
    searchKnowledge: async () => ({ trechos: [] }),
  });
  const provider = FakeRealtimeProvider.last;
  await provider.open();
  provider.confirm();
  calls.push({ line, bridge, provider, said, ended });
  return calls.at(-1)!;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("VOICE_SILENCE_SECONDS", "");
  for (const level of ["info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => {
  for (const { bridge } of calls.splice(0)) bridge.close();
  const written = logged();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const secret of ["COMPANY RULES", CUSTOMER_NUMBER, CUSTOMER_WORDS]) expect(written).not.toContain(secret);
});

const FIELDS = ["transcript", "delta", "item", "response", "session", "error", "arguments", "call_id", "response_id", "event_id"];
const words = `${CUSTOMER_WORDS} ${CUSTOMER_NUMBER}`;
const SHAPES: Array<Record<string, unknown>> = [
  {},
  ...[null, 7, words, "null", '{"pergunta":7}', [null], [words], {}, { id: null, output: null, usage: null }].map((value) =>
    Object.fromEntries(FIELDS.map((field) => [field, value])),
  ),
  ...[[null], [7, words], words, 7, {}].map((output) => ({ response: { id: "r", output, usage: { input_token_details: null } } })),
];

it.each([
  "session.created",
  "session.updated",
  "response.created",
  "input_audio_buffer.speech_started",
  "input_audio_buffer.speech_stopped",
  "response.output_audio.delta",
  "response.output_audio_transcript.done",
  "input_audio_buffer.committed",
  "conversation.item.input_audio_transcription.completed",
  "response.output_item.added",
  "response.function_call_arguments.done",
  "response.done",
  "error",
  "a type that does not exist",
])("%s, broken in every way: nothing is thrown, this call goes on and so does the other", async (type) => {
  const other = await talking();
  const broken = await talking();
  const inTheConversation = { response_id: "r", call_id: "f" };
  for (const shape of SHAPES) {
    for (const known of [{}, inTheConversation]) {
      // The AI is answering, and one of its tool calls waits for the arguments.
      broken.provider.emitEvent({ type: "response.created", response: { id: "r" } });
      broken.provider.emitEvent({ type: "response.output_item.added", item: { type: "function_call", call_id: "f", name: "consultar_conhecimento" } });
      expect(() => broken.provider.emitEvent({ ...shape, ...known, type }), JSON.stringify(shape)).not.toThrow();
      await pass(0);
    }
  }
  for (const text of ["null", "7", '"text"', "[null]", "{", ""]) {
    expect(() => broken.provider.emit("message", Buffer.from(text))).not.toThrow();
  }
  // The response the broken ones left open is over, and the configuration they took away is back.
  broken.provider.emitEvent({ type: "response.done", response: { id: "r" } });
  broken.provider.emitEvent({ type: "response.done", response: {} });
  broken.provider.confirm();
  await pass(500);
  for (const { line, provider, said, ended } of [broken, other]) {
    line.forget();
    provider.speak();
    await pass(500);
    expect(line.heard()).toContain("ai"); // after what is left of a text that was taken for sound
    expect(ended).not.toHaveBeenCalled();
    expect(said.every((text) => typeof text === "string")).toBe(true);
  }
});

it("a null item does not hide the request to end the call that comes next to it", async () => {
  const { provider, line } = await talking();
  provider.emitEvent({ type: "response.created", response: { id: "r" } });
  provider.emitEvent({ type: "response.done", response: { id: "r", output: [null, { type: "function_call", name: "encerrar_chamada" }] } });
  await pass(5_000);
  expect(line.hungUp).toBe(true);
});

it("what fails on the way is written with its type, and never with what it carried", async () => {
  const { bridge, provider, line } = await talking();
  Object.assign(bridge, { ctx: { onTranscriptTurn: () => { throw new Error(words); }, onCallEnded: () => undefined, callId: "c" } });
  provider.emitEvent({ type: "conversation.item.input_audio_transcription.completed", transcript: words });
  expect(console.error).toHaveBeenLastCalledWith("[realtime] call=c message of the provider left out: type=Error");
  provider.speak();
  await pass(500);
  expect(line.heard()).toEqual(["ai"]);
});
