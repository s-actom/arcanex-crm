/**
 * Connections between rows stay inside one organization, enforced by the database:
 * store links, internal note files, voice sessions and published agent versions.
 * Every case runs inside a rolled-back transaction with two organizations.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 1,
});

interface Org {
  id: string;
  channel: string;
  contact: string;
  conversation: string;
  agent: string;
  version: string;
}

let db: pg.PoolClient;
let a: Org;
let b: Org;
let manager: string;
let admin: string;
let member: string;

async function seedOrg(): Promise<Org> {
  const o: Org = {
    id: randomUUID(),
    channel: randomUUID(),
    contact: randomUUID(),
    conversation: randomUUID(),
    agent: randomUUID(),
    version: randomUUID(),
  };
  await db.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1, $2, 'Org', 'Org')",
    [o.id, `org-${o.id}`],
  );
  await db.query(
    "insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')",
    [o.channel, o.id, `waha-${o.id}`],
  );
  await db.query("insert into contacts (id, organization_id, display_name) values ($1, $2, 'Contact')", [o.contact, o.id]);
  await db.query(
    "insert into conversations (id, organization_id, contact_id, channel_session_id) values ($1, $2, $3, $4)",
    [o.conversation, o.id, o.contact, o.channel],
  );
  await db.query("insert into ai_agents (id, organization_id, name, system_prompt) values ($1, $2, 'Agent', 'x')", [o.agent, o.id]);
  await db.query(
    `insert into ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, status, channel_session_id)
     values ($1, $2, $3, 1, 'x', 'anthropic', 'm', 'published', $4)`,
    [o.version, o.id, o.agent, o.channel],
  );
  return o;
}

async function seedUser(role: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@invariant.test`]);
  await db.query(
    "insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, $3, now())",
    [id, a.id, role],
  );
  return id;
}

/** Runs one statement as a signed-in user (uuid) or as the server ("server"). */
async function run(who: string, text: string, params: unknown[] = []): Promise<{ code: string | null; count: number }> {
  await db.query("savepoint attempt");
  try {
    if (who === "server") {
      await db.query("set local role service_role");
    } else {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: who, role: "authenticated" }),
      ]);
      await db.query("set local role authenticated");
    }
    const r = await db.query(text, params);
    await db.query("reset role");
    await db.query("release savepoint attempt");
    return { code: null, count: r.rowCount ?? 0 };
  } catch (e) {
    await db.query("rollback to savepoint attempt");
    return { code: (e as { code?: string }).code ?? "unknown", count: 0 };
  }
}
const accepted = { code: null, count: 1 };

beforeEach(async () => {
  db = await pool.connect();
  await db.query("begin");
  a = await seedOrg();
  b = await seedOrg();
  manager = await seedUser("manager");
  admin = await seedUser("admin");
  member = await seedUser("agent");
});
afterEach(async () => {
  await db.query("rollback");
  db.release();
});
afterAll(async () => {
  await pool.end();
});

describe("a Nuvemshop store number is written only by the server", () => {
  const insert = `insert into tenant_integrations
      (organization_id, provider, status, store_metadata, oauth_access_token_encrypted, webhook_secret_encrypted)
    values ($1, $2, 'healthy', $3::jsonb, '\\x', '\\x')`;
  const store = (id: string) => JSON.stringify({ store_id: id });
  const setStore = "update tenant_integrations set store_metadata = $2::jsonb where organization_id = $1";

  it("a manager cannot set it when creating the row; the server can", async () => {
    expect((await run(manager, insert, [a.id, "nuvemshop", store("1001")])).code).toBe("42501");
    expect(await run("server", insert, [a.id, "nuvemshop", store("1001")])).toEqual(accepted);
    expect(await run("server", insert, [b.id, "nuvemshop", store("2002")])).toEqual(accepted);
  });

  it("a manager cannot change it later; the server can, and the manager can still change the status", async () => {
    await run("server", insert, [a.id, "nuvemshop", store("1001")]);
    await run("server", insert, [b.id, "nuvemshop", store("2002")]);
    expect((await run(manager, setStore, [a.id, store("3003")])).code).toBe("42501");
    expect(await run("server", setStore, [a.id, store("3003")])).toEqual(accepted);
    expect(
      await run(manager, "update tenant_integrations set status = 'disconnected' where organization_id = $1", [a.id]),
    ).toEqual(accepted);
  });

  it("a manager keeps writing other providers, but cannot turn one into a Nuvemshop link", async () => {
    expect(await run(manager, insert, [a.id, "vtex", store("1001")])).toEqual(accepted);
    expect(await run(manager, setStore, [a.id, store("3003")])).toEqual(accepted);
    expect(
      (await run(manager, "update tenant_integrations set provider = 'nuvemshop' where organization_id = $1", [a.id])).code,
    ).toBe("42501");
  });

  it("one store number belongs to a single organization", async () => {
    expect(await run("server", insert, [a.id, "nuvemshop", store("1001")])).toEqual(accepted);
    expect((await run("server", insert, [b.id, "nuvemshop", store("1001")])).code).toBe("23505");
    expect(await run("server", insert, [b.id, "nuvemshop", store("2002")])).toEqual(accepted);
  });
});

