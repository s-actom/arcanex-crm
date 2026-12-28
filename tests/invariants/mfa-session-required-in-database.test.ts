import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_ADMIN,
  GOV_AGENT_A,
  GOV_CONTACT_1,
  GOV_CONV_AGENT_B,
  GOV_CONTACT_2,
  GOV_CONV_UNASSIGNED,
  GOV_ORG,
  seedGov,
  sql,
} from "./gov-helpers";

/**
 * Migration 9801 — a session that did not prove its second factor gets nothing
 * from the database, on RLS tables, Storage and `security definer` functions.
 *
 * GOV_ADMIN has a verified TOTP factor. GOV_AGENT_A has none, and is the control
 * that nothing changes for people without one.
 */
const FACTOR = "eeeeeeee-9801-4000-8000-0000000000f1";
const TRUSTED_SESSION = "eeeeeeee-9801-4000-8000-0000000000a1";
const OTHER_SESSION = "eeeeeeee-9801-4000-8000-0000000000a2";
const PLATFORM = "eeeeeeee-9801-4000-8000-000000000001";
const PLATFORM_FACTOR = "eeeeeeee-9801-4000-8000-0000000000f2";
const PLATFORM_SESSION = "eeeeeeee-9801-4000-8000-0000000000a3";
const OUTSIDER = "eeeeeeee-9801-4000-8000-000000000002";
const OTHER_ORG = "eeeeeeee-9801-4000-8000-000000000010";

interface Session {
  sub: string;
  aal: "aal1" | "aal2";
  session_id: string;
}
const PASSWORD_ONLY: Session = { sub: GOV_ADMIN, aal: "aal1", session_id: OTHER_SESSION };
const TRUSTED_DEVICE: Session = { sub: GOV_ADMIN, aal: "aal1", session_id: TRUSTED_SESSION };
const CODE_PROVEN: Session = { sub: GOV_ADMIN, aal: "aal2", session_id: OTHER_SESSION };
const NO_FACTOR: Session = { sub: GOV_AGENT_A, aal: "aal1", session_id: OTHER_SESSION };
const PLATFORM_PASSWORD_ONLY: Session = { sub: PLATFORM, aal: "aal1", session_id: OTHER_SESSION };
const PLATFORM_TRUSTED: Session = { sub: PLATFORM, aal: "aal1", session_id: PLATFORM_SESSION };
const PLATFORM_PROVEN: Session = { sub: PLATFORM, aal: "aal2", session_id: OTHER_SESSION };

/** Runs `query` as `authenticated` with the session's claims, rolled back; last line of output. */
function as(session: Session, query: string): string {
  const out = sql(`
    begin;
    set local role authenticated;
    select set_config('request.jwt.claims', '${JSON.stringify(session)}', true) \\g /dev/null
    ${query}
    rollback;
  `);
  return out.split("\n").filter((l) => l !== "BEGIN" && l !== "ROLLBACK" && l !== "SET").pop() ?? "";
}

/** Same, answering with the refusal instead of throwing. */
function attempt(session: Session, statement: string): string {
  try {
    const out = as(session, statement);
    return out === "" || out.startsWith("INSERT") ? "ok" : out;
  } catch (error) {
    const stderr = String((error as { stderr?: string }).stderr ?? error);
    return /ERROR: {2}([^\n]*)/.exec(stderr)?.[1] ?? stderr;
  }
}

const contacts = (s: Session) => Number(as(s, `select count(*) from public.contacts where organization_id = '${GOV_ORG}';`));
const otherOrgContacts = (s: Session) =>
  Number(as(s, `select count(*) from public.contacts where organization_id = '${OTHER_ORG}';`));
const updated = (s: Session) =>
  Number(
    as(s, `with w as (update public.contacts set display_name = 'changed' where id = '${GOV_CONTACT_1}' returning 1)
           select count(*) from w;`),
  );
