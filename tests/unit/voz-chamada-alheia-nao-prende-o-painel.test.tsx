/**
 * The salesperson's screen holds one call. A call that is not theirs, already answered by the AI or
 * by a colleague, must never take that place: with it taken, the next WhatsApp call does not show
 * its banner and the call button stays off. The voice worker writes to its AI calls every 30 s to
 * show that they are alive, and each of those writes reaches this screen as one more event.
 *
 * The provider, the hook, the banner and the button are the real ones. Only the network, Realtime
 * and the browser audio are doubles.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spy = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  onChange: null as ((payload: unknown) => void) | null,
}));

vi.mock("@/lib/api/client", () => ({ apiClient: { get: spy.get, post: spy.post, delete: vi.fn() } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (options: { onChange?: (payload: unknown) => void }) => {
    spy.onChange = options.onChange ?? null;
    return { status: "SUBSCRIBED" };
  },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/app/providers", () => ({ Providers: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/lib/supabase/browser", () => ({
  createClient: () => ({ auth: { refreshSession: vi.fn() } }),
  resetRealtimeAuthentication: vi.fn(),
}));
vi.mock("@/hooks/contacts/useContact", () => ({ useContact: () => ({ data: undefined }) }));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({
  useVoiceSessionStatus: () => ({ data: { configured: true, paired: true } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));

import { DialButton } from "@/components/voice/DialButton";
import { VoiceCallProvider } from "@/components/voice/VoiceCallContext";
import { AuthProvider } from "@/hooks/auth/AuthProvider";
import { RECONCILIAR_CHAMADA_MS } from "@/hooks/voice/useVoiceCallSession";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";

const ME = "22222222-2222-4222-8222-222222222222";
const COLLEAGUE = "33333333-3333-4333-8333-333333333333";
type Row = Record<string, unknown>;

const call = (id: string, over: Row = {}): Row => ({
  id,
  contact_id: null,
  direction: "inbound",
  peer_phone: "553198966398",
  status: "ringing",
  end_reason: null,
  started_at: "2026-12-23T10:00:00.000Z",
  answered_at: null,
  owner_user_id: null,
  created_by: null,
  ...over,
});
const ANSWERED = { status: "connected", answered_at: "2026-12-23T10:00:05.000Z" };
const byAi = (id: string, over: Row = {}) => call(id, { provider: "sip", handled_by: "ai", ...over });
const fromWhatsApp = (id: string, over: Row = {}) => call(id, { provider: "wacalls", ...over });

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
async function arrives(...rows: Row[]) {
  for (const row of rows) {
    await act(async () => spy.onChange?.({ new: row }));
    await settle();
  }
}

async function open() {
  const user = { id: ME, email: "q@e.com", full_name: "Q", avatar_url: null, is_platform_admin: false, idioma: "pt-BR", organizations: [] } as AuthUser;
  const activeOrg: ActiveOrg = { orgId: "11111111-1111-4111-8111-111111111111", name: "Org", role: "agent" };
  render(
    <AuthProvider user={user} activeOrg={activeOrg}>
      <VoiceCallProvider>
        <DialButton contactId="44444444-4444-4444-8444-444444444444" hasPhone />
      </VoiceCallProvider>
    </AuthProvider>,
  );
  await settle();
}

const dial = () => screen.getByTestId("acao-chamar");
const banner = () => screen.queryByRole("alertdialog", { name: "Chamada de voz recebida" });
const panel = () => screen.queryByRole("button", { name: "Encerrar chamada" });

/** What the salesperson must be able to do while calls of others are going on. */
async function theLineIsFree(next = "w1") {
  expect(dial()).toBeEnabled();
  expect(dial()).toHaveTextContent("Chamar");
  expect(banner()).toBeNull();
  expect(panel()).toBeNull();
  await arrives(fromWhatsApp(next));
  expect(banner(), "the WhatsApp call rings and the screen does not show it").toBeVisible();
  await arrives(fromWhatsApp(next, { status: "ended", end_reason: "timeout" }));
  expect(dial()).toBeEnabled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  window.sessionStorage.clear();
  spy.get.mockResolvedValue({ data: [] });
});
afterEach(() => vi.useRealTimers());

describe("calls the AI is answering", () => {
  it("one going on", async () => {
    await open();
    await arrives(byAi("a1"), byAi("a1", ANSWERED));
    await theLineIsFree();
  });

  it("two going on, and the first one ends", async () => {
    await open();
    await arrives(byAi("a1"), byAi("a1", ANSWERED), byAi("a2"), byAi("a2", ANSWERED));
    await arrives(byAi("a1", { ...ANSWERED, status: "ended", end_reason: "user_ended" }));
    await theLineIsFree();
  });

  it("the same, and the worker renews the second one", async () => {
    await open();
    await arrives(byAi("a1"), byAi("a1", ANSWERED), byAi("a2"), byAi("a2", ANSWERED));
    await arrives(byAi("a1", { ...ANSWERED, status: "ended", end_reason: "user_ended" }), byAi("a2", ANSWERED));
    await theLineIsFree();
    await arrives(byAi("a2", ANSWERED));
    await theLineIsFree("w2");
  });

  it("a renewal while the WhatsApp call rings does not take its banner away", async () => {
    await open();
    await arrives(byAi("a1", ANSWERED), fromWhatsApp("w1"), byAi("a1", ANSWERED));
    expect(banner()).toBeVisible();
  });

  it("the AI is dialling to somebody, and it has not been answered yet", async () => {
    await open();
    await arrives(byAi("a1", { direction: "outbound" }));
    await theLineIsFree();
  });

  it("the page opens with one going on, and a WhatsApp call ringing behind it", async () => {
    spy.get.mockResolvedValue({ data: [byAi("a1", ANSWERED), fromWhatsApp("w1")] });
    await open();
    expect(banner()).toBeVisible();
  });

  it("the page opens with only that one going on", async () => {
    spy.get.mockResolvedValue({ data: [byAi("a1", ANSWERED)] });
    await open();
    await theLineIsFree();
  });

  it("Realtime loses the news that the AI answered: the check with the server frees the line", async () => {
    await open();
    await arrives(byAi("a1"));
    spy.get.mockResolvedValue({ data: [byAi("a1", ANSWERED)] });
    await act(async () => void (await vi.advanceTimersByTimeAsync(RECONCILIAR_CHAMADA_MS)));
    await theLineIsFree();
  });
});

