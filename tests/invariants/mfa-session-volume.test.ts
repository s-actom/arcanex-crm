import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_ORG, seedGov, sql } from "./gov-helpers";

/** Migration 9801 under volume and on upgrade: what the database volume review found. */
const baseline = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8");

/** The text of the baseline from `start` to the end of `end`; fails the test when it is gone. */
function slice(start: string, end: string): string {
  const from = baseline.indexOf(start);
  const to = baseline.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`not in the baseline: ${start}`);
  return baseline.slice(from, to + end.length);
}

/** `sql` that answers with the error text instead of throwing. */
function refusal(script: string): string {
  try {
    sql(script);
    return "";
  } catch (error) {
    return String((error as { stderr?: string }).stderr ?? error);
  }
}

beforeAll(() => {
  seedGov();
});

describe("9801 — the role and session questions stay cheap", () => {
  // A `security definer` SQL function plans itself again on every call, and these run once per row.
  it("keeps their plans between calls", () => {
    expect(
      sql(`select string_agg(p.proname || ':' || l.lanname, ',' order by p.proname)
             from pg_proc p join pg_language l on l.oid = p.prolang
            where p.pronamespace = 'public'::regnamespace
              and p.proname in ('fn_is_platform_admin', 'fn_session_mfa_proven', 'fn_user_role_in_org');`),
    ).toBe("fn_is_platform_admin:plpgsql,fn_session_mfa_proven:plpgsql,fn_user_role_in_org:plpgsql");
  });

  it("answers nothing for a revoked membership and for a user with no organization", () => {
    const ask = (sub: string) => `set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${sub}","aal":"aal1"}', true) \\g /dev/null
      select coalesce(public.fn_user_role_in_org('${GOV_ORG}'), 'null') || ':' || public.fn_session_mfa_proven()
             || ':' || public.fn_is_platform_admin();`;
    const last = (out: string) => out.split("\n").filter((l) => l.includes(":")).pop();
    expect(last(sql(`begin; update public.user_organizations set revoked_at = now()
      where user_id = '${GOV_AGENT_A}'; ${ask(GOV_AGENT_A)} rollback;`))).toBe("null:true:false");
    expect(last(sql(`begin; ${ask("eeeeeeee-9801-4000-8000-0000000000e9")} rollback;`))).toBe("null:true:false");
  });
});

describe("9801 — planting the locks with readers in the way", () => {
  const missing = `select coalesce(string_agg(c.relname, ',' order by c.relname), '') from pg_class c
    where c.relname in ('contacts', 'crm_leads', 'messages') and c.relnamespace = 'public'::regnamespace
      and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'mfa_session_proven');`;

  it("locks every other table, fails visibly, and a second application finishes", async () => {
    const block = slice("do $locks$", "end $locks$;");
    sql(`drop policy mfa_session_proven on public.contacts;
         drop policy mfa_session_proven on public.messages;
         drop policy mfa_session_proven on public.crm_leads;`);

    // A reader that does not let go until told to.
    const reader = spawn("docker", ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres", "-tA"]);
    const held = new Promise<void>((resolve) => reader.stdout.on("data", (d) => String(d).includes("held") && resolve()));
    reader.stdin.write("begin; lock table public.messages in access share mode; select 'held';\n");
    await held;

    const refused = refusal(block);
    // The kit applies the file again on this wording (`BASELINE_ERROS_DE_DISPUTA`).
    expect(refused).toMatch(/could not obtain lock.*messages/);
    expect(sql(missing)).toBe("messages");

    const gone = new Promise((resolve) => reader.on("close", resolve));
    reader.stdin.end("rollback;\n");
    await gone;
    sql(block);
    expect(sql(missing)).toBe("");
  }, 60_000);
});

describe("9801 — an install that had the one-argument session end", () => {
  it("can still end sessions with one argument", () => {
    const section = slice(
      "-- Removing a factor (recovery code, operator reset)",
      "grant execute on function public.fn_end_user_sessions(uuid, uuid) to service_role;",
    );
    expect(
      sql(`begin;
        create function public.fn_end_user_sessions(p_user uuid) returns integer language sql as 'select 0';
        ${section}
        select public.fn_end_user_sessions('${GOV_AGENT_A}');
        rollback;`),
    ).toContain("ROLLBACK");
  });
});

describe("re-applying the baseline — the duplicate derived demands", () => {
  const heal = slice("delete from public.demandas d\n     where d.origem = 'derivada'", "\n       );");
  /** The statement as it was: the same, without the organization in the join. */
  const before = heal.replace("outra.organization_id = dc.organization_id and ", "");
  const id = (kind: number, org: number, n: number) => `ffffffff-9801-4000-8${kind}${org}0-${String(n).padStart(12, "0")}`;

  // Per organization: each pair is (older demand, derived demand) over one conversation or two.
  const seed = [1, 2, 3]
    .flatMap((org) => {
      const demand = (n: number, origem: string, day: number, extra = "null") =>
        `('${id(1, org, n)}', '${id(9, org, 0)}', '${id(8, org, 0)}', '${origem}', '2026-01-0${day}', '2026-01-0${day}', ${extra})`;
      const link = (d: number, conversation: number) => `('${id(9, org, 0)}', '${id(1, org, d)}', '${id(2, org, conversation)}')`;
      return [
        `insert into public.demandas (id, organization_id, contact_id, origem, created_at, aberta_em, proximo_passo) values
           ${[
             demand(1, "inbound", 1), demand(2, "derivada", 2), // duplicate: goes
             demand(3, "derivada", 1), demand(4, "inbound", 2), // derived is older: stays
             demand(5, "inbound", 1), demand(6, "derivada", 2, "'call back'"), // has a next step: stays
             demand(7, "inbound", 1), demand(8, "derivada", 2), // on two conversations: stays
             demand(9, "derivada", 1), demand(10, "derivada", 2), // no real demand beside it: stays
           ].join(",")};`,
        `insert into public.demanda_conversas (organization_id, demanda_id, conversation_id) values
           ${[
             link(1, 1), link(2, 1), link(3, 2), link(4, 2), link(5, 3), link(6, 3),
             link(7, 4), link(8, 4), link(8, 5), link(9, 6), link(10, 6),
           ].join(",")};`,
      ];
    })
    .join("\n");

  /** Runs one form of the delete over the same rows; the demands that went. */
  const removed = (statement: string) =>
    sql(`begin;
      set local session_replication_role = replica;
      ${seed}
      with gone as (${statement.replace(/;$/, "")} returning d.id) select string_agg(id::text, ',' order by id) from gone;
      rollback;`)
      .split("\n")
      .filter((l) => l.startsWith("ffffffff"))
      .join();

  it("is joined through the organization index and removes exactly the same rows", () => {
    expect(heal).toContain("outra.organization_id = dc.organization_id and ");
    expect(removed(heal)).toBe([1, 2, 3].map((org) => id(1, org, 2)).join(","));
    expect(removed(heal)).toBe(removed(before));
  });
});
