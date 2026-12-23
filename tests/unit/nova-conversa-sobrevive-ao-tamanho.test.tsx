// The "start conversation" dialog must survive the screen changing size: an
// Android keyboard shrinks the page (`resizes-content`), and rotating does too.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000aa";
vi.mock("@/lib/api/client", () => ({ apiClient: { get: () => new Promise(() => {}), post: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
}));
vi.mock("@/components/inbox/ConversationListItem", () => ({
  ConversationListItem: ({ conversation }: { conversation: { id: string } }) => (
    <div data-testid="linha">{conversation.id}</div>
  ),
}));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "subscribed", ultimaEntrega: { current: null } }),
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({ useRefetchDeSeguranca: () => ({}) }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: vi.fn().mockResolvedValue(undefined),
  createClient: () => ({
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
    removeChannel: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u-1", role: "admin" }, activeOrg: { orgId: ORG } }),
  useActiveOrg: () => ({ orgId: ORG, role: "admin" }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/inbox/CRMSidePanel", () => ({ CRMSidePanel: () => null }));
vi.mock("@/components/inbox/InboxFilters", () => ({
  InboxFilters: ({ acaoDaBusca }: { acaoDaBusca?: React.ReactNode }) => (
    <div data-testid="linha-da-busca">{acaoDaBusca}</div>
  ),
}));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => null }));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/inbox/ConversationHeader", () => ({ ConversationHeader: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({
  InboxKeyboardShortcuts: () => null,
}));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";

let curta = false;
const ouvintes = new Set<() => void>();
function mudarTamanho(largura: number, baixa: boolean) {
  act(() => {
    curta = baixa;
    window.innerWidth = largura;
    ouvintes.forEach((f) => f());
    window.dispatchEvent(new Event("resize"));
  });
}

beforeEach(() => {
  curta = false;
  ouvintes.clear();
  window.history.replaceState(null, "", "/app/inbox");
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      get matches() {
        return curta && query.includes("max-height: 600px");
      },
      media: query,
      addEventListener: (_: string, f: () => void) => ouvintes.add(f),
      removeEventListener: (_: string, f: () => void) => ouvintes.delete(f),
      addListener: () => {},
      removeListener: () => {},
    }),
  });
});
afterEach(() => cleanup());

function montar() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <InboxLayout />
    </QueryClientProvider>,
  );
}

describe("a janela «Iniciar conversa» não depende do tamanho do ecrã (N1)", () => {
  it.each(["iniciar-conversa-no-computador", "nova-conversa-no-celular"])(
    "aberta por %s, fica aberta e com o texto quando a altura e a largura mudam",
    async (porta) => {
      const user = userEvent.setup();
      montar();
      await user.click(screen.getByTestId(porta));
      const campo = () => within(screen.getByRole("dialog")).getByPlaceholderText("Telefone ou nome do contato");
      await user.type(campo(), "Maria");

      mudarTamanho(375, true);
      expect(campo()).toHaveValue("Maria");
      mudarTamanho(844, false);
      expect(campo()).toHaveValue("Maria");
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    },
  );

  it("o botão da linha da busca, em ecrã baixo, abre a janela", async () => {
    curta = true;
    const user = userEvent.setup();
    montar();
    await user.click(within(screen.getByTestId("linha-da-busca")).getByTestId("iniciar-conversa-no-computador"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("o botão flutuante fica fora do bloco `@container` (N2)", () => {
    montar();
    expect(screen.getByTestId("nova-conversa-no-celular").closest(".\\@container")).toBeNull();
  });
});
