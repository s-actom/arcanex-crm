import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { redriveQueued } from "@/lib/agent-engine/edge/crm/session-reconciler";
import { createLogger } from "@/lib/agent-engine/obs/logger";

/** A queued automated message is not resent while a possible opt-out waits for a person. */
if (!process.env.TEST_DB_CONTAINER) throw new Error("rode via pnpm test:db");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 2,
});
const org = randomUUID();
const session = randomUUID();
const contact = randomUUID();
const conversation = randomUUID();
const message = randomUUID();

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Doubt','Doubt')`,
    [org],
  );
  await pool.query(
    `insert into channel_sessions(id,organization_id,provider,waha_session_name,status,webhook_secret_encrypted)
     values($1,$2,'waha','doubt-test','WORKING','\\x00'::bytea)`,
    [session, org],
  );
  await pool.query(`insert into contacts(id,organization_id,name,phone_number) values($1,$2,'Ana','+5531999998888')`, [contact, org]);
  await pool.query(
    `insert into conversations(id,organization_id,contact_id,channel_session_id) values($1,$2,$3,$4)`,
    [conversation, org, contact, session],
  );
  await pool.query(
    `insert into messages(id,organization_id,conversation_id,channel_session_id,contact_id,type,direction,status,sent_via,body,metadata,created_at)
     values($1,$2,$3,$4,$5,'text','outbound','queued','automation','promo','{"queued_reason":"channel_session_not_working"}', now() - interval '1 hour')`,
    [message, org, conversation, session, contact],
  );
  await pool.query(
    `insert into agent_inbox_items(organization_id,kind,severity,title,ref_kind,ref_id)
     values($1,'other','warn','doubt','opt_out_review',$2)`,
    [org, conversation],
  );
});
afterAll(() => pool.end());

const redrive = () =>
  redriveQueued(
    pool,
    { wahaBaseUrl: "http://127.0.0.1:9", wahaApiKey: "k", intervalMs: 1, redriveMinAgeMs: 0, redriveBatchSize: 10, redriveSpacingMs: 0 },
    createLogger(),
  );

describe("redriveQueued with an open opt-out doubt", () => {
  it("holds the message until a person resolves the doubt", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify({ id: { id: "3EB0DOUBT" } }), { status: 200 }));
    expect(await redrive()).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    await pool.query(`update agent_inbox_items set status = 'resolved' where organization_id = $1`, [org]);
    expect(await redrive()).toBe(1);
    fetchSpy.mockRestore();
  });
});
