import { beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * 9854: the sign-in service holds an account after too many wrong passwords, whoever typed them
 * (9791). The owner, coming from a network the account already used (9843), still gets in.
 */
const OWNER = "eeeeeeee-9854-4000-8000-000000000001";
const OTHER = "eeeeeeee-9854-4000-8000-000000000002";
const HOME = "hash-of-home";

const attempt = (valid: boolean, user = OWNER, factor = false) =>
  JSON.parse(
    lastLine(
      sql(`set role supabase_auth_admin; select public.fn_limite_de_tentativas_do_auth(
        '${JSON.stringify({ user_id: user, valid, ...(factor ? { factor_id: OTHER } : {}) })}'::jsonb)::text;`),
    ),
  ) as { decision?: string; error?: { http_code: number } };
const wrong = (times: number, factor = false) => {
  for (let i = 0; i < times; i++) attempt(false, OWNER, factor);
};
const letIn = (email: string, hash: string) =>
  sql(`set role service_role; select public.fn_let_known_network_in('${email}', '${hash}');`);

beforeEach(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${OWNER}', 'owner-9854@invariant.test'), ('${OTHER}', 'other-9854@invariant.test')
    on conflict (id) do nothing;
    delete from public.auth_tentativas where user_id in ('${OWNER}', '${OTHER}');
    delete from public.auth_known_networks where user_id in ('${OWNER}', '${OTHER}');
    insert into public.auth_known_networks (user_id, network_hash, expires_at)
      values ('${OWNER}', '${HOME}', now() + interval '1 day');
  `);
});

describe("9854: strangers cannot keep the owner out", () => {
  it("held by strangers, the right password gets in from the known network, whatever the case of the e-mail", () => {
    wrong(5);
    expect(attempt(true).decision).toBe("reject");
    letIn("Owner-9854@Invariant.test", HOME);
    expect(attempt(true).decision).toBe("continue");
  });

  it.each([
    ["a network the account never used", "owner-9854@invariant.test", "hash-of-a-stranger"],
    ["another account's e-mail", "other-9854@invariant.test", HOME],
  ])("%s changes nothing", (_name, email, hash) => {
    wrong(5);
    letIn(email, hash);
    expect(attempt(true).decision).toBe("reject");
  });

  it("an expired network changes nothing", () => {
    sql(`update public.auth_known_networks set expires_at = now() - interval '1 second' where user_id = '${OWNER}';`);
    wrong(5);
    letIn("owner-9854@invariant.test", HOME);
    expect(attempt(true).decision).toBe("reject");
  });

  it("the pass ends, and wrong passwords still count while it lasts", () => {
    wrong(5);
    letIn("owner-9854@invariant.test", HOME);
    wrong(5);
    expect(sql(`select falhas, round(extract(epoch from bloqueado_ate - now()) / 60) from public.auth_tentativas
      where user_id = '${OWNER}' and tipo = 'senha';`)).toBe("10|30");
    sql(`update public.auth_tentativas set passe_ate = now() where user_id = '${OWNER}';`);
    expect(attempt(true).decision).toBe("reject");
  });

  it("an account that is not held gets no pass in advance", () => {
    wrong(4);
    letIn("owner-9854@invariant.test", HOME);
    wrong(1);
    expect(attempt(true).decision).toBe("reject");
  });

  it("does not open the second factor", () => {
    wrong(3, true);
    letIn("owner-9854@invariant.test", HOME);
    expect(attempt(true, OWNER, true).error?.http_code).toBe(429);
  });

  it.each(["anon", "authenticated", "supabase_auth_admin"])("%s cannot give the pass", (role) => {
    expect(() =>
      sql(`begin; set local role ${role}; select public.fn_let_known_network_in('owner-9854@invariant.test', '${HOME}'); rollback;`),
    ).toThrow(/permission denied/);
  });

  it("the earlier brake is gone: one counter", () => {
    expect(sql(`select to_regclass('public.auth_mfa_attempts') is null
      and to_regprocedure('public.fn_mfa_verification_attempt(jsonb)') is null;`)).toBe("t");
  });
});
