import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as Passagem from "@/lib/agent-engine/agent/passagem-por-falha";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";
import { countAs } from "./gov-helpers";

// The customer notice of a dead job goes through the CRM sender, which talks to Supabase.
const avisarLead = vi.hoisted(() => vi.fn(async () => ({ avisado: true as const })));
vi.mock("@/lib/ai/handoff/aviso-ao-lead", async (original) => ({
  ...(await original<object>()), avisarLeadDoCrm: avisarLead,
}));

// Watched, not replaced: who owns the conversation is decided there.
const entrega = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escalacao/destino-do-handoff", async (original) => {
  const real = await original<typeof import("@/lib/escalacao/destino-do-handoff")>();
  return {
    ...real,
    entregarAoDonoDoHandoff: (...args: Parameters<typeof real.entregarAoDonoDoHandoff>) => {
      entrega(args[1].conversationId);
      return real.entregarAoDonoDoHandoff(...args);
    },
  };
});

/** A11 on a real database: whatever way the AI gives up, a person gets the conversation. */

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — run through scripts/test-db.sh");
}
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 4,
});

const ORG = "eeeeeeee-9822-4000-8000-000000000001";
const SESSION = "eeeeeeee-9822-4000-8000-000000000002";
const id = (grupo: string, n: number) => `eeeeeeee-9822-4000-${grupo}-${String(n).padStart(12, "0")}`;
const contato = (n: number) => id("8001", n);
const conversa = (n: number) => id("8002", n);

let m: {
  passagem: typeof Passagem;
  queue: typeof Queue;
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  createLogger: typeof ObsLogger.createLogger;
  createFakeRegistry: typeof Providers.createFakeRegistry;
};
const log = { info: () => undefined, warn: () => undefined, error: (msg: string, campos?: unknown) => console.log("LOG", msg, JSON.stringify(campos)), debug: () => undefined } as never;

async function cliente(n: number): Promise<void> {
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Marta Albuquerque',$3)
     on conflict (id) do nothing`,
    [contato(n), ORG, `+55119000${String(98220 + n)}`],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group, last_inbound_at)
     values ($1,$2,$3,$4,'ai_handling',false, now()) on conflict (id) do nothing`,
    [conversa(n), ORG, contato(n), SESSION],
  );
  await mensagem(n, "inbound", "delivered");
}

