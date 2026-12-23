/**
 * TEST DOUBLE of the voice provider and of the telephone line. Not loaded by the worker.
 *
 * The provider keeps the state the documentation describes: a session starts with the provider's
 * own instructions, `session.updated` shows the configuration in force, and a response speaks with
 * the instructions in force WHEN IT WAS CREATED. Each kind of speech has its own sample value, so a
 * test asks the only question that matters: what did the customer hear?
 */
import { EventEmitter } from "node:events";
import { inspect } from "node:util";

import { linearToUlawSample, ulawToLinearSample } from "@/lib/voip/ulaw";

export const PROVIDER_DEFAULT_INSTRUCTIONS = "You are a helpful assistant.";

/** One byte of speech without the company's instructions, for tests that write the event by hand. */
export const ULAW_WITHOUT_INSTRUCTIONS = linearToUlawSample(-9_000);
const ULAW_OF_THE_COMPANY = linearToUlawSample(5_000);
const SAMPLE_WITHOUT_INSTRUCTIONS = ulawToLinearSample(ULAW_WITHOUT_INSTRUCTIONS);

/** The telephone number and the words of the customer in every double: neither may reach the log. */
export const CUSTOMER_NUMBER = "+351900000000";
export const CUSTOMER_WORDS = "my card was stolen";

/** Everything the worker wrote to a console that the test is spying on, errors with all they carry. */
export function logged(): string {
  return (["log", "info", "warn", "error"] as const)
    .flatMap((level) => (console[level] as unknown as { mock?: { calls: unknown[][] } }).mock?.calls ?? [])
    .map((args) => inspect(args, { depth: 8 }))
    .join("\n");
}

type Message = Record<string, unknown> & { type: string };
type Session = Record<string, unknown> & { instructions?: string };

export class FakeRealtimeProvider extends EventEmitter {
  static readonly OPEN = 1;
  static last: FakeRealtimeProvider;

  readyState = 0;
  readonly received: Message[] = [];
  inForce: Session = { instructions: PROVIDER_DEFAULT_INSTRUCTIONS };
  /** `false`: a `response.cancel` changes nothing, as with a provider that is slow or broken. */
  honoursCancel = true;
  /** `true`: every `response.create` is answered with speech at once. */
  answers = true;
  private responses = 0;
  private readonly speaking = new Map<string, number>();

  constructor() {
    super();
    FakeRealtimeProvider.last = this;
  }

  // ─── what the bridge does to the provider ────────────────────────────────
  send(text: string) {
    const message = JSON.parse(text) as Message;
    this.received.push(message);
    if (message.type === "response.create" && this.answers) this.speak();
    if (message.type === "response.cancel" && this.honoursCancel) this.cancelled(message.response_id as string);
  }

  close() {
    this.readyState = 3;
  }

  // ─── what a test makes the provider do ───────────────────────────────────
  emitEvent(event: Message) {
    this.emit("message", Buffer.from(JSON.stringify(event)));
  }

  async open({ announce = true } = {}) {
    this.readyState = FakeRealtimeProvider.OPEN;
    this.emit("open");
    if (announce) this.emitEvent({ type: "session.created", session: this.inForce });
    await Promise.resolve(); // the bridge waits for the knowledge sources before it configures
    await Promise.resolve();
  }

  sent(type: string): Message[] {
    return this.received.filter((m) => m.type === type);
  }

  /** Puts the last configuration asked for in force and shows it. */
  confirm(session: Session = { ...this.inForce, ...(this.sent("session.update").at(-1)?.session as Session) }) {
    this.inForce = session;
    this.emitEvent({ type: "session.updated", session });
  }

  /** The same, from a compatible service whose `session.updated` leaves the instructions out. */
  confirmWithoutShowing(more: Record<string, unknown> = {}) {
    this.inForce = this.sent("session.update").at(-1)?.session as Session;
    this.emitEvent({ type: "session.updated", session: { type: "realtime" }, ...more });
  }