describe("a note only holds files of its own organization", () => {
  const insert = `insert into conversation_notes
      (id, organization_id, conversation_id, body, created_by_user_id, media_storage_path, media_mime)
    values ($1, $2, $3, 'n', $4, $5, $6)`;
  const change = "update conversation_notes set media_storage_path = $2, media_mime = 'application/pdf' where id = $1";
  const file = (o: Org) => `${o.id}/${o.conversation}/file.pdf`;

  it.each([["a session"], ["the server"]])("on creation and on change, through %s", async (kind) => {
    const who = kind === "the server" ? "server" : member;
    const note = (path: string | null) => [randomUUID(), a.id, a.conversation, member, path, path && "application/pdf"];

    expect(await run(who, insert, note(null))).toEqual(accepted);
    const own = note(file(a));
    expect(await run(who, insert, own)).toEqual(accepted);
    expect((await run(who, insert, note(file(b)))).code).toBe("23514");
    expect((await run(who, change, [own[0], file(b)])).code).toBe("23514");
    expect(await run(who, change, [own[0], `${a.id}/other-conversation/file.pdf`])).toEqual(accepted);
  });
});

describe("a voice session link is written only by the server", () => {
  const insert = `insert into channel_sessions
      (id, organization_id, waha_session_name, webhook_secret_encrypted, provider, wacalls_session_id, status)
    values ($1, $2, $3, '\\x00', 'wacalls', $4, $5)`;
  const voice = (o: Org, session: string | null, status = "WORKING") => {
    const id = randomUUID();
    return [id, o.id, `voice-${id}`, session, status];
  };

  it("an admin session cannot create a linked voice channel; the server can", async () => {
    expect((await run(admin, insert, voice(a, "voice-a"))).code).toBe("42501");
    expect(await run("server", insert, voice(a, "voice-a"))).toEqual(accepted);
    expect(await run("server", insert, voice(b, "voice-b"))).toEqual(accepted);
  });

  it.each([
    ["wacalls_session_id", "voice-other"],
    ["wacalls_jid", "351900000000@s.whatsapp.net"],
    ["wacalls_paired_at", "2030-01-01T00:00:00Z"],
  ])("an admin session cannot change %s; the server can", async (column, value) => {
    const row = voice(a, "voice-a");
    await run("server", insert, row);
    await run("server", insert, voice(b, "voice-b"));
    const change = `update channel_sessions set ${column} = $2 where id = $1`;
    expect((await run(admin, change, [row[0], value])).code).toBe("42501");
    expect(await run("server", change, [row[0], value])).toEqual(accepted);
    expect(
      await run(admin, "update channel_sessions set status_reason = 'note' where id = $1", [row[0]]),
    ).toEqual(accepted);
  });

  it("one active voice session id belongs to a single channel", async () => {
    const first = voice(a, "voice-a");
    expect(await run("server", insert, first)).toEqual(accepted);
    expect((await run("server", insert, voice(b, "voice-a"))).code).toBe("23505");
    await run("server", "update channel_sessions set archived_at = now() where id = $1", [first[0]]);
    expect(await run("server", insert, voice(b, "voice-a"))).toEqual(accepted);
  });

  it("a stopped channel may have no session id, an active one may not", async () => {
    expect(await run("server", insert, voice(a, null, "STOPPED"))).toEqual(accepted);
    expect((await run("server", insert, voice(b, null, "WORKING"))).code).toBe("23514");
    expect(await run("server", insert, voice(b, "voice-b"))).toEqual(accepted);
  });
});

describe("an agent only publishes a version of its own organization", () => {
  const publish = "update ai_agents set published_version_id = $2 where id = $1";

  it.each([["a session"], ["the server"]])("through %s", async (kind) => {
    const who = kind === "the server" ? "server" : admin;
    expect((await run(who, publish, [a.agent, b.version])).code).toBe("23503");
    expect(await run(who, publish, [a.agent, a.version])).toEqual(accepted);
  });

  it("deleting the published version clears the pointer and keeps the organization", async () => {
    await run("server", publish, [a.agent, a.version]);
    await run("server", publish, [b.agent, b.version]);
    expect(await run("server", "delete from ai_agent_versions where id = $1", [a.version])).toEqual(accepted);
    const { rows } = await db.query(
      "select id, organization_id, published_version_id from ai_agents where id = any($1)",
      [[a.agent, b.agent]],
    );
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: a.agent, organization_id: a.id, published_version_id: null },
        { id: b.agent, organization_id: b.id, published_version_id: b.version },
      ]),
    );
  });
});
