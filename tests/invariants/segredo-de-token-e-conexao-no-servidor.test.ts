/**
 * 9794 — O TOKEN DE API É ESCRITO PELO SERVIDOR, E O SEGREDO DE TOKEN E DE CONEXÃO FICA NELE.
 *
 * Mede o banco instalado do zero (baseline aplicado uma vez) e o atualizado (duas), pelo
 * catálogo, e o comportamento com o JWT de cada papel. Cada recusa tem o par que passa.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_AGENT_A, GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_STAGE, countAs, seedGov, sql } from "./gov-helpers";

const container = process.env.TEST_DB_CONTAINER;
const molde = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO;
if (!container || !molde) {
  throw new Error("TEST_DB_CONTAINER/TEST_DB_TEMPLATE_UMA_APLICACAO ausentes — rode via `pnpm test:db` (scripts/test-db.sh).");
}
const INSTALADO = "inv_9794_uma_aplicacao";
const TOKEN = "97940000-1111-4000-8000-000000000001";
const FONTE = "97940000-2222-4000-8000-000000000001";

/** Tabela → o que a sessão não lê, e se ela escreve (a policy decide o papel). */
const TABELAS: Array<[tabela: string, segredos: string[], sessaoEscreve: boolean]> = [
  ["api_tokens", ["token_hash"], false],
  ["calendar_connections", ["oauth_access_token_encrypted", "oauth_refresh_token_encrypted"], false],
  ["external_db_connections", ["password_encrypted", "password_iv", "password_tag"], false],
  ["voip_trunk_settings", ["password_encrypted", "password_iv", "password_tag"], true],
  ["webhook_sources", ["meta_page_token_encrypted", "secret_encrypted"], true],
];

function psql(db: string, script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container as string, "psql", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-qtA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: "pipe" },
  ).trim();
}

/** Roda o DML e desfaz. Devolve as linhas afetadas, ou o texto do erro. */
function tentar(papel: "authenticated" | "service_role", usuario: string | null, dml: string): string {
  try {
    const saida = psql(
      "postgres",
      `begin;
       set local role ${papel};
       select set_config('request.jwt.claims', '${usuario ? JSON.stringify({ sub: usuario, role: papel }) : "{}"}', true);
       with w as (${dml} returning 1) select 'L:' || count(*) from w;
       rollback;`,
    );
    return /L:(\d+)/.exec(saida)?.[1] ?? saida;
  } catch (erro) {
    return (erro as { stderr?: string }).stderr ?? String(erro);
  }
}

beforeAll(() => {
  psql("template1", `drop database if exists ${INSTALADO} with (force);\ncreate database ${INSTALADO} template ${molde};`);
  seedGov();
  sql(`
    insert into public.api_tokens (id, organization_id, created_by, name, prefix, token_hash, scopes)
      values ('${TOKEN}', '${GOV_ORG}', '${GOV_ADMIN}', 'Token 9794', 'dsk_9794', '\\x9794'::bytea, '["mcp:read"]');
    insert into public.webhook_sources (id, organization_id, name, path_token, default_pipeline_id, default_stage_id)
      values ('${FONTE}', '${GOV_ORG}', 'Fonte 9794', 'endereco-9794', '${GOV_PIPELINE}', '${GOV_STAGE}');
    insert into public.voip_trunk_settings (organization_id, host, username, password_encrypted, password_iv, password_tag, password_last4, endpoint_name)
      values ('${GOV_ORG}', 'sip.exemplo.invalid', 'u', '\\x01', '\\x02', '\\x03', '1234', 'tronco-9794');
    insert into public.external_db_connections (organization_id, label, host, database_name, username, password_encrypted, password_iv, password_tag)
      values ('${GOV_ORG}', 'Conexão 9794', 'banco.exemplo.invalid', 'd', 'u', '\\x01', '\\x02', '\\x03');
  `);
});

afterAll(() => {
  psql("template1", `drop database if exists ${INSTALADO} with (force);`);
});

describe.each([["instalação", INSTALADO], ["atualização", "postgres"]])("catálogo — %s", (_modo, db) => {
  it.each(TABELAS)("%s: a sessão lê toda coluna menos o segredo", (tabela, segredos) => {
    const fechadas = psql(
      db,
      `select a.attname from pg_attribute a
        where a.attrelid = 'public.${tabela}'::regclass and a.attnum > 0 and not a.attisdropped
          and not has_column_privilege('authenticated', a.attrelid, a.attname, 'select')
        order by a.attname collate "C";`,
    ).split("\n");
    expect(
      fechadas,
      `coluna nova em ${tabela}: \`grant select (<coluna>) on public.${tabela} to authenticated\` na migration dela e no ` +
        "mesmo bloco do baseline. Se for segredo, o nome termina em _encrypted, _iv, _tag ou _hash e ela entra em TABELAS.",
    ).toEqual(segredos);
  });

  it.each(TABELAS)("%s: privilégio de escrita, de anon e do servidor", (tabela, _segredos, sessaoEscreve) => {
    const tem = (papel: string, acao: string) =>
      psql(db, `select has_table_privilege('${papel}', 'public.${tabela}', '${acao}');`) === "t";
    for (const acao of ["insert", "update", "delete"]) {
      expect(tem("authenticated", acao), `authenticated ${acao}`).toBe(sessaoEscreve);
      expect(tem("service_role", acao), `service_role ${acao}`).toBe(true);
    }
    expect(tem("service_role", "select")).toBe(true);
    expect(tem("authenticated", "truncate, references, trigger")).toBe(false);
    expect(psql(db, `select has_any_column_privilege('anon', 'public.${tabela}', 'select, insert, update');`)).toBe("f");
  });
});

