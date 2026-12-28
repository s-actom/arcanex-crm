import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const USER = "eeeeeeee-9843-4000-8000-000000000001";
const EMAIL = "known-9843@invariant.test";
const ORG = "eeeeeeee-9843-4000-8000-0000000000a1";

/** Seeds one account with one remembered network, runs `then`, rolls back. */
const known = (then: string) =>
  sql(`begin;
    insert into auth.users (id, email, encrypted_password) values ('${USER}', '${EMAIL}', 'x');
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'known-9843', 'Known 9843 Org', 'Known 9843');
    insert into public.user_organizations (user_id, organization_id, role) values ('${USER}', '${ORG}', 'agent');
    select public.fn_remember_network('${USER}', 'hash-a') \\g /dev/null
    ${then}
    select 'known:' || public.fn_network_is_known(upper('${EMAIL}'), 'hash-a');
    rollback;`)
    .split("\n")
    .find((l) => l.startsWith("known:"));

describe("networks an account has already signed in from", () => {
  it("is found by e-mail and hash, and only that hash", () => {
    expect(known("")).toBe("known:true");
    expect(known(`select 'other:' || public.fn_network_is_known('${EMAIL}', 'hash-b');`)).toBe("known:true");
    expect(known("update public.auth_known_networks set expires_at = now() - interval '1 second';")).toBe(
      "known:false",
    );
  });

  it.each([
    ["the password changes", `update auth.users set encrypted_password = 'y' where id = '${USER}';`],
    ["the membership is removed", `delete from public.user_organizations where user_id = '${USER}';`],
    ["the membership is revoked", `update public.user_organizations set revoked_at = now() where user_id = '${USER}';`],
    ["the account is deleted", `delete from public.user_organizations where user_id = '${USER}';
       delete from auth.users where id = '${USER}';`],
  ])("is forgotten when %s", (_, then) => {
    expect(known(then)).toBe("known:false");
  });

  it("stays when something else about the account changes", () => {
    expect(known(`update auth.users set encrypted_password = 'x', email = email where id = '${USER}';`)).toBe(
      "known:true",
    );
  });

  it.each(["anon", "authenticated"])("is closed to %s", (role) => {
    for (const statement of [
      "select 1 from public.auth_known_networks",
      `select public.fn_network_is_known('${EMAIL}', 'hash-a')`,
      `select public.fn_remember_network('${USER}', 'hash-a')`,
    ]) {
      expect(() => sql(`begin; set local role ${role}; ${statement}; rollback;`)).toThrow(/permission denied/);
    }
  });
});
