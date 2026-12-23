/**
 * 9827 (S03) — A VIEWER DOES NOT EMIT EVENTS THROUGH RPC.
 *
 * An event can fire automations, so `emit_event` and `fn_log_event` ask for `agent`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_AGENT_A, GOV_MANAGER, GOV_ORG, GOV_VIEWER, lastLine, seedGov, sql } from "./gov-helpers";

beforeAll(() => seedGov());

const CHAMADAS = [
  ["emit_event", `select public.emit_event('lead.created', 'lead', gen_random_uuid(), '{}', '{}', '${GOV_ORG}')`],
  ["fn_log_event", `select public.fn_log_event('${GOV_ORG}', 'lead.created', '{}')`],
] as const;

const comoSessao = (usuario: string, chamada: string) =>
  sql(`begin;
    select set_config('request.jwt.claims', '{"sub":"${usuario}","role":"authenticated"}', true);
    set local role authenticated;
    ${chamada};
    rollback;`);

describe.each(CHAMADAS)("%s", (_nome, chamada) => {
  it("viewer é recusado", () => {
    expect(() => comoSessao(GOV_VIEWER, chamada)).toThrow(/caller_not_authorized_for_org/);
  });

  it.each([["agent", GOV_AGENT_A], ["manager", GOV_MANAGER], ["admin", GOV_ADMIN]])("%s emite", (_p, usuario) => {
    expect(comoSessao(usuario, chamada)).toMatch(/[0-9a-f-]{36}/);
  });

  it("o servidor emite sem sessão", () => {
    expect(lastLine(sql(chamada + ";"))).toMatch(/^[0-9a-f-]{36}$/);
  });
});