it("no other secret column is readable by the session: a new one needs a decision here", () => {
  const readable = sql(`select c.relname || '.' || a.attname from pg_attribute a
      join pg_class c on c.oid = a.attrelid and c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
     where a.attnum > 0 and not a.attisdropped and a.attname ~ '(secret|_encrypted|token_hash|path_token|private_key)'
       and has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT') order by 1;`).trim().split("\n");
  expect(readable).toEqual([
    "contacts.cpf_encrypted", // ciphertext, on the rows the person sees
    "organizations.mcp_externo_chave_encrypted", // ciphertext; the key never leaves the server
    "pagamento_recebimentos.aviso_token_hash", // digest
    "webhook_sources.path_token", // the address itself, shown to managers, who create it
  ]);
  expect(sql(`select count(*) from pg_policies where tablename = 'webhook_sources' and cmd = 'SELECT'
    and permissive = 'PERMISSIVE' and qual not like '%fn_role_at_least(organization_id, ''manager''::text)%';`).trim()).toBe("0");
});

it("a migration aplica sobre o privilégio de tabela inteira, reaplica e dá o mesmo privilégio do baseline", () => {
  const nomes = TABELAS.map(([t]) => `'public.${t}'::regclass`).join(", ");
  const acl = () =>
    psql(
      INSTALADO,
      `select c.relname, (select array_agg(x::text order by x::text collate "C") from unnest(c.relacl) x) from pg_class c where c.oid in (${nomes})
       union all
       select a.attrelid::regclass || '.' || a.attname, a.attacl::text[] from pg_attribute a where a.attrelid in (${nomes}) and a.attacl is not null
       order by 1;`,
    );
  const doBaseline = acl();
  const arquivo = readdirSync("supabase/migrations").find((f) => /_9794_/.test(f));
  const migration = readFileSync(`supabase/migrations/${arquivo}`, "utf8");
  psql(INSTALADO, `grant all on ${TABELAS.map(([t]) => `public.${t}`).join(", ")} to anon, authenticated;`);
  expect(acl()).not.toBe(doBaseline);
  // 9860 later takes the session write of `external_db_connections` back.
  const depois = readdirSync("supabase/migrations").find((f) => /_9860_/.test(f));
  const seguinte = readFileSync(`supabase/migrations/${depois}`, "utf8");
  psql(INSTALADO, `${migration}\n${seguinte}\n${migration}\n${seguinte}`);
  expect(acl()).toBe(doBaseline);
});

describe("comportamento por papel", () => {
  const criar = `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash, scopes)
    values ('${GOV_ORG}', '${GOV_ADMIN}', 'Outro 9794', 'dsk_9794b', '\\x9795'::bytea, '["mcp:read"]')`;
  const comandos = [
    criar,
    `update public.api_tokens set name = name where id = '${TOKEN}'`,
    `delete from public.api_tokens where id = '${TOKEN}'`,
  ];

  it("o administrador lê o token da empresa e não o escreve pela sessão; o servidor escreve", () => {
    expect(countAs(GOV_ADMIN, `select count(prefix) from public.api_tokens where id = '${TOKEN}';`)).toBe(1);
    expect(countAs(GOV_MANAGER, `select count(prefix) from public.api_tokens where id = '${TOKEN}';`)).toBe(0);
    for (const c of comandos) {
      expect(tentar("authenticated", GOV_ADMIN, c)).toContain("permission denied");
      expect(tentar("service_role", null, c)).toBe("1");
    }
  });

  it.each(TABELAS)("%s: nem o administrador lê o segredo pela sessão; o servidor lê", (tabela, segredos) => {
    for (const coluna of [...segredos, "*"]) {
      expect(() => countAs(GOV_ADMIN, `select ${coluna} from public.${tabela};`)).toThrow(/permission denied/);
    }
    expect(() => sql(`set role service_role; select * from public.${tabela};`)).not.toThrow();
  });

  it("as telas seguem lendo: fonte (manager), tronco e banco externo pelas views", () => {
    const fonte = `select count(path_token) from public.webhook_sources where id = '${FONTE}';`;
    expect([GOV_AGENT_A, GOV_MANAGER].map((u) => countAs(u, fonte))).toEqual([0, 1]);
    expect(countAs(GOV_AGENT_A, `select count(host) from public.voip_trunk_settings_safe where organization_id = '${GOV_ORG}';`)).toBe(1);
    expect(countAs(GOV_AGENT_A, `select count(receitas_count) from public.external_db_connections_safe where organization_id = '${GOV_ORG}';`)).toBe(1);
  });

  it("o banco externo só o servidor escreve", () => {
    const c = `update public.external_db_connections set sources = sources where organization_id = '${GOV_ORG}'`;
    expect(tentar("authenticated", GOV_ADMIN, c)).toContain("permission denied");
    expect(tentar("service_role", null, c)).toBe("1");
  });

  it("a escrita das conexões pela sessão segue o papel da policy", () => {
    expect(tentar("authenticated", GOV_MANAGER, `update public.webhook_sources set name = 'x' where id = '${FONTE}'`)).toBe("1");
    expect(tentar("authenticated", GOV_ADMIN, `update public.voip_trunk_settings set host = host where organization_id = '${GOV_ORG}'`)).toBe("1");
    expect(tentar("authenticated", GOV_AGENT_A, `update public.webhook_sources set name = 'x' where id = '${FONTE}'`)).toBe("0");
  });
});