const insertAdmin = (s: Session) =>
  attempt(
    s,
    `insert into public.user_organizations (user_id, organization_id, role, accepted_at)
       values ('${OUTSIDER}', '${GOV_ORG}', 'admin', now());`,
  );
// A bucket members still read: `ai-policy` is closed to sessions altogether.
const storageObjects = (s: Session) =>
  Number(as(s, `select count(*) from storage.objects where bucket_id = 'skill-assets';`));
const role = (s: Session) => as(s, `select coalesce(public.fn_user_role_in_org('${GOV_ORG}'), 'null');`);
const memberRole = (s: Session) =>
  as(s, `select coalesce(public.fn_member_role_in_org('${GOV_ADMIN}', '${GOV_ORG}'), 'null');`);
const emit = (s: Session) =>
  attempt(s, `select public.emit_event('test.event', 'contact', '${GOV_CONTACT_1}', '{}', '{}', '${GOV_ORG}') is not null;`);
const personalField = (s: Session, fn: string, conversation = GOV_CONV_UNASSIGNED, contact = GOV_CONTACT_1) =>
  as(
    s,
    `select coalesce(public.${fn}(jsonb_populate_record(null::public.conversations,
       jsonb_build_object('id', '${conversation}', 'organization_id', '${GOV_ORG}', 'contact_id', '${contact}')))::text, 'null');`,
  );
// GOV_CONTACT_2 is not personal: `true` for it is the function refusing to tell.
const notPersonal = (s: Session) => personalField(s, "contato_pessoal", GOV_CONV_AGENT_B, GOV_CONTACT_2);

/** Tables a session reaches that have no restrictive lock, as a single line. */
const UNLOCKED = `select coalesce(string_agg(c.oid::regclass::text, ', ' order by 1), '') from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
    and (has_any_column_privilege('authenticated', c.oid, 'select,insert,update')
         or has_table_privilege('authenticated', c.oid, 'delete'))
    and not exists (select 1 from pg_policy p where p.polrelid = c.oid
          and p.polname = 'mfa_session_proven' and not p.polpermissive and p.polcmd = '*');`;
let unlockedAsInstalled = "";

beforeAll(() => {
  // Read first: anything below that plants locks would hide what an install is missing.
  unlockedAsInstalled = sql(UNLOCKED);
  seedGov();
  sql(`
    insert into auth.users (id, email) values
      ('${PLATFORM}', 'platform-9801@invariant.test'), ('${OUTSIDER}', 'outsider-9801@invariant.test')
      on conflict do nothing;
    insert into auth.mfa_factors (id, user_id, status, factor_type) values
      ('${FACTOR}', '${GOV_ADMIN}', 'verified', 'totp'),
      ('${PLATFORM_FACTOR}', '${PLATFORM}', 'verified', 'totp') on conflict do nothing;
    insert into public.mfa_trusted_devices (user_id, factor_id, token_hash, session_id, expires_at) values
      ('${GOV_ADMIN}', '${FACTOR}', 'trusted-9801', '${TRUSTED_SESSION}', now() + interval '1 day'),
      ('${PLATFORM}', '${PLATFORM_FACTOR}', 'platform-9801', '${PLATFORM_SESSION}', now() + interval '1 day');
    insert into public.platform_admins (user_id, granted_by, reason, scope)
      values ('${PLATFORM}', '${PLATFORM}', 'invariant', 'full') on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${OTHER_ORG}', 'other-9801', 'Other', 'Other') on conflict do nothing;
    insert into public.contacts (organization_id, display_name) values ('${OTHER_ORG}', 'Other contact');
    update public.contacts set is_personal = true, personal_owner_user_id = '${GOV_ADMIN}' where id = '${GOV_CONTACT_1}';
    insert into public.push_subscriptions (organization_id, user_id, endpoint, p256dh, auth)
      values ('${GOV_ORG}', '${GOV_ADMIN}', 'https://push.invalid/9801', 'k', 'a');
    -- The bare Postgres stub has no Storage service: give the table what Supabase gives it.
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select, insert, update, delete on storage.objects to authenticated;
    insert into storage.objects (bucket_id, name) values ('skill-assets', '${GOV_ORG}/policy.pdf');
    -- Only for the Storage stub: its row security is enabled here, after the install.
    do $$ begin
      if to_regprocedure('public.fn_apply_mfa_session_locks()') is not null then
        execute 'select public.fn_apply_mfa_session_locks()';
      end if;
    end $$;
  `);
});