describe("the list of the server, which is a picture of a moment ago", () => {
  const ringingInTheList = { data: [fromWhatsApp("w0")] };

  it("answered by a colleague before the list of the start arrives: it does not ring again", async () => {
    let reply!: (list: unknown) => void;
    spy.get.mockReturnValue(new Promise((resolve) => (reply = resolve)));
    await open();
    await arrives(fromWhatsApp("w0", { ...ANSWERED, owner_user_id: COLLEAGUE }));
    await act(async () => reply(ringingInTheList));
    expect(banner()).toBeNull();
    await theLineIsFree();
  });

  it("answered by me somewhere else in the meantime: the panel shows", async () => {
    await open();
    await arrives(fromWhatsApp("w0", ANSWERED), fromWhatsApp("w0", { ...ANSWERED, owner_user_id: ME }));
    expect(panel()).toBeVisible();
  });

  it.each([
    ["the AI answers the call that was ringing", byAi("a1"), byAi("a1", ANSWERED)],
    ["the caller gives up", byAi("a1"), byAi("a1", { status: "ended", end_reason: "timeout" })],
    ["my call ends", fromWhatsApp("mine", { ...ANSWERED, owner_user_id: ME }), fromWhatsApp("mine", { status: "ended" })],
  ])("%s: the WhatsApp call that began meanwhile shows now", async (_, first, then) => {
    await open();
    await arrives(first, fromWhatsApp("w0"));
    spy.get.mockResolvedValue(ringingInTheList);
    await arrives(then);
    expect(banner()).toBeVisible();
    expect(screen.getByText("+5531998966398")).toBeVisible();
    expect(screen.getByRole("button", { name: "Atender chamada" })).toBeVisible();
  });

  it("I hang up: the WhatsApp call that began meanwhile shows now", async () => {
    await open();
    await arrives(fromWhatsApp("mine", { ...ANSWERED, owner_user_id: ME }), fromWhatsApp("w0"));
    spy.get.mockResolvedValue(ringingInTheList);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Encerrar chamada" })));
    await settle();
    expect(banner()).toBeVisible();
  });

  it("the call I refused does not come back with the list", async () => {
    await open();
    await arrives(fromWhatsApp("w0"));
    spy.get.mockResolvedValue(ringingInTheList);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Recusar chamada" })));
    await settle();
    expect(banner()).toBeNull();
  });
});

describe("a telephone call, which this screen cannot answer", () => {
  it.each([
    ["by Realtime", []],
    ["when the page opens", [byAi("a1")]],
  ])("ringing, known %s: it can be refused, and there is no button to answer", async (_, list) => {
    spy.get.mockResolvedValue({ data: list });
    await open();
    await arrives(byAi("a1"));
    expect(screen.getByRole("button", { name: "Recusar chamada" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Atender chamada" })).toBeNull();
  });
});

describe("calls of people", () => {
  it("a colleague answers: the banner goes, and the line is free", async () => {
    await open();
    await arrives(fromWhatsApp("w0"));
    expect(banner()).toBeVisible();
    await arrives(fromWhatsApp("w0", { ...ANSWERED, owner_user_id: COLLEAGUE }));
    await theLineIsFree();
  });

  it("mine keeps the place while others come and go", async () => {
    await open();
    await arrives(fromWhatsApp("mine", { ...ANSWERED, owner_user_id: ME }), byAi("a1", ANSWERED), fromWhatsApp("w1"));
    expect(panel()).toBeVisible();
    expect(banner()).toBeNull();
    expect(dial()).toBeDisabled();
  });

  /** WhatsApp says "connected" before the route has written who answered. */
  async function answering() {
    let reply!: { ok: () => void; no: () => void };
    spy.post.mockImplementation((url: string) =>
      url.endsWith("/accept")
        ? new Promise((resolve, reject) => (reply = { ok: () => resolve({}), no: () => reject(new Error("409")) }))
        : new Promise(() => undefined),
    );
    await open();
    await arrives(fromWhatsApp("w0"));
    fireEvent.click(screen.getByRole("button", { name: "Atender chamada" }));
    await arrives(fromWhatsApp("w0", ANSWERED));
    return reply;
  }

  it("I answer, and the owner is written after the call is connected: the audio stays in this tab", async () => {
    const reply = await answering();
    expect(window.sessionStorage.getItem("voz:midia")).toBe("w0");
    await arrives(fromWhatsApp("w0", { ...ANSWERED, owner_user_id: ME }));
    await act(async () => reply.ok());
    expect(panel()).toBeVisible();
    expect(screen.queryByText("O áudio desta ligação está em outra aba")).toBeNull();
    expect(window.sessionStorage.getItem("voz:midia")).toBe("w0");
  });

  it("I try to answer and it was not possible: a call that nobody here has does not keep the place", async () => {
    const reply = await answering();
    await act(async () => reply.no());
    await theLineIsFree();
  });

  it("I try to answer and a colleague was first: the line is free at once", async () => {
    await answering();
    await arrives(fromWhatsApp("w0", { ...ANSWERED, owner_user_id: COLLEAGUE }));
    await theLineIsFree();
  });
});
