/**
 * S02 / N1: a broadcast on a topic without `private` is open to anyone holding the anon key.
 *
 * `alerts-platform`, `tenant-agents-<org>` and `tenant-health-<org>` had listeners and no publisher;
 * `org:<org>:queue` had a publisher, with a conversation id and a handoff reason, and no listener.
 * All four were removed. A new one needs `realtime.messages` policies, which this product does not ship.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const arquivos = ["app", "lib", "hooks", "components", "workers"].flatMap((raiz) =>
  (readdirSync(raiz, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => join(raiz, f)),
);

describe("canais broadcast sem dono", () => {
  it("no source file names any of the four removed topics", () => {
    const topicos = /alerts-platform|tenant-agents-|tenant-health-|[`"']org:\$\{[^}]+\}:queue/;
    expect(arquivos.length).toBeGreaterThan(1000);
    expect(arquivos.filter((f) => topicos.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});

/**
 * Any NEW channel without `private`, not only the four removed names.
 *
 * DECISION on `webchat-visitante:<org>:<session>:<visitor>` (lib/channels/webchat/saidas-ao-vivo.ts): it stays public.
 * Both ends are the server; the broadcast has an empty payload and only wakes a stream that then reads the database.
 * Whoever knows the three ids can learn when a reply left, or wake that stream early; nobody reads content.
 * `hooks/realtime/useRealtimeChannel.ts` is the generic subscriber: its broadcast option must stay unused.
 */
const DECIDIDOS = ["lib/channels/webchat/saidas-ao-vivo.ts", "hooks/realtime/useRealtimeChannel.ts"];

const usaBroadcast = (fonte: string) =>
  /\.on\(\s*["'`](broadcast|presence)["'`]|\btype:\s*["'`]broadcast["'`]|\bconfig:\s*\{\s*(broadcast|presence)\b|\bbroadcast:\s*\{\s*event\b|\.httpSend\(|realtime\/v1\/api\/broadcast/.test(fonte);

const semPrivate = (fonte: string) =>
  usaBroadcast(fonte) &&
  (fonte.match(/\bprivate:\s*true\b/g)?.length ?? 0) < Math.max(1, fonte.match(/\.channel\(/g)?.length ?? 0);

describe("um canal broadcast ou presence novo nasce private", () => {
  it.each([
    `sb.channel(x).send({ type: "broadcast", event: "e", payload: {} })`,
    `sb.channel(x).on("presence", { event: "sync" }, f).subscribe()`,
    `sb.channel(x, { config: { broadcast: { ack: true } } })`,
    `useRealtimeChannel({ name: "x", broadcast: { event: "e" } })`,
    `sb.channel(a, { config: { private: true } }); sb.channel(b).send({ type: "broadcast" })`,
  ])("o detetor acusa: %s", (fonte) => {
    expect(semPrivate(fonte)).toBe(true);
  });

  it("o detetor aceita um canal private", () => {
    expect(semPrivate(`sb.channel(x, { config: { private: true } }).on("broadcast", f, g)`)).toBe(false);
  });

  it("nenhum ficheiro fora da decisão escrita abre um sem private", () => {
    expect(arquivos.filter((f) => !DECIDIDOS.includes(f) && semPrivate(readFileSync(f, "utf8")))).toEqual([]);
  });

  it("os dois ficheiros decididos existem e ainda usam broadcast", () => {
    expect(DECIDIDOS.filter((f) => !usaBroadcast(readFileSync(f, "utf8")))).toEqual([]);
  });
});