describe("9801 — a password-only session of someone with a factor", () => {
  it("reads and changes no contact", () => {
    expect(contacts(PASSWORD_ONLY)).toBe(0);
    expect(updated(PASSWORD_ONLY)).toBe(0);
  });
  it("cannot add an admin", () => {
    expect(insertAdmin(PASSWORD_ONLY)).toMatch(/row-level security/);
  });
  it("reads no Storage object", () => {
    expect(storageObjects(PASSWORD_ONLY)).toBe(0);
  });
  it("has no role", () => {
    expect(role(PASSWORD_ONLY)).toBe("null");
    expect(memberRole(PASSWORD_ONLY)).toBe("null");
  });
  it("is refused by security definer functions", () => {
    expect(emit(PASSWORD_ONLY)).toMatch(/caller_not_authorized_for_org/);
  });
  it("learns nothing from the personal-contact computed fields", () => {
    expect(personalField(PASSWORD_ONLY, "contato_dono_pessoal")).toBe("null");
    expect(notPersonal(PASSWORD_ONLY)).toBe("true");
  });
});

describe.each([
  ["a trusted device", TRUSTED_DEVICE],
  ["aal2", CODE_PROVEN],
])("9801 — %s keeps everything", (_name, session) => {
  it("reads, changes, administers, reads Storage and calls definers", () => {
    expect(contacts(session)).toBeGreaterThan(0);
    expect(updated(session)).toBe(1);
    expect(insertAdmin(session)).toBe("ok");
    expect(storageObjects(session)).toBe(1);
    expect(role(session)).toBe("admin");
    expect(memberRole(session)).toBe("admin");
    expect(emit(session)).toBe("t");
    expect(personalField(session, "contato_dono_pessoal")).toBe(GOV_ADMIN);
    expect(notPersonal(session)).toBe("false");
  });
});

describe("9801 — someone without a factor keeps everything they had", () => {
  it("reads and changes contacts, reads Storage, keeps the role and calls definers", () => {
    expect(contacts(NO_FACTOR)).toBeGreaterThan(0);
    expect(storageObjects(NO_FACTOR)).toBe(1);
    expect(role(NO_FACTOR)).toBe("agent");
    expect(memberRole(NO_FACTOR)).toBe("admin");
    expect(emit(NO_FACTOR)).toBe("t");
  });
});

describe("9801 — platform power only opens with the code proven in the session", () => {
  it.each([
    ["password only", PLATFORM_PASSWORD_ONLY],
    ["trusted device", PLATFORM_TRUSTED],
  ])("%s reads no organization", (_name, session) => {
    expect(otherOrgContacts(session)).toBe(0);
    expect(as(session, "select public.fn_is_platform_admin();")).toBe("f");
  });
  it("aal2 reads every organization", () => {
    expect(otherOrgContacts(PLATFORM_PROVEN)).toBe(1);
    expect(as(PLATFORM_PROVEN, "select public.fn_is_platform_admin();")).toBe("t");
  });
});

