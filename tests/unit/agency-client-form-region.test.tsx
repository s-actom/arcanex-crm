import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ post: vi.fn(async (..._args: unknown[]) => ({})) }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: async () => ({ data: { clientes: [], utilizadas: 0, limite_clientes: 5, tem_mais: false } }),
    post: h.post,
  },
}));

import { ClientesDaAgencia } from "@/app/app/settings/organizacoes/_client";

describe("agency client form", () => {
  it("sends the browser time zone as a hint", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ClientesDaAgencia />
      </QueryClientProvider>,
    );
    const u = userEvent.setup();
    const [name, slug] = await screen.findAllByRole("textbox");
    await u.type(name!, "Cliente");
    await u.type(slug!, "cliente");
    await u.click(screen.getByRole("button", { name: "Criar organização cliente" }));
    await waitFor(() => expect(h.post).toHaveBeenCalled());
    expect(h.post.mock.calls[0]![1]).toMatchObject({
      browser_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });
});
