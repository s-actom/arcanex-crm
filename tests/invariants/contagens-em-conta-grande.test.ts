/**
 * The inbox counts on a large account (migration 9839). The function used to ask three questions per conversation; now it
 * asks once per distinct answer. It must return what the former one returned, for every role and every filter: the former
 * body is read from its own migration (9765, never edited) and both run over random rows.
 *
 * Two conversations share an answer when they agree on `chave`. A column `comando_da_conversa` starts reading has to
 * join it, so the list of columns it reads is pinned here.
 */
import { readFileSync, readdirSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const id = (grupo: string, n: number) => `98390000-${grupo}-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id("0000", 1);
const OUTRA = id("0000", 2);
const U = { admin: id("1111", 1), manager: id("1111", 2), viewer: id("1111", 3), agent: id("1111", 4), colleague: id("1111", 5),
  outsider: id("1111", 6), platform: id("1111", 7), support: id("1111", 8), unproven: id("1111", 9) };
const LOGIN = id("9999", 8);
const CANAIS = [1, 2, 3, 4].map((n) => id("2222", n));
const FILAS = [1, 2].map((n) => id("3333", n));
const lista = (v: readonly string[]) => `'{${v.join(",")}}'`;

function antiga(): string {
  const pasta = "supabase/migrations";
  const ficheiro = readdirSync(pasta).find((f) => f.includes("_9765_"))!;
  const texto = readFileSync(`${pasta}/${ficheiro}`, "utf8");
  const inicio = texto.indexOf("create or replace function public.fn_inbox_contagens(");
  return texto.slice(inicio, texto.indexOf("$$;", inicio) + 3).replace("fn_inbox_contagens", "fn_contagens_linha_a_linha");
}

beforeAll(() => {
  sql(`
    ${antiga()}
    grant execute on function public.fn_contagens_linha_a_linha to authenticated, service_role;
    insert into auth.users (id, email) values ${Object.entries(U).map(([n, u]) => `('${u}', '${n}-9839@invariant.test')`).join(",")};
    insert into auth.sessions (id, user_id, aal) values ('${LOGIN}', '${U.support}', 'aal1');
    insert into auth.mfa_factors (id, user_id, factor_type, status) values ('${id("8888", 1)}', '${U.unproven}', 'totp', 'verified');
    insert into organizations (id, slug, legal_name, display_name) values ('${ORG}', 'inv-9839', 'A', 'A'), ('${OUTRA}', 'inv-9839-b', 'B', 'B');
    insert into user_organizations (user_id, organization_id, role, accepted_at) values
      ('${U.admin}', '${ORG}', 'admin', now()), ('${U.manager}', '${ORG}', 'manager', now()), ('${U.viewer}', '${ORG}', 'viewer', now()),
      ('${U.agent}', '${ORG}', 'agent', now()), ('${U.colleague}', '${ORG}', 'agent', now()), ('${U.unproven}', '${ORG}', 'admin', now()),
      ('${U.outsider}', '${OUTRA}', 'admin', now()), ('${U.support}', '${OUTRA}', 'admin', now());
    insert into platform_admins (user_id, granted_by, scope, mfa_required, reason) values
      ('${U.platform}', '${U.platform}', 'full', false, 'test'), ('${U.support}', '${U.support}', 'full', false, 'test');
    select fn_start_support('${U.support}', '${LOGIN}', '${ORG}', '${OUTRA}', 'support_readonly', 3600);

    set session_replication_role = replica;
    -- 1 has an agent, 2 has nobody, 3 only answers its test list, 4 answers through an agent that is paused
    insert into channel_sessions (id, organization_id, provider, waha_session_name, webhook_secret_encrypted, status, metadata)
      select c.id::uuid, '${ORG}', 'waha', 'inv-9839-' || c.n, '\\x00', 'WORKING', case when c.n = 3
        then '{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live","ai_test_phone_numbers":["+351910000003","+351910000006","+351910000009"]}' else '{}' end::jsonb
        from unnest(${lista(CANAIS)}::text[]) with ordinality c(id, n);
    insert into ai_agents (id, organization_id, name, system_prompt) select ('98390000-aaaa-4000-8000-00000000000' || n)::uuid, '${ORG}', 'A' || n, 'x' from unnest(array[1,3,4]) n;
    insert into ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status)
      select ('98390000-bbbb-4000-8000-00000000000' || n)::uuid, '${ORG}', ('98390000-aaaa-4000-8000-00000000000' || n)::uuid, 1, 'x', 'anthropic', 'm',
             ('98390000-2222-4000-8000-00000000000' || n)::uuid, 'published' from unnest(array[1,3,4]) n;
    update ai_agents a set published_version_id = v.id, paused_at = case when a.name = 'A4' then now() end from ai_agent_versions v where v.agent_id = a.id and a.organization_id = '${ORG}';
    insert into attendant_sectors (id, organization_id, name) values ('${FILAS[0]}', '${ORG}', 'F1'), ('${FILAS[1]}', '${ORG}', 'F2');
    insert into attendant_sector_members (organization_id, sector_id, user_id) values ('${ORG}', '${FILAS[1]}', '${U.agent}');

    select setseed(0.9839);
    insert into contacts (id, organization_id, name, phone_number, is_personal, personal_owner_user_id, created_by_user_id)
      select ('98390000-4444-4000-8000-' || lpad(i::text, 12, '0'))::uuid, '${ORG}', 'C' || i, '+3519100' || lpad(i::text, 5, '0'),
             i % 7 = 0, case when i % 7 = 0 then (array['${U.agent}','${U.colleague}','${U.admin}'])[1 + i % 3]::uuid end,
             case when random() < 0.2 then '${U.agent}'::uuid end
        from generate_series(1, 150) i;
    insert into conversations (organization_id, contact_id, channel_session_id, status, assigned_to_user_id, sector_id, unread_count_for_assignee,
                               bot_silenced_until, contato_trava_humano, is_group, group_chat_id)
      select '${ORG}', c.id, s.id::uuid, (array['open','pending','resolved','claimed','ai_handling','closed','archived'])[1 + floor(random() * 7)],
             (array[null, null, '${U.agent}', '${U.colleague}', '${U.admin}'])[1 + floor(random() * 5)]::uuid,
             (array[null, '${FILAS[0]}', '${FILAS[1]}'])[1 + floor(random() * 3)]::uuid, floor(random() * 2),
             (array[null, null, 'infinity', '2020-01-01', '2020-06-01'])[1 + floor(random() * 5)]::timestamptz,
             random() < 0.2, g.sim, case when g.sim then c.id::text || '@g.us' end
        from contacts c cross join unnest(${lista(CANAIS)}::text[]) s(id) cross join lateral (select random() < 0.15 and c.id is not null as sim) g
       where c.organization_id = '${ORG}';
    insert into conversation_participants (organization_id, conversation_id, user_id, joined_at)
      select '${ORG}', v.id, '${U.agent}', now() from (select id from conversations where organization_id = '${ORG}' order by md5(id::text) limit 40) v;
    set session_replication_role = origin;
    analyze contacts; analyze conversations;
  `);
});

const TODOS = lista(["aguardando", "ninguem", "automatico"]);
/** canal, setor, atendente, só não lidas, comandos, pré-filtro, canais desativados. */
const FILTROS: (readonly [string, string, string, boolean, string, boolean, string])[] = [
  ["null", "null", "null", false, TODOS, true, "'{}'"],
  ["null", "null", "null", false, lista(["aguardando", "ninguem"]), true, "'{}'"],
  ["null", "null", "null", false, lista(["humano", "encerrada", "aguardando"]), false, "'{}'"],
  [`'${CANAIS[2]}'`, "null", "null", false, TODOS, true, "'{}'"],
  ["null", `'${FILAS[1]}'`, "null", true, TODOS, true, "'{}'"],
  ["null", "null", `'${U.agent}'`, false, lista(["humano"]), false, "'{}'"],
  ["null", "null", "null", true, TODOS, true, lista([CANAIS[0]!, CANAIS[3]!])],
];
const chamada = (funcao: string, quem: string, [canal, setor, atendente, naoLidas, comandos, pre, desativados]: (typeof FILTROS)[number]) =>
  `public.${funcao}('${ORG}', ${canal}, ${setor}, ${atendente}, ${naoLidas}, '${quem}',
     array(select conversation_id from conversation_participants where user_id = '${quem}' and left_at is null), ${comandos}, ${pre},
     '{closed,archived,resolved}', '{closed,archived}', ${desativados}, ${lista(FILAS)}, 100)`;

/** Every filter, both ways, as one person: what differed, and how many conversations they count. */
function comparar(quem: string, definicoes: string, papel = "authenticated"): { diferentes: string[]; vistas: number } {
  const claims = JSON.stringify({ sub: quem, aal: "aal1", ...(quem === U.support ? { session_id: LOGIN } : {}) });
  const linhas = sql(`
    update organizations set settings = '${definicoes}' where id = '${ORG}';
    -- The former body has no "set jit = off" of its own; compiling it is most of the time and none of the answer.
    set jit = off;
    set role ${papel};
    select set_config('request.jwt.claims', '${papel === "authenticated" ? claims : ""}', false);
    ${FILTROS.map((f, i) => `select 'r|${i}|' || (velho = novo) || '|' || (novo ->> 'all') || '|' || velho || '|' || novo
      from (select ${chamada("fn_contagens_linha_a_linha", quem, f)} as velho, ${chamada("fn_inbox_contagens", quem, f)} as novo) x;`).join("\n")}
  `).split("\n").filter((l) => l.startsWith("r|"));
  expect(linhas).toHaveLength(FILTROS.length);
  return { diferentes: linhas.filter((l) => !l.startsWith("r|") || l.split("|")[2] !== "true"), vistas: Number(linhas[0]!.split("|")[3]) };
}

const VISIBILIDADE = {
  "sees the free ones": '{"visibility_mode":"own_and_unassigned"}',
  "sees only their own": '{"visibility_mode":"own"}',
  "sees only their own, contacts of others hidden": '{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}',
  "sees all": '{"visibility_mode":"all"}',
};

describe("the counts are the ones the former function gave", () => {
  for (const [nome, definicoes] of Object.entries(VISIBILIDADE)) {
    it(`company where an agent ${nome}`, () => {
      const vistas = Object.fromEntries((["admin", "manager", "viewer", "agent", "colleague", "platform", "support", "outsider", "unproven"] as const).map((p) => {
        const r = comparar(U[p], definicoes);
        expect(r.diferentes, p).toEqual([]);
        return [p, r.vistas];
      }));
      expect(vistas).toMatchObject({ outsider: 0, unproven: 0 });
      for (const p of ["admin", "manager", "viewer", "platform", "support"]) expect(vistas[p], p).toBe(vistas.admin);
      expect(vistas.admin).toBeGreaterThan(300);
      expect(vistas.agent).toBeGreaterThan(50);
      if (!nome.includes("all")) expect(vistas.agent).toBeLessThan(vistas.admin!);
    });
  }

  it("on the server key", () => expect(comparar(U.agent, "{}", "service_role").diferentes).toEqual([]));
});

describe("what makes it fast", () => {
  /** Calls to each function while counting, as one person. */
  const chamadas = (quem: string) => JSON.parse(sql(`
    set track_functions = 'all';
    begin;
    set local role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${quem}","aal":"aal1"}', true);
    select ${chamada("fn_inbox_contagens", quem, FILTROS[0]!)};
    set local role postgres;
    select coalesce(jsonb_object_agg(funcname, calls), '{}') from pg_stat_xact_user_functions where funcname in ('comando_da_conversa', 'contato_pessoal', 'contato_dono_pessoal');
    commit;`).split("\n").at(-2)!) as Record<string, number>;

  it("one question per distinct answer, and none per personal contact, for whoever sees every contact", () => {
    const porLer = Number(sql(`select count(*) from conversations where organization_id = '${ORG}' and assigned_to_user_id is null and status not in ('closed','archived','resolved')`));
    sql(`update organizations set settings = '{}' where id = '${ORG}'`);
    for (const quem of [U.admin, U.manager]) {
      const n = chamadas(quem);
      expect(n.contato_pessoal ?? 0).toBe(0);
      expect(n.contato_dono_pessoal ?? 0).toBe(0);
      expect(n.comando_da_conversa).toBeGreaterThan(0);
      expect(n.comando_da_conversa).toBeLessThan(porLer);
    }
  });

  it("the columns the command reads are the ones that tell two conversations apart", () => {
    expect(sql(`select string_agg(distinct x[1], ',' order by x[1]) from pg_proc, regexp_matches(prosrc, '\\$1\\.(\\w+)', 'g') x
                 where oid = 'public.fn_comando_da_conversa_da_linha(public.conversations)'::regprocedure`))
      .toBe("assigned_to_user_id,bot_silenced_until,channel_session_id,contact_id,contato_trava_humano,is_group,organization_id,status");
  });
});
