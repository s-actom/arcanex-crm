import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { ApiError } from "@/lib/api/types";

import { useDeleteTenant } from "./useDeleteTenant";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post } }));

const pedido = { id: "org-1", confirmacao: "acme", motivo: "contract ended" };
const falta = () => new ApiError(409, "retry_later", undefined, "r");
const montar = () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useDeleteTenant(), { wrapper }).result;
};

beforeEach(() => { post.mockReset(); });

describe("deleting a large company from the screen", () => {
  it("one click goes to the end: the same request again while there are parts left", async () => {
    post.mockRejectedValueOnce(falta()).mockRejectedValueOnce(falta()).mockResolvedValue({ data: { slug: "acme" } });
    const result = montar();
    await act(async () => { await expect(result.current.mutateAsync(pedido)).resolves.toEqual({ data: { slug: "acme" } }); });
    expect(post).toHaveBeenCalledTimes(3);
    expect(new Set(post.mock.calls.map((c) => JSON.stringify(c))).size).toBe(1);
  });

  it("any other refusal reaches the person, once", async () => {
    post.mockRejectedValueOnce(falta()).mockRejectedValue(new ApiError(409, "state_conflict", undefined, "r"));
    const result = montar();
    await act(async () => { await expect(result.current.mutateAsync(pedido)).rejects.toMatchObject({ code: "state_conflict" }); });
    expect(post).toHaveBeenCalledTimes(2);
  });
});