describe("9801 — a support session opened with the code proven", () => {
  it("still reads the supported organization and keeps its role", () => {
    const session = "eeeeeeee-9801-4000-8000-0000000000a4";
    const claims = JSON.stringify({ sub: PLATFORM, aal: "aal2", session_id: session });
    const out = sql(`
      begin;
      insert into auth.sessions (id, user_id, aal) values ('${session}', '${PLATFORM}', 'aal2');
      select fn_start_support('${PLATFORM}', '${session}', '${OTHER_ORG}', null, 'full', 900) \\g /dev/null
      set local role authenticated;
      select set_config('request.jwt.claims', '${claims}', true) \\g /dev/null
      select public.fn_user_role_in_org('${OTHER_ORG}') || ':' ||
             (select count(*) from public.contacts where organization_id = '${OTHER_ORG}');
      rollback;
    `);
    expect(out).toContain("admin:1");
  });
});

describe("9801 — the rest of the contract", () => {
  it("push still reaches the subscriber who has a factor", () => {
    expect(
      sql(`select count(*) from public.fn_push_inscricoes_que_veem_a_conversa('${GOV_ORG}', '${GOV_CONV_UNASSIGNED}');`),
    ).toBe("1");
  });

  it("every table the session reaches has the restrictive lock, as installed", () => {
    expect(unlockedAsInstalled).toBe("");
  });

  it("the tables of every optional module are born locked", () => {
    const out = sql(`
      begin;
      do $$ declare f text; begin
        for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname ~ '^fn_[a-z_]+_provisionar$' and p.pronargs = 0 order by 1
        loop execute 'select ' || f; end loop;
      end $$;
      select 'modules:' || (to_regclass('public.sales') is not null);
      ${UNLOCKED.replace("select coalesce(", "select 'unlocked:' || coalesce(")}
      rollback;
    `);
    expect(out).toContain("modules:true");
    expect(out).toMatch(/^unlocked:$/m);
  }, 120_000); // installs every optional module: 11 to 27 s on a usual runner, 41 s on a busy one

  it("an unproven session belongs to no organization", () => {
    expect(as(PASSWORD_ONLY, "select count(*) from public.fn_user_org_ids();")).toBe("0");
  });

  // Counts calls instead of timing them: a list of 60 000 rows must not ask 60 000 times.
  it.each([
    ["no factor", NO_FACTOR],
    ["aal2", CODE_PROVEN],
    ["a trusted device", TRUSTED_DEVICE],
  ])("the personal-contact fields ask at most once per query (%s)", (_name, session) => {
    // The same query with and without the fields: row security asks its own questions in both.
    const asked = (filter: string) => {
      const out = sql(`
        begin;
        set local track_functions = 'all';
        set local role authenticated;
        select set_config('request.jwt.claims', '${JSON.stringify(session)}', true) \\g /dev/null
        select 'rows:' || count(*) from public.conversations c where c.organization_id = '${GOV_ORG}' ${filter};
        reset role;
        select 'asked:' || coalesce(sum(calls), 0) from pg_stat_xact_user_functions where funcname = 'fn_session_mfa_proven';
        rollback;
      `);
      expect(out).toMatch(/rows:[1-9]/);
      return Number(/asked:(\d+)/.exec(out)?.[1]);
    };
    expect(
      asked("and (public.contato_pessoal(c) is not null or public.contato_dono_pessoal(c) is not null)") - asked(""),
    ).toBeLessThanOrEqual(1);
  });

  it("an answer remembered for one person is not reused for another in the same statement", () => {
    const out = as(
      CODE_PROVEN,
      `select coalesce(public.contato_dono_pessoal(c)::text, 'null') || '/' ||
              set_config('request.jwt.claims', '${JSON.stringify(PASSWORD_ONLY)}', true)
         from public.conversations c where c.id = '${GOV_CONV_UNASSIGNED}';
       select coalesce(public.contato_dono_pessoal(jsonb_populate_record(null::public.conversations,
         jsonb_build_object('id', '${GOV_CONV_UNASSIGNED}', 'organization_id', '${GOV_ORG}', 'contact_id', '${GOV_CONTACT_1}')))::text, 'null');`,
    );
    expect(out).toBe("null");
  });

  // Since 9795 a message follows its conversation, with no platform shortcut that would open a personal one.
  it("the platform question of the message list is the conversation's, asked once per statement", () => {
    const mensagens = sql(`select qual from pg_policies
      where schemaname = 'public' and tablename = 'messages' and policyname = 'messages_select' and cmd = 'SELECT';`);
    expect(mensagens).toMatch(/FROM conversations c\s+WHERE \(c\.id = messages\.conversation_id\)/);
    expect(mensagens).not.toMatch(/fn_is_platform_admin/);
    expect(sql(`select qual from pg_policies where policyname = 'conversations_select';`)).toMatch(
      /SELECT fn_is_platform_admin\(\)/,
    );
  });

  it("only the server can end someone's sessions", () => {
    expect(
      sql(`select has_function_privilege('anon', 'public.fn_end_user_sessions(uuid, uuid)', 'execute'),
                  has_function_privilege('authenticated', 'public.fn_end_user_sessions(uuid, uuid)', 'execute'),
                  has_function_privilege('service_role', 'public.fn_end_user_sessions(uuid, uuid)', 'execute');`),
    ).toBe("f|f|t");
  });

  it("ending sessions removes only that person's", () => {
    const out = sql(`
      begin;
      insert into auth.sessions (id, user_id, aal) values
        ('eeeeeeee-9801-4000-8000-0000000000b1', '${GOV_ADMIN}', 'aal1'),
        ('eeeeeeee-9801-4000-8000-0000000000b2', '${GOV_AGENT_A}', 'aal1');
      set local role service_role;
      select public.fn_end_user_sessions('${GOV_ADMIN}') > 0;
      reset role;
      select 'left:' || string_agg(user_id::text, ',') from auth.sessions
        where id::text like 'eeeeeeee-9801-4000-8000-0000000000b%';
      rollback;
    `);
    expect(out).toContain(`left:${GOV_AGENT_A}`);
    expect(out).not.toContain(`,${GOV_ADMIN}`);
  });

  it("recovery codes are found by their hash through an index", () => {
    expect(
      sql(`select count(*) from pg_indexes where tablename = 'user_recovery_codes' and indexdef like '%(code_hash)%';`),
    ).not.toBe("0");
  });

  it("server-only tables keep zero policies from this migration", () => {
    expect(
      sql(`select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
            where p.polname = 'mfa_session_proven' and c.relnamespace = 'public'::regnamespace
              and not has_any_column_privilege('authenticated', c.oid, 'select,insert,update')
              and not has_table_privilege('authenticated', c.oid, 'delete');`),
    ).toBe("0");
  });

  it("running the locks again changes nothing", () => {
    const snapshot = () => sql(`select md5(string_agg(oid::text, ',' order by oid)) from pg_policy where polname = 'mfa_session_proven';`);
    const before = snapshot();
    sql("select public.fn_apply_mfa_session_locks();");
    expect(snapshot()).toBe(before);
  });

  it("no client role can run the lock function, and anon cannot ask the question", () => {
    expect(
      sql(`select has_function_privilege('anon', 'public.fn_apply_mfa_session_locks()', 'execute'),
                  has_function_privilege('authenticated', 'public.fn_apply_mfa_session_locks()', 'execute'),
                  has_function_privilege('service_role', 'public.fn_apply_mfa_session_locks()', 'execute'),
                  has_function_privilege('anon', 'public.fn_session_mfa_proven()', 'execute');`),
    ).toBe("f|f|f|f");
  });

  it("the question is asked once per statement, not once per row", () => {
    const plan = sql(`
      begin;
      set local role authenticated;
      select set_config('request.jwt.claims', '${JSON.stringify(CODE_PROVEN)}', true) \\g /dev/null
      explain (analyze, costs off, timing off, summary off) select count(*) from public.crm_pipelines;
      rollback;
    `);
    expect(plan).toMatch(/InitPlan/);
    expect(plan).not.toMatch(/Filter:[^\n]*fn_session_mfa_proven\(\)/);
  });
});

