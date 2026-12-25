import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import { SEM_AVISOS_DE_ADMINISTRACAO, semAvisosDeAdministracao } from "./inbox-destino";

it("adds the administration filter to every read of the wrapped client", () => {
  const or = vi.fn(() => "filtered");
  const select = vi.fn(() => ({ or }));
  const from = vi.fn(() => ({ select }));

  const wrapped = semAvisosDeAdministracao({ from } as unknown as SupabaseClient);
  const query = wrapped.from("agent_inbox_items").select("id");

  expect(from).toHaveBeenCalledWith("agent_inbox_items");
  expect(select).toHaveBeenCalledWith("id");
  expect(or).toHaveBeenCalledWith(SEM_AVISOS_DE_ADMINISTRACAO);
  expect(query).toBe("filtered");
});
