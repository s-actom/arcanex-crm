/**
 * The update over rows stored before the rule: nothing is deleted, a link that does not fit is turned off or
 * reported, financial rows stay as they are, and a second run adds nothing. Every link of the migration is
 * crossed at once, with every optional module installed, in a rolled-back transaction.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const DIR = join(process.cwd(), "supabase/migrations");
const migration = (n: string) => readFileSync(join(DIR, readdirSync(DIR).find((f) => f.includes(`_${n}_`))!), "utf8");
const ROWS = readFileSync(join(process.cwd(), "tests/invariants/organization-links.sql"), "utf8");
const LINKS = migration("9865");
const [STORED, MONEY] = LINKS.slice(LINKS.indexOf("do $stored$")).split("do $money$") as [string, string];

const A = "0c000000-0000-4000-8000-00000000000a";
const B = "0c000000-0000-4000-8000-00000000000b";
const MODULES = `do $$ declare f text; begin
  for f in select proname from pg_proc where pronamespace = 'public'::regnamespace and proname ~ '_provisionar$' order by 1 loop
    execute format('select public.%I()', f);
  end loop;
end $$;`;

const links = (block: string) =>
  [...block.matchAll(/^ {6}\('(\w+)', '(\w+)', '(\w+)'(.*)$/gm)].map((m) => ({
    table: m[1]!, column: m[2]!, target: m[3]!, cleared: m[4]!.includes(`${m[2]} = null`),
  }));
const stored = links(STORED);
const money = links(MONEY);
const lines = (out: string, tag: string) =>
  out.split("\n").filter((l) => l.startsWith(`${tag}|`)).map((l) => l.slice(tag.length + 1));

// Each case applies the whole migration several times, with every module installed.
describe("the update over links stored before the rule", { timeout: 120_000 }, () => {
  it("turns off or reports every crossed link, deletes nothing and leaves money as it is", () => {
    expect(stored.length).toBeGreaterThanOrEqual(49);
    expect(money.length).toBeGreaterThanOrEqual(17);
    const all = [...stored, ...money];
    const tables = [...new Set(all.map((l) => l.table))];
    const moneyTables = [...new Set(money.map((l) => l.table))];
    const count = (tag: string) => tables.map((t) => `select '${tag}|${t} ' || count(*) from public.${t};`).join("\n");
    const sum = (tag: string) =>
      moneyTables.map((t) => `select '${tag}|${t} ' || md5(string_agg(x::text, '' order by id)) from public.${t} x;`).join("\n");
    const written = (tag: string) => `select '${tag}|' || (select count(*) from public.agent_inbox_items) || ' ' || (select count(*) from public.api_audit_log);`;
    const isNull = (l: (typeof all)[number]) =>
      `select 'LINK|${l.table}.${l.column} ' || coalesce((select (${l.column} is null)::text from public.${l.table}
         where id = (select (data->>'id')::uuid from row_of where tbl = 'public.${l.table}'::regclass and org = '${A}')), 'missing');`;

    const out = sql(`begin; ${MODULES} ${ROWS}
      do $$ begin ${[...new Set(all.flatMap((l) => [l.table, l.target]))]
        .map((t) => `perform pg_temp.make_row('public.${t}'::regclass, '${A}'); perform pg_temp.make_row('public.${t}'::regclass, '${B}');`).join("\n")} end $$;
      set local session_replication_role = replica;
      -- A channel has one active router, a version one chunk per position, a sale item one commission and a contract
      -- one instalment per number.
      update public.honorarios_parcelas set numero = numero + 1 where organization_id = '${B}';
      update public.commissions set sale_item_id = gen_random_uuid() where organization_id = '${B}';
      update public.ai_routers set is_active = false where organization_id = '${B}';
      update public.ai_chunks set position = 2 where organization_id = '${A}';
      ${all.map((l) => `update public.${l.table} set ${l.column} = (select (data->>'id')::uuid from row_of where tbl = 'public.${l.target}'::regclass and org = '${B}')
        where id = (select (data->>'id')::uuid from row_of where tbl = 'public.${l.table}'::regclass and org = '${A}');`).join("\n")}
      set local session_replication_role = origin;
      select set_config('arcanex.saltadas', '', true);
      ${count("BEFORE")} ${sum("SUM1")}
      ${LINKS}
      ${count("AFTER")} ${sum("SUM2")} ${all.map(isNull).join("\n")} ${written("WROTE1")}
      ${LINKS}
      ${written("WROTE2")}
      -- A link crossed after the first run is recorded too, with the value it had.
      set local session_replication_role = replica;
      update public.crm_leads set owner_agent_id = (select (data->>'id')::uuid from row_of where tbl = 'public.ai_agents'::regclass and org = '${B}')
       where id = (select (data->>'id')::uuid from row_of where tbl = 'public.crm_leads'::regclass and org = '${A}');
      set local session_replication_role = origin;
      ${LINKS}
      select 'AGAIN|' || (metadata->>'changed') || ' ' || (r->>'was' = (select data->>'id' from row_of where tbl = 'public.ai_agents'::regclass and org = '${B}'))
        from public.api_audit_log, jsonb_array_elements(metadata->'rows') r
       where action = 'organization_link.mismatch_found' and metadata->>'link' = 'crm_leads.owner_agent_id';
      select 'SKIPPED|' || coalesce(current_setting('arcanex.saltadas', true), '');
      select distinct 'AUDIT|' || organization_id || ' ' || (metadata->>'link') from public.api_audit_log
       where action = 'organization_link.mismatch_found' order by 1;
      select 'REF|' || (r->>'ref') from public.api_audit_log, jsonb_array_elements(metadata->'rows') r
       where metadata->>'link' = 'financial' order by 1;
      select 'NOTICE|' || organization_id || ' ' || severity || ' ' || coalesce(ref_kind, '-') from public.agent_inbox_items
       where title in ('Records need review', 'Financial records need review', 'Há registros para rever', 'Há lançamentos financeiros para rever') order by 1;
      rollback;`);

    expect(lines(out, "SKIPPED")).toEqual([""]);
    expect(lines(out, "AFTER")).toEqual(lines(out, "BEFORE"));
    expect(lines(out, "SUM2")).toEqual(lines(out, "SUM1"));
    const cleared = new Set(stored.filter((l) => l.cleared).map((l) => `${l.table}.${l.column}`));
    expect(lines(out, "LINK").sort()).toEqual(
      all.map((l) => `${l.table}.${l.column} ${cleared.has(`${l.table}.${l.column}`)}`).sort(),
    );
    expect(lines(out, "AUDIT").sort()).toEqual([...stored.map((l) => `${A} ${l.table}.${l.column}`), `${A} financial`].sort());
    const reviewed = lines(out, "REF");
    for (const l of money.filter((m) => m.table !== "financial_entries")) {
      expect(reviewed.some((r) => r.startsWith(`${l.table}.${l.column} `)), `${l.table}.${l.column}`).toBe(true);
    }
    expect(lines(out, "NOTICE")).toEqual([`${A} critical money_repair`, `${A} warn -`]);
    expect(lines(out, "WROTE2")).toEqual(lines(out, "WROTE1"));
    expect(lines(out, "AGAIN")).toEqual(["true true", "true true"]);
  });

  it("changes the other rows when a guard refuses one, and its events wait for approval", () => {
    const row = (table: string, org: string) => `(select (data->>'id')::uuid from row_of where tbl = 'public.${table}'::regclass and org = '${org}')`;
    const out = sql(`begin; ${ROWS}
      do $$ begin ${["crm_leads", "ai_agents"].flatMap((t) => [A, B].map((o) => `perform pg_temp.make_row('public.${t}'::regclass, '${o}');`)).join(" ")} end $$;
      set local session_replication_role = replica;
      update public.crm_leads set owner_agent_id = ${row("ai_agents", B)}, owner_kind = 'ai' where id = ${row("crm_leads", A)};
      update public.crm_leads set owner_agent_id = ${row("ai_agents", A)}, owner_kind = 'ai' where id = ${row("crm_leads", B)};
      set local session_replication_role = origin;
      create function pg_temp.guard() returns trigger language plpgsql as $$ begin raise exception 'guard' using errcode = case old.organization_id when '${A}' then '23514' else '22023' end; end $$;
      create trigger a_guard before update on public.crm_leads for each row when (old.organization_id = '${A}' or old.title = 'guarded') execute function pg_temp.guard();
      set local session_replication_role = replica;
      insert into public.crm_leads select (jsonb_populate_record(l, jsonb_build_object('id', gen_random_uuid(), 'title', 'guarded'))).* from public.crm_leads l where l.id = ${row("crm_leads", B)};
      set local session_replication_role = origin;
      -- What another organization has in its own log changes nothing here, whatever its shape.
      insert into public.api_audit_log (organization_id, action, resource_type, metadata)
        select '${B}', 'organization_link.mismatch_found', 'crm_leads', jsonb_build_object('link', 'crm_leads.owner_agent_id', 'rows', r)
          from unnest(array['"x"', '[{}]']::jsonb[]) r;
      select set_config('arcanex.saltadas', '', true), set_config('request.headers', '', true);
      ${LINKS}
      select 'LEAD|' || right(organization_id::text, 1) || ' ' || (owner_agent_id is null) from public.crm_leads where organization_id in ('${A}', '${B}') order by 1;
      select 'LOG|' || right(organization_id::text, 1) || ' ' || (metadata->>'changed') || ' ' || coalesce(r->>'refused', '-') from public.api_audit_log, jsonb_array_elements(metadata->'rows') r
       where metadata->>'link' = 'crm_leads.owner_agent_id' and metadata ? 'changed' order by 1;
      select 'EVENT|' || event_type || ' ' || coalesce(metadata->>'actor_operation_mode', '-') from public.event_log where event_type like 'lead.%' and organization_id in ('${A}', '${B}') order by 1;
      select 'HEADERS|' || current_setting('request.headers', true);
      select 'SKIPPED|' || current_setting('arcanex.saltadas', true);
      rollback;`);
    expect(lines(out, "LEAD")).toEqual(["a false", "b false", "b true"]);
    expect(lines(out, "LOG")).toEqual(["a false 23514", "b false 22023", "b true -"]);
    expect(lines(out, "EVENT")).toEqual(["lead.assigned assisted"]);
    expect(lines(out, "HEADERS")).toEqual([""]);
    expect(lines(out, "SKIPPED")).toEqual(["9865 crm_leads.owner_agent_id (22023/23514)"]);
  });

  it("tells each entry of the finances that does not fit, whichever link it is", () => {
    const refs = money.filter((l) => l.table === "financial_entries");
    expect(refs).toHaveLength(5);
    const row = (table: string, org: string) => `(select (data->>'id')::uuid from row_of where tbl = 'public.${table}'::regclass and org = '${org}')`;
    const id = (n: number) => `0c000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
    const out = sql(`begin; ${MODULES} ${ROWS}
      do $$ begin perform pg_temp.make_row('public.financial_entries'::regclass, '${A}');
        ${refs.map((l) => `perform pg_temp.make_row('public.${l.target}'::regclass, '${B}');`).join(" ")} end $$;
      set local session_replication_role = replica;
      ${refs.map((l, n) => `insert into public.financial_entries select (jsonb_populate_record(f, jsonb_build_object('id', '${id(n)}', '${l.column}', ${row(l.target, B)}))).*
        from public.financial_entries f where f.id = ${row("financial_entries", A)};`).join("\n")}
      set local session_replication_role = origin;
      do $money$${MONEY}
      select 'REF|' || (r->>'ref') from public.api_audit_log, jsonb_array_elements(metadata->'rows') r where metadata->>'link' = 'financial' order by 1;
      rollback;`);
    expect(lines(out, "REF")).toEqual(refs.map((_, n) => id(n)));
  });

  it("tells a sale marked as reversed whose money never went in or out", () => {
    const row = (table: string, org: string) => `(select (data->>'id')::uuid from row_of where tbl = 'public.${table}'::regclass and org = '${org}')`;
    const out = sql(`begin; ${MODULES} ${ROWS}
      do $$ begin perform pg_temp.make_row('public.sales'::regclass, '${A}'); perform pg_temp.make_row('public.sales'::regclass, '${B}'); end $$;
      set local session_replication_role = replica;
      alter table public.sales drop constraint sales_finalizada_tem_forma;
      update public.sales set status = 'finalized', reversed_at = now(), number = 41, total_cents = 100 where id = ${row("sales", A)};
      update public.sales set status = 'finalized', reversed_at = now(), number = 42, total_cents = 0 where id = ${row("sales", B)};
      set local session_replication_role = origin;
      do $money$${MONEY}
      select 'REF|' || (r->>'ref') from public.api_audit_log, jsonb_array_elements(metadata->'rows') r where metadata->>'link' = 'financial' order by 1;
      rollback;`);
    expect(lines(out, "REF")).toEqual(["41"]);
  });

  it("still tells what to review in the finances when the sales table is not the expected one", () => {
    const row = (table: string, org: string) => `(select (data->>'id')::uuid from row_of where tbl = 'public.${table}'::regclass and org = '${org}')`;
    const out = sql(`begin; ${MODULES} ${ROWS}
      do $$ begin ${["payment_methods", "financial_accounts"].flatMap((t) => [A, B].map((o) => `perform pg_temp.make_row('public.${t}'::regclass, '${o}');`)).join(" ")} end $$;
      set local session_replication_role = replica;
      update public.payment_methods set account_id = ${row("financial_accounts", B)} where id = ${row("payment_methods", A)};
      set local session_replication_role = origin;
      set constraints all immediate;
      alter table public.sales rename column reversed_at to reversed_on;
      select set_config('arcanex.saltadas', '', true);
      do $money$${MONEY}
      select 'LOG|' || right(organization_id::text, 1) || ' ' || jsonb_array_length(metadata->'rows') from public.api_audit_log where metadata->>'link' = 'financial' order by 1;
      select 'SKIPPED|' || current_setting('arcanex.saltadas', true);
      rollback;`);
    expect(lines(out, "LOG")).toEqual(["a 1"]);
    expect(lines(out, "SKIPPED")).toEqual(["9865 sales (42703)"]);
  });

  it("an open request becomes the current one only in a conversation of its own organization", () => {
    const text = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8");
    const from = text.indexOf("with vigente as (");
    const row = (table: string, org: string) => `(select (data->>'id')::uuid from row_of where tbl = 'public.${table}'::regclass and org = '${org}')`;
    const out = sql(`begin; ${ROWS}
      do $$ begin ${["conversations", "demandas"].flatMap((t) => [A, B].map((o) => `perform pg_temp.make_row('public.${t}'::regclass, '${o}');`)).join(" ")} end $$;
      set local session_replication_role = replica;
      update public.conversations set current_demanda_id = null, status = 'open' where id in (${row("conversations", A)}, ${row("conversations", B)});
      update public.demandas set fechada_em = null where id = ${row("demandas", A)};
      insert into public.demanda_conversas (organization_id, demanda_id, conversation_id)
        values ('${A}', ${row("demandas", A)}, ${row("conversations", A)}), ('${A}', ${row("demandas", A)}, ${row("conversations", B)})
        on conflict do nothing;
      ${text.slice(from, text.indexOf(";", from) + 1)}
      select 'CURRENT|' || right(organization_id::text, 1) || ' ' || (current_demanda_id is not null) from public.conversations
       where id in (${row("conversations", A)}, ${row("conversations", B)}) order by 1;
      rollback;`);
    expect(lines(out, "CURRENT")).toEqual(["a true", "b false"]);
  });

  it("a voice session held twice in one organization leaves one connection to pair again, and other channels as they are", () => {
    const out = sql(`begin; ${ROWS}
      drop index public.channel_sessions_wacalls_session_id_active_unique;
      set local session_replication_role = replica;
      update public.channel_sessions set provider = 'waha', waha_session_name = id::text where organization_id in ('${A}', '${B}');
      insert into public.channel_sessions (organization_id, provider, wacalls_session_id, webhook_secret_encrypted, status)
        select '${A}', 'wacalls', 'same', '\\x00', 'WORKING' from generate_series(1, 2);
      insert into public.channel_sessions (organization_id, provider, waha_session_name, wacalls_session_id, webhook_secret_encrypted, status)
        select o, 'waha', 'waha-' || o, 'left-over', '\\x00', 'WORKING' from unnest(array['${A}', '${B}']::uuid[]) o;
      set local session_replication_role = origin;
      ${migration("9863")}
      select 'VOICE|' || status || ' ' || (archived_at is null) from public.channel_sessions where provider = 'wacalls' and organization_id = '${A}' order by 1;
      select 'OTHER|' || status from public.channel_sessions where provider = 'waha' and wacalls_session_id = 'left-over';
      select 'NOTICES|' || count(*) from public.agent_inbox_items where organization_id in ('${A}', '${B}') and kind = 'channel_number_alert';
      rollback;`);
    expect(lines(out, "VOICE")).toEqual(["STOPPED false", "STOPPED true"]);
    expect(lines(out, "OTHER")).toEqual(["WORKING", "WORKING"]);
    expect(lines(out, "NOTICES")).toEqual(["1"]);
  });

  it("a store or voice session held twice is disconnected in both, and an agent loses a version that is not its own", () => {
    const connections = ["9861", "9862", "9863", "9864"].map(migration).join("\n");
    const out = sql(`begin; ${ROWS}
      do $$ begin perform pg_temp.make_row('public.ai_agent_versions'::regclass, '${A}'); perform pg_temp.make_row('public.ai_agent_versions'::regclass, '${B}');
        perform pg_temp.make_row('public.ai_agents'::regclass, '${A}'); perform pg_temp.make_row('public.conversations'::regclass, '${A}'); end $$;
      drop index public.tenant_integrations_nuvemshop_store_key;
      drop index public.channel_sessions_wacalls_session_id_active_unique;
      alter table public.conversation_notes drop constraint conversation_notes_media_in_own_folder;
      alter table public.ai_agents drop constraint ai_agents_published_version_id_fkey;
      alter table public.ai_agents add constraint ai_agents_published_version_id_fkey foreign key (published_version_id) references public.ai_agent_versions (id) on delete set null;
      set local session_replication_role = replica;
      -- The synthetic channels get the name their provider requires.
      update public.channel_sessions set provider = 'waha', waha_session_name = id::text where organization_id in ('${A}', '${B}');
      delete from public.tenant_integrations where organization_id in ('${A}', '${B}');
      insert into public.tenant_integrations (organization_id, provider, oauth_access_token_encrypted, webhook_secret_encrypted, status, store_metadata)
        select o, 'nuvemshop', '\\x01', '\\x01', 'healthy', '{"store_id": "111"}' from unnest(array['${A}', '${B}']::uuid[]) o;
      insert into public.channel_sessions (organization_id, provider, wacalls_session_id, webhook_secret_encrypted, status)
        select o, 'wacalls', 'same', '\\x00', 'WORKING' from unnest(array['${A}', '${B}']::uuid[]) o;
      delete from public.conversation_notes where organization_id = '${A}';
      insert into public.conversation_notes (organization_id, conversation_id, body, media_storage_path)
        select '${A}', (select (data->>'id')::uuid from row_of where tbl = 'public.conversations'::regclass and org = '${A}'), 'kept', p
          from unnest(array['${A}/c/own.png', '${B}/c/other.png']) p;
      update public.ai_agents set published_version_id = (select (data->>'id')::uuid from row_of where tbl = 'public.ai_agent_versions'::regclass and org = '${B}')
       where id = (select (data->>'id')::uuid from row_of where tbl = 'public.ai_agents'::regclass and org = '${A}');
      set local session_replication_role = origin;
      ${connections} ${connections}
      select 'STORE|' || status || ' ' || (store_metadata ? 'store_id') from public.tenant_integrations where organization_id in ('${A}', '${B}');
      select 'VOICE|' || status || ' ' || (wacalls_session_id is null) from public.channel_sessions where provider = 'wacalls' and organization_id in ('${A}', '${B}');
      select 'NOTE|' || body || ' ' || coalesce(media_storage_path, '-') from public.conversation_notes where organization_id = '${A}' order by 1;
      select 'AGENT|' || (published_version_id is null) from public.ai_agents where id = (select (data->>'id')::uuid from row_of where tbl = 'public.ai_agents'::regclass and org = '${A}');
      select 'NOTICES|' || right(organization_id::text, 1) || ' ' || count(*) from public.agent_inbox_items where organization_id in ('${A}', '${B}') group by organization_id order by 1;
      rollback;`);
    expect(lines(out, "STORE")).toEqual(["disconnected false", "disconnected false"]);
    expect(lines(out, "VOICE")).toEqual(["STOPPED true", "STOPPED true"]);
    expect(lines(out, "NOTE")).toEqual(["kept -", `kept ${A}/c/own.png`]);
    expect(lines(out, "AGENT")).toEqual(["true"]);
    expect(lines(out, "NOTICES")).toEqual(["a 4", "b 2"]);
  });
});