/**
 * A token issued before the factor was removed stays signed until it expires. The session
 * it belongs to is gone, so the database stops accepting it at once.
 */
describe("9801 — access already issued ends with the factor", () => {
  const OLD = "eeeeeeee-9801-4000-8000-0000000000c1";
  const KEPT = "eeeeeeee-9801-4000-8000-0000000000c2";
  const claims = (sub: string, session_id: string | null, aal = "aal1") =>
    JSON.stringify(session_id ? { sub, aal, session_id } : { sub, aal });

  /** Sessions exist, the factor goes, `end` runs; then `query` with the given claims. */
  function afterRemoval(user: string, end: string, token: string, query: string): string {
    const out = sql(`
      begin;
      insert into auth.sessions (id, user_id, aal) values ('${OLD}', '${user}', 'aal1'), ('${KEPT}', '${user}', 'aal2');
      ${end}
      delete from auth.mfa_factors where user_id = '${user}';
      set local role authenticated;
      select set_config('request.jwt.claims', '${token}', true) \\g /dev/null
      ${query}
      rollback;
    `);
    return out.split("\n").filter((l) => !/^(BEGIN|ROLLBACK|SET|RESET|INSERT|DELETE|DO)\b/.test(l)).pop() ?? "";
  }

  const byServer = (user: string) => `set local role service_role;
      select public.fn_end_user_sessions('${user}') \\g /dev/null
      reset role;`;
  const byOwner = `set local role authenticated;
      select set_config('request.jwt.claims', '${claims(GOV_ADMIN, KEPT, "aal2")}', true) \\g /dev/null
      select public.fn_end_other_sessions() \\g /dev/null
      reset role;`;
  const everything = `select (select count(*) from public.contacts) || ':' ||
      (select count(*) from storage.objects) || ':' ||
      coalesce(public.fn_user_role_in_org('${GOV_ORG}'), 'null') || ':' ||
      coalesce(public.fn_member_role_in_org('${GOV_ADMIN}', '${GOV_ORG}'), 'null') || ':' ||
      (select count(*) from public.fn_user_org_ids());`;

  it.each([
    ["ended by the server", byServer(GOV_ADMIN), claims(GOV_ADMIN, OLD)],
    ["ended by the owner", byOwner, claims(GOV_ADMIN, OLD)],
  ])("an old password-only token reads nothing (%s)", (_name, end, token) => {
    expect(afterRemoval(GOV_ADMIN, end, token, everything)).toBe("0:0:null:null:0");
  });

  it("the session that removed the factor goes on", () => {
    expect(afterRemoval(GOV_ADMIN, byOwner, claims(GOV_ADMIN, KEPT, "aal2"), everything)).toMatch(/^[1-9]\d*:1:admin:admin:[1-9]/);
  });

  it("an old token loses platform power too", () => {
    const query = `select public.fn_is_platform_admin() || ':' || public.fn_is_platform_admin_full();`;
    expect(afterRemoval(PLATFORM, byServer(PLATFORM), claims(PLATFORM, OLD), query)).toBe("false:false");
  });

  it("claims without a session, as the push evaluation writes them, are still answered", () => {
    expect(afterRemoval(GOV_ADMIN, byServer(GOV_ADMIN), claims(GOV_ADMIN, null, "aal2"),
      `select public.fn_user_role_in_org('${GOV_ORG}');`)).toBe("admin");
  });

  it("an account that never had a factor is not looked up in the sessions", () => {
    expect(as(NO_FACTOR, `select public.fn_user_role_in_org('${GOV_ORG}');`)).toBe("agent");
  });

  const THIRD = "eeeeeeee-9801-4000-8000-0000000000c3";

  // With agencies on, the signed-in admin of an agency organization has authority over it.
  const agencies = `insert into public.platform_config (chave, valor) values ('MODULO_AGENCIAS', 'ligado')
        on conflict (chave) do update set valor = 'ligado';
      insert into public.agencia_configuracoes (organization_id, habilitada, limite_clientes) values ('${GOV_ORG}', true, 2)
        on conflict (organization_id) do update set habilitada = true;
      update public.user_organizations set accepted_at = now()
        where user_id = '${GOV_ADMIN}' and organization_id = '${GOV_ORG}';`;
  const authority = `reset role;
      select public.fn_agencia_autoridade('${GOV_ADMIN}', '${GOV_ORG}') || ':' || public.fn_agencia_pode_gerir('${GOV_ORG}');`;

  it("an old token loses agency authority", () => {
    expect(afterRemoval(GOV_ADMIN, byServer(GOV_ADMIN) + agencies, claims(GOV_ADMIN, OLD), authority)).toBe("false:false");
    expect(afterRemoval(GOV_ADMIN, byOwner + agencies, claims(GOV_ADMIN, KEPT, "aal2"), authority)).toBe("true:true");
  });

  it("an ended session cannot end the others, whatever level its token says", () => {
    expect(() =>
      afterRemoval(GOV_ADMIN, byServer(GOV_ADMIN), claims(GOV_ADMIN, OLD, "aal2"), "select public.fn_end_other_sessions();"),
    ).toThrow(/mfa_required/);
  });

  it("a live session of another account does not keep a token alive", () => {
    const someoneElses = `insert into auth.sessions (id, user_id, aal) values ('${THIRD}', '${GOV_AGENT_A}', 'aal1');`;
    expect(afterRemoval(GOV_ADMIN, byServer(GOV_ADMIN) + someoneElses, claims(GOV_ADMIN, THIRD), everything)).toBe(
      "0:0:null:null:0",
    );
  });

  it("the server can end every session but one", () => {
    const keeping = `set local role service_role;
      select public.fn_end_user_sessions('${GOV_ADMIN}', '${KEPT}') \\g /dev/null
      reset role;`;
    expect(afterRemoval(GOV_ADMIN, keeping, claims(GOV_ADMIN, OLD), everything)).toBe("0:0:null:null:0");
    expect(afterRemoval(GOV_ADMIN, keeping, claims(GOV_ADMIN, KEPT), everything)).toMatch(/^[1-9]\d*:1:admin:admin:[1-9]/);
  });

  // A mark only matters while a token issued before it can still be presented.
  it.each([
    // Not the person whose 29-day mark is counted: ending their own would write it anew.
    ["the server", byServer(GOV_ADMIN)],
    ["the owner", byOwner],
  ])("ending sessions (%s) drops marks older than any token", (_name, end) => {
    const marks = `insert into public.mfa_session_cutoffs (user_id, ended_at) values
          ('${PLATFORM}', now() - interval '31 days'), ('${GOV_AGENT_A}', now() - interval '29 days')
        on conflict (user_id) do update set ended_at = excluded.ended_at;`;
    const left = `reset role;
        select count(*) filter (where user_id = '${PLATFORM}') || ':' || count(*) filter (where user_id = '${GOV_AGENT_A}')
          from public.mfa_session_cutoffs;`;
    expect(afterRemoval(GOV_ADMIN, marks + end, claims(GOV_ADMIN, KEPT, "aal2"), left)).toBe("0:1");
  });

  it("only a session that proved the code can end the others", () => {
    expect(attempt(PASSWORD_ONLY, "select public.fn_end_other_sessions();")).toMatch(/mfa_required/);
    expect(attempt(NO_FACTOR, "select public.fn_end_other_sessions();")).toMatch(/mfa_required/);
    expect(
      sql(`select has_function_privilege('anon', 'public.fn_end_other_sessions()', 'execute'),
                  has_function_privilege('authenticated', 'public.fn_session_revoked()', 'execute'),
                  has_table_privilege('authenticated', 'public.mfa_session_cutoffs', 'select');`),
    ).toBe("f|f|f");
  });
});
