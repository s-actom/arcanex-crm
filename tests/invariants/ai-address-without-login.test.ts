/**
 * 9858 against a real Postgres: the address of an AI service never carries a user or a password,
 * and the database refuses exactly what the application refuses.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { urlComCredencial } from "@/lib/automation/outbound-url";
import { sql } from "./gov-helpers";

const MIGRATION = readFileSync("supabase/migrations/20261227160000_9858_ai_address_without_login.sql", "utf8");
const TABLES = ["ai_provider_credentials", "ai_purpose_bindings"] as const;
const org = randomUUID();
const user = randomUUID();

const literal = (text: string | null) => (text === null ? "null" : `'${text.replaceAll("'", "''")}'`);
const insert = (table: (typeof TABLES)[number], url: string | null, id = randomUUID()) =>
  table === "ai_provider_credentials"
    ? `insert into public.ai_provider_credentials
         (id, organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, base_url)
       values ('${id}', '${org}', 'custom', '${id}', '\\x01', '\\x02', '\\x03', '1234', ${literal(url)});`
    : `insert into public.ai_purpose_bindings (id, organization_id, purpose, provider, model_id, base_url)
       values ('${id}', '${org}', '${id}', 'openai', 'm', ${literal(url)});`;

const REFUSED = [
  "https://user:secret@gateway.example/v1",
  "https://user@gateway.example/v1",
  "HTTPS://:secret@gateway.example",
  "https://@gateway.example",
  "https:///user:secret@gateway.example/v1",
  "https://\\user:secret@gateway.example/v1",
  "https://a@b@gateway.example/v1",
  "http://user:secret@10.0.0.5:8080/v1",
];
const ACCEPTED = [
  "https://gateway.example/v1",
  "https://gateway.example/v1/@team/models",
  "https://gateway.example/v1?owner=a@b.example",
  "https://gateway.example/#a@b",
  "https://gateway.example\\@path",
  "http://[::1]:11434/v1",
  "http://ollama:11434/v1",
];

beforeAll(() => {
  sql(`insert into public.organizations (id, slug, legal_name, display_name)
         values ('${org}', 'addr-${org.slice(0, 8)}', 'A', 'A');
       insert into auth.users (id, email) values ('${user}', 'addr-${org.slice(0, 8)}@invariant.test');
       insert into public.user_organizations (user_id, organization_id, role) values ('${user}', '${org}', 'admin');`);
});

describe.each(TABLES)("%s", (table) => {
  it.each(REFUSED)("refuses %s, as the application does", (url) => {
    expect(urlComCredencial(url)).toBe(true);
    expect(() => sql(insert(table, url))).toThrow(new RegExp(`${table}_base_url_without_login`));
  });

  it("takes the addresses the application takes, and no address", () => {
    expect(ACCEPTED.filter(urlComCredencial)).toEqual([]);
    sql(`begin; ${[...ACCEPTED, null].map((url) => insert(table, url)).join("\n")} rollback;`);
  });

  it("refuses the direct write of an administrator", () => {
    const id = randomUUID();
    sql(insert(table, "https://gateway.example/v1", id));
    // Granted here so that the refusal comes from the rule, not from a missing right.
    expect(() =>
      sql(`begin;
        grant select, insert, update on public.${table} to authenticated;
        select set_config('request.jwt.claims', '{"sub":"${user}","role":"authenticated"}', true);
        set local role authenticated;
        update public.${table} set base_url = 'https://user:secret@gateway.example/v1' where id = '${id}';
        rollback;`),
    ).toThrow(new RegExp(`${table}_base_url_without_login`));
  });

  it("an upgrade cleans the stored address, keeps everything else and can run again", () => {
    const [login, bare, plain] = [randomUUID(), randomUUID(), randomUUID()];
    const kept = `to_jsonb(t) - 'base_url' - 'updated_at'`;
    // Rolled back: the other files share this database.
    const out = sql(`begin;
      alter table public.${table} drop constraint ${table}_base_url_without_login;
      ${insert(table, "https://user:secret@gateway.example:8443/v1?q=a@b", login)}
      ${insert(table, "https:///a@b@gateway.example/v1", bare)}
      ${insert(table, "https://gateway.example/v1/@team", plain)}
      create temp table before_ on commit drop as
        select id, ${kept} as row_ from public.${table} t where id in ('${login}', '${bare}', '${plain}');
      ${MIGRATION}
      ${MIGRATION}
      select 'urls=' || string_agg(base_url, ' ' order by array_position(array['${login}', '${bare}', '${plain}']::uuid[], id))
        from public.${table} where id in ('${login}', '${bare}', '${plain}');
      select 'kept=' || count(*) from public.${table} t join before_ b using (id) where ${kept} = b.row_;
      select 'audit=' || count(*) || ' leaked=' || count(*) filter (where a::text ~ 'secret|user:')
        from public.api_audit_log a where action = 'ai.address_login_removed' and organization_id = '${org}';
      select 'rule=' || convalidated from pg_constraint where conname = '${table}_base_url_without_login';
      rollback;`);
    expect(out).toContain(
      "urls=https://gateway.example:8443/v1?q=a@b https:///gateway.example/v1 https://gateway.example/v1/@team",
    );
    expect(out).toContain("kept=3");
    expect(out).toContain("audit=2 leaked=0");
    expect(out).toContain("rule=true");
  });
});

it.each(["https://user:secret@", "https://user:secret@/v1/models", "https://user:secret@\\v1", "https:///user:secret@?q=1"])(
  "the upgrade never turns the path of %s into the host that receives the key",
  (url) => {
    const [credential, binding] = [randomUUID(), randomUUID()];
    const out = sql(`begin;
      alter table public.ai_provider_credentials drop constraint ai_provider_credentials_base_url_without_login;
      alter table public.ai_purpose_bindings drop constraint ai_purpose_bindings_base_url_without_login;
      ${insert("ai_provider_credentials", url, credential)}
      ${insert("ai_purpose_bindings", url, binding)}
      ${MIGRATION}
      select 'credential=' || coalesce(base_url, 'none') from public.ai_provider_credentials where id = '${credential}';
      select 'binding=' || coalesce(base_url, 'none') || '.' from public.ai_purpose_bindings where id = '${binding}';
      rollback;`);
    expect(out).toContain("credential=none");
    expect(out).toContain("binding=https://.");
    expect(URL.canParse("https://")).toBe(false);
  },
);