/** What the send path leaves behind: the message row and, sent or not, `last_outbound_at`. */
async function mensagem(
  n: number,
  direction: "inbound" | "outbound",
  status: string,
  via = direction === "inbound" ? "external_device" : "ai",
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via)
     values ($1,$2,$3,$4,'text',$5,$6,'oi', $7) returning id`,
    [ORG, conversa(n), SESSION, contato(n), direction, status, via],
  );
  const coluna = direction === "inbound" ? "last_inbound_at" : "last_outbound_at";
  await pool.query(`update conversations set ${coluna} = now() where organization_id = $1 and id = $2`, [ORG, conversa(n)]);
  return rows[0]!.id;
}

/** An AI reply as the send path records it: the message and the job that sent it. */
async function envioDoTurno(n: number, jobId: string): Promise<void> {
  const msg = await mensagem(n, "outbound", "sent");
  await pool.query(
    `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
     values ($1,$2,$3,1,'h','accepted',$4)`,
    [ORG, contato(n), jobId, msg],
  );
}

async function turno(n: number, kind = "inbound_turn", payload: Record<string, unknown> = {}, maxAttempts = 1) {
  const { job } = await m.queue.enqueueJob(pool, ORG, {
    kind: kind as "inbound_turn",
    leadId: contato(n),
    payload: { conversation_id: conversa(n), contact_id: contato(n), channel_session_id: SESSION, ...payload },
    maxAttempts,
  });
  return job.id;
}

async function mata(jobId: string, erro = "provider timeout"): Promise<void> {
  await pool.query(
    `update job_queue set status = 'running', locked_by = 'w', locked_at = now(), attempts = max_attempts where id = $1`,
    [jobId],
  );
  await m.queue.failJob(pool, jobId, "w", new Error(erro));
}

const pausas: number[] = [];
const varre = () => m.passagem.passarFalhasDaIaParaPessoa(pool, log, async (ms) => void pausas.push(ms));

async function estado(n: number) {
  const { rows } = await pool.query<{ silenciada: boolean; avisos: number; passagens: number }>(
    `select coalesce(c.bot_silenced_until > now(), false) as silenciada,
            (select count(*)::int from agent_inbox_items i where i.organization_id = c.organization_id
              and i.kind = 'handoff' and i.ref_id = c.id and i.status = 'open') as avisos,
            (select count(*)::int from passagens_de_atendimento p where p.organization_id = c.organization_id
              and p.conversation_id = c.id) as passagens
       from conversations c where c.organization_id = $1 and c.id = $2`,
    [ORG, conversa(n)],
  );
  return rows[0]!;
}

beforeAll(async () => {
  m = {
    passagem: await import("@/lib/agent-engine/agent/passagem-por-falha"),
    queue: await import("@/lib/agent-engine/queue/queue"),
    createInboundTurnHandler: (await import("@/lib/agent-engine/agent/inbound-turn")).createInboundTurnHandler,
    createLogger: (await import("@/lib/agent-engine/obs/logger")).createLogger,
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
  };
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'falha-da-ia','Falha','Falha') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'falha-da-ia','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `with v as (
       insert into playbook_versions (organization_id, layer, content)
       select null, 'platform', E'## Identidade\nAssistente de teste.'
       where not exists (select 1 from playbook_pointers where organization_id is null and layer = 'platform')
       returning id)
     insert into playbook_pointers (organization_id, layer, version_id) select null, 'platform', id from v`,
  );
});

beforeEach(async () => {
  for (const tabela of ["cron_jobs", "agent_inbox_items", "passagens_de_atendimento", "job_queue", "agent_cases", "messages", "conversations", "contacts"]) {
    await pool.query(`delete from ${tabela} where organization_id = $1`, [ORG]);
  }
});

describe("dead turn on a real database", () => {
  const diz = async (n: number, body: string, type = "text") => {
    const msg = await mensagem(n, "inbound", "delivered");
    await pool.query("update messages set body = $2, type = $3 where id = $1", [msg, body, type]);
  };
  const casoAberto = (n: number) =>
    pool.query(
      `insert into agent_cases (organization_id, conversation_id, title, summary, blocker) values ($1,$2,'t','s','b')`,
      [ORG, conversa(n)],
    );

  it("a thank-you after a question whose only answer came from the turn that died calls a person", async () => {
    await cliente(1);
    const job = await turno(1);
    await envioDoTurno(1, job);
    await diz(1, "Obrigado!");
    await mata(job);
    await varre();
    expect((await estado(1)).silenciada).toBe(true);
  });

  it("a photo captioned thank you is not a thank-you", async () => {
    await cliente(1);
    await mensagem(1, "outbound", "sent", "crm");
    await diz(1, "obrigado", "image");
    await mata(await turno(1));
    await varre();
    expect((await estado(1)).silenciada).toBe(true);
  });

  it("an open case older than the message does not cover it; one opened after does", async () => {
    await cliente(1);
    await casoAberto(1);
    await diz(1, "E o preço?");
    await mata(await turno(1));
    await varre();
    expect((await estado(1)).silenciada).toBe(true);

    await cliente(2);
    await casoAberto(2);
    await mata(await turno(2));
    await varre();
    expect((await estado(2)).silenciada).toBe(false);
  });

  it("an outage absorbs the loose critical notices of the mute turns too", async () => {
    for (let n = 1; n <= 12; n += 1) {
      await cliente(n);
      await pool.query(
        `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
         values ($1,'other','critical','A correção automática da IA também falhou — nenhuma mensagem saiu','x','conversation',$2)`,
        [ORG, conversa(n)],
      );
      await mata(await turno(n));
    }
    await varre();
    const { rows } = await pool.query<{ n: number }>(
      "select count(*)::int as n from agent_inbox_items where organization_id = $1 and kind = 'other' and status = 'open'",
      [ORG],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("a handover and a sweep at the same time tell the customer once", async () => {
    await cliente(1);
    await mata(await turno(1));
    // Another job of the same conversation, still running its own handover.
    const outro = await turno(1);
    await pool.query("update job_queue set status = 'done' where id = $1", [outro]);
    avisarLead.mockClear();
    // A real send takes a while: that is the window in which both would tell the customer.
    avisarLead.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 200));
      return { avisado: true as const };
    });
    const alvo = { organizationId: ORG, contactId: contato(1), conversationId: conversa(1), jobId: outro };
    const direto = () => m.passagem.passarConversaPorFalha(pool, alvo, log, { causa: "sem_resposta" });
    await Promise.all([varre(), direto()]);
    expect(avisarLead).toHaveBeenCalledTimes(1);
    expect((await estado(1)).passagens).toBe(1);
    avisarLead.mockImplementation(async () => ({ avisado: true as const }));
  });

  it("the team is told which follow-up was switched off, and the sweep pauses between customers", async () => {
    await cliente(1);
    await pool.query(
      `insert into cron_jobs (organization_id, contact_id, kind, job_kind, payload, next_run_at, tz)
       values ($1,$2,'at','followup_turn','{}','2030-03-05T10:00:00Z','UTC')`,
      [ORG, contato(1)],
    );
    await mata(await turno(1));
    pausas.length = 0;
    await varre();
    const { rows } = await pool.query<{ body: string }>(
      "select body from agent_inbox_items where organization_id = $1 and kind = 'handoff'",
      [ORG],
    );
    expect(rows[0]!.body).toContain("05/03/2030");
    expect(pausas).toEqual([1000]);
  });

  it.each(["failed", "queued"])("a %s message is not an answer: the conversation is handed over once", async (status) => {
    await cliente(1);
    await mensagem(1, "outbound", status);
    await mata(await turno(1), "channel 500");
    await varre();
    await varre();
    expect(await estado(1)).toEqual({ silenciada: true, avisos: 1, passagens: 1 });
  });

  // Only what another turn or a person sent is an answer: an AI row with no job behind it says nothing.
  it("a person's message after the customer's is an answer", async () => {
    await cliente(1);
    await mensagem(1, "outbound", "sent", "crm");
    await mata(await turno(1));
    await varre();
    expect(await estado(1)).toEqual({ silenciada: false, avisos: 0, passagens: 0 });
  });

  it("the window counts from the death of the job, not from its creation", async () => {
    await cliente(1);
    const job = await turno(1);
    await pool.query(`update job_queue set created_at = now() - interval '30 hours' where id = $1`, [job]);
    await mata(job);
    await varre();
    expect((await estado(1)).avisos).toBe(1);
  });

  it("a restart between the two steps loses nothing", async () => {
    await cliente(1);
    await mata(await turno(1));
    // The process dies after the first write of the handover, before the notice.
    const cai = {
      connect: () => pool.connect(),
      query: (sql: string, v?: unknown[]) =>
        sql.includes("insert into agent_inbox_items") ? Promise.reject(new Error("restart")) : pool.query(sql, v),
    } as unknown as pg.Pool;
    await m.passagem.passarFalhasDaIaParaPessoa(cai, log);
    expect((await estado(1)).avisos).toBe(0);
    await varre();
    expect((await estado(1)).avisos).toBe(1);
  });

  it("a team answer to a case that dies gets its own notice, despite earlier AI messages", async () => {
    await cliente(1);
    await mensagem(1, "outbound", "sent");
    const { rows } = await pool.query<{ id: string }>(
      `insert into agent_cases (organization_id, conversation_id, title, summary, blocker)
       values ($1,$2,'t','s','b') returning id`,
      [ORG, conversa(1)],
    );
    await mata(await turno(1, "case_reply_turn", { case_id: rows[0]!.id }));
    await varre();
    await varre();
    const avisos = await pool.query(
      `select title from agent_inbox_items where organization_id = $1 and kind = 'handoff'
        and ref_kind = 'conversation' and ref_id = $2 and status = 'open'`,
      [ORG, conversa(1)],
    );
    expect(avisos.rows).toEqual([{ title: expect.stringContaining("caso") }]);
    expect(avisarLead).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ clienteSemResposta: true }));
  });

  it("the notice carries no customer name: members who cannot see the conversation read it", async () => {
    await cliente(1);
    await mata(await turno(1));
    await varre();
    const { rows } = await pool.query<{ texto: string }>(
      `select title || ' ' || coalesce(body, '') as texto from agent_inbox_items
        where organization_id = $1 and kind = 'handoff'`,
      [ORG],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.texto).not.toContain("Marta");
  });

  it("the notice carries no name, and follows the conversation: a manager reads both, an agent who cannot read it reads neither", async () => {
    const gerente = id("8004", 1);
    const agente = id("8004", 2);
    await pool.query(`update organizations set settings = coalesce(settings, '{}'::jsonb) || '{"visibility_mode":"own"}' where id = $1`, [ORG]);
    for (const [uid, papel] of [[gerente, "manager"], [agente, "agent"]] as const) {
      await pool.query(`insert into auth.users (id, email) values ($1,$2) on conflict (id) do nothing`, [
        uid,
        `${papel}@9822.invariant.test`,
      ]);
      await pool.query(
        `insert into user_organizations (user_id, organization_id, role) values ($1,$2,$3) on conflict do nothing`,
        [uid, ORG, papel],
      );
    }
    await cliente(1);
    await mata(await turno(1));
    await varre();
    const avisos = `select count(*) from agent_inbox_items where organization_id = '${ORG}' and kind = 'handoff'`;
    const comNome = `${avisos} and title || ' ' || coalesce(body, '') like '%Marta%'`;
    const conversas = `select count(*) from conversations where id = '${conversa(1)}'`;
    expect(countAs(gerente, avisos)).toBe(1);
    expect(countAs(gerente, comNome)).toBe(0);
    expect(countAs(agente, avisos)).toBe(0);
    expect(countAs(gerente, conversas)).toBe(1);
    expect(countAs(agente, conversas)).toBe(0);
    // CONTROL: the same agent, once the conversation is theirs, reads the same notice.
    await pool.query(`update conversations set assigned_to_user_id = $2, assignee_kind = 'user' where id = $1`, [conversa(1), agente]);
    expect(countAs(agente, conversas)).toBe(1);
    expect(countAs(agente, avisos)).toBe(1);
  });

  it("an outage gives one critical notice with the count; every conversation is queued", async () => {
    for (let n = 1; n <= 11; n++) {
      await cliente(n);
      await mata(await turno(n), `provider 503 request ${n}`);
    }
    await varre();
    await varre();
    const { rows } = await pool.query<{ kind: string; title: string; ref_id: string | null }>(
      `select kind, title, ref_id from agent_inbox_items where organization_id = $1 and status = 'open'`,
      [ORG],
    );
    expect(rows).toEqual([{ kind: "handoff", title: expect.stringContaining("11"), ref_id: null }]);
    for (let n = 1; n <= 11; n++) expect(await estado(n)).toMatchObject({ silenciada: true, passagens: 1 });
  });
});

describe("answered means answered by another turn or a person", () => {
  const passaram = async () => (await estado(1)).passagens;

  it("the reply to the first message, sent after the second arrived, does not answer the second", async () => {
    await cliente(1);
    const primeiro = await turno(1);
    await pool.query("update job_queue set status = 'done', created_at = now() - interval '1 minute' where id = $1", [primeiro]);
    await mensagem(1, "inbound", "delivered");
    await envioDoTurno(1, primeiro);
    await mata(await turno(1));
    await varre();
    expect(await passaram()).toBe(1);
  });

  it("the dead turn's own \"one moment, let me check\" is not an answer", async () => {
    await cliente(1);
    const job = await turno(1);
    await envioDoTurno(1, job);
    await mata(job);
    await varre();
    expect(await passaram()).toBe(1);
  });

  it("a later turn's reply is an answer", async () => {
    await cliente(1);
    const morto = await turno(1);
    await mata(morto);
    await envioDoTurno(1, await turno(1));
    await varre();
    expect(await passaram()).toBe(0);
  });

  it("a thank-you does not call anyone", async () => {
    await cliente(1);
    await pool.query("update messages set body = 'Muito obrigada!' where organization_id = $1", [ORG]);
    await mata(await turno(1));
    await varre();
    expect(await estado(1)).toEqual({ silenciada: false, avisos: 0, passagens: 0 });
  });
});

describe("an outage", () => {
  const abertos = async () =>
    (
      await pool.query<{ kind: string; title: string; ref_id: string | null }>(
        "select kind, title, ref_id from agent_inbox_items where organization_id = $1 and status = 'open' order by ref_id nulls first",
        [ORG],
      )
    ).rows;

  async function recusas(total: number) {
    for (let n = 1; n <= total; n++) {
      await cliente(n);
      const job = await turno(n);
      await m.passagem.passarConversaPorFalha(
        pool,
        { organizationId: ORG, contactId: contato(n), conversationId: conversa(n), jobId: job },
        log,
        { causa: "envio_recusado" },
      );
    }
  }

  it("refused sends in live turns give one notice, not one each", async () => {
    await recusas(14);
    const avisos = await abertos();
    // The ten that came before it was known to be an outage were absorbed by the one notice.
    expect(avisos).toEqual([{ kind: "handoff", title: expect.stringContaining("14"), ref_id: null }]);
  });

  it("every conversation still reaches the owner or the rotation", async () => {
    await pool.query(
      `update organizations set settings = coalesce(settings, '{}'::jsonb) || '{"routing":{"mode":"round_robin"}}' where id = $1`,
      [ORG],
    );
    // A new conversation asks for routing by itself: create them first, so only the handover counts.
    for (let n = 1; n <= 12; n++) await cliente(n);
    await pool.query("delete from event_log where organization_id = $1", [ORG]);
    entrega.mockClear();
    await recusas(12);
    // Also the two past the outage threshold, which get no notice of their own.
    expect(new Set(entrega.mock.calls.map(([c]) => c)).size).toBe(12);
    const { rows } = await pool.query(
      "select distinct entity_id from event_log where organization_id = $1 and event_type = 'conversation.routing_requested'",
      [ORG],
    );
    expect(rows).toHaveLength(12);
    await pool.query("update organizations set settings = settings - 'routing' where id = $1", [ORG]);
  });

  it("a notice that could not be written is written on the next sweep, and closes nothing else", async () => {
    // The twelfth is already with a person: its open notice is not this outage's to close.
    for (let n = 1; n <= 12; n++) {
      await cliente(n);
      await mata(await turno(n), `provider 503 request ${n}`);
    }
    await pool.query(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
       values ($1,'handoff','warn','Outro aviso','x','conversation',$2)`,
      [ORG, conversa(12)],
    );
    const semAviso = {
      connect: () => pool.connect(),
      query: (sql: string, v?: unknown[]) =>
        sql.includes("values ($1, 'handoff', 'critical'")
          ? Promise.reject(new Error("disk full"))
          : pool.query(sql, v),
    } as unknown as pg.Pool;
    await m.passagem.passarFalhasDaIaParaPessoa(semAviso, log);
    await varre();
    const avisos = await abertos();
    expect(avisos.filter((a) => a.ref_id === null)).toHaveLength(1);
    expect(avisos.map((a) => a.title)).toContain("Outro aviso");
    expect(avisos).toHaveLength(2);
  });
});

