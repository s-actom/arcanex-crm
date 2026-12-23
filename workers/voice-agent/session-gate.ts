/**
 * Decides whether what the voice provider says may reach the customer.
 *
 * The rule: only a response created while the company's instructions are in force. From the
 * provider's reference (OpenAI Realtime API, read on 2026-12-23):
 * - a session starts with the provider's own default instructions, shown in `session.created`;
 * - `session.updated` shows the full configuration in force, and does not name the request;
 * - an `error` may come without the `event_id` of what caused it, so its absence proves nothing.
 * Hence the only proof is a configuration that shows our instructions. Everything else is a "no".
 */

/** Some services rearrange white space; the words have to be the same. */
function sameText(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Events carry the id of their response; a service that omits it gets one shared key. */
function keyOf(responseId: unknown): string {
  return typeof responseId === "string" ? responseId : "";
}

export class SessionGate {
  private expected: string | null = null;
  private inForce = false;
  private readonly running = new Set<string>();
  private readonly trusted = new Set<string>();
  /** Born without the instructions and not over yet: never heard, whatever is confirmed later. */
  private readonly unwanted = new Set<string>();

  /** The company's instructions are in force. */
  get confirmed(): boolean {
    return this.inForce;
  }

  /**
   * The conversation can go on: instructions in force, and no response from before them still running
   * (the provider refuses a new one meanwhile).
   */
  get open(): boolean {
    return this.inForce && ![...this.unwanted].some((key) => this.running.has(key));
  }

  /** The company's instructions, as they are asked of the provider. */
  expect(instructions: string): void {
    this.expected = sameText(instructions);
  }

  /** The provider shows the configuration in force. Returns the responses to cancel. */
  shown(session: unknown): string[] {
    const instructions = (session as { instructions?: unknown } | null | undefined)?.instructions;
    if (typeof instructions === "string" && sameText(instructions) === this.expected) {
      this.inForce = true;
      return [];
    }
    this.inForce = false;
    this.trusted.clear();
    const cut = [...this.running].filter((key) => !this.unwanted.has(key));
    for (const key of cut) this.unwanted.add(key);
    return cut;
  }

  /** `response.created`. Returns whether the customer may hear it. */
  started(responseId: unknown): boolean {
    const key = keyOf(responseId);
    this.running.add(key);
    if (this.inForce && !this.unwanted.has(key)) {
      this.trusted.add(key);
      return true;
    }
    this.unwanted.add(key);
    return false;
  }

  /** `response.done`. */
  ended(responseId: unknown): void {
    const key = keyOf(responseId);
    this.running.delete(key);
    this.unwanted.delete(key);
  }

  /** May this response reach the customer, the transcript or the tools? */
  allows(responseId: unknown): boolean {
    if (responseId === undefined) return this.open;
    return this.inForce && this.trusted.has(keyOf(responseId));
  }

  /** Something of a response never announced, before the confirmation. `true` = new: cancel it. */
  strayed(responseId: unknown): boolean {
    const key = keyOf(responseId);
    if (this.inForce || this.unwanted.has(key)) return false;
    this.unwanted.add(key);
    // Its id tells it apart from what comes later. Without one, only its end does.
    if (key === "") this.running.add(key);
    return true;
  }
}