  /** The text of a refusal repeats what was sent, as real ones do. */
  refuse({ naming = true } = {}) {
    const request = this.sent("session.update").at(-1);
    const instructions = (request?.session as Session | undefined)?.instructions;
    const message = `refused: "${instructions}" for ${CUSTOMER_NUMBER}, who said "${CUSTOMER_WORDS}"`;
    this.emitEvent({
      type: "error",
      error: { type: "invalid_request_error", code: "invalid_value", message, event_id: naming ? request?.event_id : null },
    });
  }

  /** Starts a response with the instructions in force now; its sound may be sent later. */
  startResponse(): string {
    const id = `resp_${++this.responses}`;
    const company = this.inForce.instructions !== PROVIDER_DEFAULT_INSTRUCTIONS;
    this.speaking.set(id, company ? ULAW_OF_THE_COMPANY : ULAW_WITHOUT_INSTRUCTIONS);
    this.emitEvent({ type: "response.created", response: { id } });
    return id;
  }

  sound(id: string, ms = 60) {
    const sample = this.speaking.get(id);
    if (sample === undefined) return;
    this.emitEvent({
      type: "response.output_audio.delta",
      response_id: id,
      delta: Buffer.alloc(ms * 8, sample).toString("base64"),
    });
  }

  finish(id: string, output: unknown[] = []) {
    if (!this.speaking.delete(id)) return;
    this.emitEvent({ type: "response.done", response: { id, status: "completed", output } });
  }

  speak(ms = 60): string {
    const id = this.startResponse();
    this.sound(id, ms);
    this.finish(id);
    return id;
  }

  private cancelled(id: string | undefined) {
    const target = id ?? [...this.speaking.keys()].at(-1);
    if (target === undefined || !this.speaking.delete(target)) return;
    this.emitEvent({ type: "response.done", response: { id: target, status: "cancelled", output: [] } });
  }
}

export type Heard = "ai-without-instructions" | "ai" | "notice";

/** The Asterisk side of the call: keeps every frame, in order. */
export class FakeLine extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  hungUp = false;
  private readonly frames: Buffer[] = [];

  setNoDelay() {}
  destroy() {}
  write(frame: Buffer) {
    if (!this.hungUp) this.frames.push(frame);
    return true;
  }
  end() {
    this.hungUp = true;
  }

  /** 20 ms of the customer talking. */
  customerSpeaks() {
    this.emit("data", Buffer.concat([Buffer.from([0x10, 0x01, 0x40]), Buffer.alloc(320, 1)]));
  }

  /** From here on, only what is new counts. */
  forget() {
    this.frames.length = 0;
  }

  /** What the customer heard, without the silences and without repeats. */
  heard(): Heard[] {
    const kinds = this.frames.flatMap((frame): Heard[] => {
      const samples = new Set<number>();
      for (let i = 3; i + 1 < frame.length; i += 2) samples.add(frame.readInt16LE(i));
      samples.delete(0);
      if (samples.size === 0) return [];
      // The fake speech is one constant sample (two where kinds meet); a real recording or tone is not.
      if (samples.size > 2) return ["notice"];
      return samples.has(SAMPLE_WITHOUT_INSTRUCTIONS) ? ["ai-without-instructions"] : ["ai"];
    });
    return kinds.filter((kind, i) => kind !== kinds[i - 1]);
  }
}

/** For doubles that only record `send`: the provider confirms the configuration it was last asked for. */
export function confirmSession(ws: EventEmitter & { send: { mock: { calls: unknown[][] } } }) {
  const asked = ws.send.mock.calls
    .map(([text]) => JSON.parse(text as string) as Message)
    .filter((m) => m.type === "session.update")
    .at(-1);
  ws.emit("message", Buffer.from(JSON.stringify({ type: "session.updated", session: asked?.session })));
}
