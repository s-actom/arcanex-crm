import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const USER = "eeeeeeee-9846-4000-8000-000000000001";
const OTHER = "eeeeeeee-9846-4000-8000-000000000002";

const tentativa = (user: string, valid: boolean) =>
  `select 'r:' || coalesce(public.fn_mfa_verification_attempt(
     jsonb_build_object('user_id', '${user}', 'valid', ${valid}))#>>'{error,http_code}', 'go');`;
const erradas = (n: number) => Array.from({ length: n }, () => tentativa(USER, false)).join("\n");

/** Two accounts, runs `steps`, rolls back; answers the `r:` lines. */
const corre = (steps: string) =>
  sql(`begin;
    insert into auth.users (id, email) values ('${USER}', 'brake-a@invariant.test'), ('${OTHER}', 'brake-b@invariant.test');
    ${steps}
    rollback;`)
    .split("\n")
    .filter((l) => l.startsWith("r:"))
    .map((l) => l.slice(2));

const envelhece = "update public.auth_mfa_attempts set window_started_at = now() - interval '5 minutes';";

describe("second factor attempt brake, per account", () => {
  it("answers five wrong codes, then 429, even to the right code", () => {
    expect(corre(`${erradas(6)}\n${tentativa(USER, true)}`)).toEqual(["go", "go", "go", "go", "go", "429", "429"]);
  });

  it("leaves every other account alone", () => {
    expect(corre(`${erradas(6)}\n${tentativa(OTHER, true)}`).at(-1)).toBe("go");
  });

  it("ends five minutes after the first wrong code, however many tries came in between", () => {
    expect(
      corre(`${erradas(5)}
        update public.auth_mfa_attempts set window_started_at = now() - interval '4 minutes';
        ${erradas(3)}
        select 'r:' || (window_started_at = now() - interval '4 minutes') from public.auth_mfa_attempts;
        ${envelhece}
        ${tentativa(USER, true)}`).slice(5),
    ).toEqual(["429", "429", "429", "true", "go"]);
  });

  it("starts over after the right code", () => {
    expect(corre(`${erradas(4)}\n${tentativa(USER, true)}\n${erradas(6)}`).slice(5)).toEqual([
      "go", "go", "go", "go", "go", "429",
    ]);
  });

  it.each(["anon", "authenticated"])("is closed to %s", (role) => {
    for (const statement of [
      "select 1 from public.auth_mfa_attempts",
      `select public.fn_mfa_verification_attempt('{"user_id":"${USER}","valid":true}')`,
    ]) {
      expect(() => sql(`begin; set local role ${role}; ${statement}; rollback;`)).toThrow(/permission denied/);
    }
  });
});