describe("a reply turn that ends with no message", () => {
  const USO = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const mudo = async () => ({
    // A well-formed closing and no send_message: the customer gets nothing.
    content: [{ type: "text" as const, text: JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "mudo" }) }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: USO,
    warnings: [],
  });

  function handler() {
    return m.createInboundTurnHandler({
      crmCfg: { supabase: {} as never },
      llmCfg: { anthropicApiKey: "fake" } as never,
      knobs: {
        historyLimit: 10, maxContextTokens: 1000, notesIndexMaxTokens: 500, maxSteps: 4, maxSendsPerTurn: 5,
        queuedRetryDelayMs: 1000,
        breaker: {
          exactFailureWarn: 2, exactFailureBlock: 5, sameToolFailureWarn: 3, sameToolFailureHalt: 8,
          noProgressWarn: 3, noProgressBlock: 5,
        },
      },
      log: m.createLogger(),
      registry: m.createFakeRegistry(mudo as never),
      channel: () =>
        ({
          channel: "mudo",
          send: async () => ({ kind: "sent" as const, idempotencyKey: "k", messageId: "m" }),
          sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
          capabilities: () => ({ freeform: true, media: true, audio: true }),
          costPerMessage: () => ({ currency: "BRL", cents: 0 }),
        }) as never,
      clock: () => new Date("2026-07-28T18:00:00Z"),
      sleep: async () => {},
    });
  }

  async function corre(): Promise<Error | null> {
    const [job] = await m.queue.claimJobs(pool, { workerId: "mudo", maxConcurrency: 1 });
    expect(job).toBeDefined();
    try {
      await handler()(job!, pool, { workerId: "mudo" });
      await m.queue.completeJob(pool, job!.id, "mudo");
      return null;
    } catch (err) {
      await m.queue.failJob(pool, job!.id, "mudo", err);
      await pool.query(`update job_queue set run_after = now() where id = $1`, [job!.id]);
      return err as Error;
    }
  }

  it("is handed over once, after the one correction, and the job does not run again", async () => {
    await cliente(1);
    await pool.query("update job_queue set status = 'done' where status = 'pending'");
    const { rows } = await pool.query<{ id: string }>(
      `select id from messages where organization_id = $1 and conversation_id = $2`,
      [ORG, conversa(1)],
    );
    await turno(1, "inbound_turn", { inbound_message_id: rows[0]!.id, crm_event_id: id("8003", 1) }, 2);
    expect(await corre()).toBeNull();
    expect(await estado(1)).toEqual({ silenciada: true, avisos: 1, passagens: 1 });
  });
});
