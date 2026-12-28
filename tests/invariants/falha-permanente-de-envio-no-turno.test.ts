import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import type * as ObsLogger from "@/lib/agent-engine/obs/logger";

/**
 * O TURNO COMPLETO quando o canal recusa o envio.
 *
 * Medido ao vivo (15/11/2026): o provedor de uma rede social recusou com 400 a
 * resposta da IA, e a fila re-rodou o turno várias vezes — cada volta deixou
 * mais um balão vermelho na conversa. Aqui, com o handler real, banco real e
 * modelo fake que INSISTE em mandar:
 *
 *   - recusa definitiva (`permanente`): o turno termina SEM erro (a fila não
 *     re-tenta), o canal é chamado UMA vez só (as insistências do modelo nem
 *     chegam a ele), o modelo é avisado para encerrar, e a equipe recebe UM
 *     aviso na Central: o da passagem, com o motivo da recusa. Sem passagem (o
 *     cliente só agradeceu), o aviso é o da recusa;
 *   - falha transitória (5xx/rede): o turno lança "re-tentado pela fila", como
 *     sempre, e não há aviso. On the last attempt nothing runs again: a person gets
 *     the conversation.
 *
 * Harness igual a `limite-de-envios-por-turno.test.ts`.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "eeeeeeee-4700-4000-8000-000000000001";
const CONTACT = "eeeeeeee-4700-4000-8000-000000000002";
const SESSION = "eeeeeeee-4700-4000-8000-000000000003";
const CONV = "eeeeeeee-4700-4000-8000-000000000004";
const MSG = "eeeeeeee-4700-4000-8000-000000000005";

type Modules = {
  createInboundTurnHandler: typeof InboundTurn.createInboundTurnHandler;
  queue: typeof Queue;
  createLogger: typeof ObsLogger.createLogger;
  createFakeRegistry: typeof Providers.createFakeRegistry;
  titulo: string;
};
let m: Modules;

let chamadasAoCanal: Array<{ body: string }> = [];
let resultadosVistos: unknown[] = [];

const CHECKPOINT = JSON.stringify({
  commitments: [],
  objections: [],
  next_action: null,
  rolling_summary: "turno de teste",
});
const USO = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** Modelo que chama `send_message` `n` vezes e só então fecha. `rotulo` único por teste (trava de repetição). */
function modeloQueInsiste(n: number, rotulo: string) {
  let chamadas = 0;
  return async (opts: { prompt?: unknown }) => {
    for (const msg of (opts.prompt ?? []) as Array<{ content?: unknown }>) {
      if (!Array.isArray(msg.content)) continue;
      for (const parte of msg.content as Array<Record<string, unknown>>) {
        if (parte.type === "tool-result") resultadosVistos.push(parte.output ?? parte);
      }
    }
    if (chamadas < n) {
      chamadas += 1;
      return {
        content: [
          {
            type: "tool-call" as const,
            toolCallId: `c${chamadas}`,
            toolName: "send_message",
            input: JSON.stringify({ ainda_falta_responder: "nao", body: `resposta ${chamadas} (${rotulo})` }),
          },
        ],
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage: USO,
        warnings: [],
      };
    }
    return {
      content: [{ type: "text" as const, text: CHECKPOINT }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: USO,
      warnings: [],
    };
  };
}

function montaHandler(doGenerate: unknown, permanente: boolean) {
  return m.createInboundTurnHandler({
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      maxSendsPerTurn: 5,
      queuedRetryDelayMs: 1000,
      breaker: {
        exactFailureWarn: 2,
        exactFailureBlock: 5,
        sameToolFailureWarn: 3,
        sameToolFailureHalt: 8,
        noProgressWarn: 3,
        noProgressBlock: 5,
      },
    },
    log: m.createLogger(),
    registry: m.createFakeRegistry(doGenerate as never),
    channel: () =>
      ({
        channel: "recusa",
        // What the real sender leaves behind: the refused message, with its code, tied to the job.
        send: async (i: { body: string; jobId: string; seq: number }) => {
          chamadasAoCanal.push(i);
          const n = chamadasAoCanal.length;
          const { rows } = await pool.query<{ id: string }>(
            `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, error_code, metadata)
             values ($1,$2,$3,$4,'text','outbound','failed',$5,'ai','131026', jsonb_build_object('falha_de_envio', jsonb_build_object('natureza', $6::text))) returning id`,
            [ORG, CONV, SESSION, CONTACT, i.body, permanente ? "permanente" : "transitoria"],
          );
          await pool.query(
            `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id) values ($1,$2,$3,$4,'h','failed',$5)`,
            [ORG, CONTACT, i.jobId, i.seq, rows[0]!.id],
          );
          return { kind: "failed" as const, idempotencyKey: `k${n}`, messageId: rows[0]!.id, permanente };
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => new Date("2026-07-28T18:00:00Z"),
    sleep: async () => {},
  });
}

async function rodaTurno(handler: ReturnType<typeof montaHandler>, maxAttempts = 1): Promise<Error | null> {
  await pool.query("update job_queue set status = 'done' where status = 'pending'");
  const { job } = await m.queue.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTACT,
    payload: {
      conversation_id: CONV,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      inbound_message_id: MSG,
      crm_event_id: "eeeeeeee-4700-4000-8000-000000000006",
    },
    maxAttempts,
  });
  const [claimed] = await m.queue.claimJobs(pool, { workerId: "falha-permanente", maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  try {
    await handler(claimed!, pool, { workerId: "falha-permanente" });
    await m.queue.completeJob(pool, claimed!.id, "falha-permanente");
    return null;
  } catch (err) {
    await m.queue.failJob(pool, claimed!.id, "falha-permanente", err);
    return err as Error;
  }
}

/** Every notice the team has open about the conversation, whatever its kind. */
async function avisosAbertos(): Promise<Array<{ kind: string; title: string; body: string }>> {
  const { rows } = await pool.query<{ kind: string; title: string; body: string }>(
    `select kind, title, body from agent_inbox_items
      where organization_id = $1 and status = 'open' and ref_kind = 'conversation' and ref_id = $2`,
    [ORG, CONV],
  );
  return rows;
}
async function clienteDisse(body: string): Promise<void> {
  await pool.query("update messages set body = $3 where organization_id = $1 and id = $2", [ORG, MSG, body]);
}
const MOTIVO = "Este número não tem WhatsApp.";

beforeAll(async () => {
  m = {
    createInboundTurnHandler: (await import("@/lib/agent-engine/agent/inbound-turn")).createInboundTurnHandler,
    queue: await import("@/lib/agent-engine/queue/queue"),
    createLogger: (await import("@/lib/agent-engine/obs/logger")).createLogger,
    createFakeRegistry: (await import("@/lib/agent-engine/edge/llm/providers")).createFakeRegistry,
    titulo: (await import("@/lib/agent-engine/agent/falha-permanente-de-envio")).TITULO_DO_AVISO_DE_FALHA_PERMANENTE,
  };

  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1,'falha-permanente-turno','Falha Permanente','Falha Permanente') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1,$2,'Lead Recusado','+5511900004700') on conflict (id) do nothing`,
    [CONTACT, ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'falha-permanente-session','WORKING','\\x00'::bytea) on conflict (id) do nothing`,
    [SESSION, ORG],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false) on conflict (id) do nothing`,
    [CONV, ORG, CONTACT, SESSION],
  );
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered','Oi','external_device', now())
     on conflict (id) do nothing`,
    [MSG, ORG, CONV, SESSION, CONTACT],
  );
  await pool.query(
    `with v as (
       insert into playbook_versions (organization_id, layer, content)
       select null, 'platform', E'## Identidade\nAssistente de teste.'
       where not exists (select 1 from playbook_pointers where organization_id is null and layer = 'platform')
       returning id)
     insert into playbook_pointers (organization_id, layer, version_id)
     select null, 'platform', id from v`,
  );
});

beforeEach(async () => {
  chamadasAoCanal = [];
  resultadosVistos = [];
  await pool.query(`delete from agent_inbox_items where organization_id = $1`, [ORG]);
  // A refused send now hands the conversation to a person (A11): give it back to the AI.
  await pool.query(`delete from passagens_de_atendimento where organization_id = $1`, [ORG]);
  await pool.query(`update contacts set force_human = false where organization_id = $1 and id = $2`, [ORG, CONTACT]);
  await pool.query(
    `update conversations set status = 'ai_handling', bot_silenced_until = null, assigned_to_user_id = null
      where organization_id = $1 and id = $2`,
    [ORG, CONV],
  );
  await pool.query(`delete from send_ledger where organization_id = $1`, [ORG]);
  await pool.query(`delete from messages where organization_id = $1 and direction = 'outbound'`, [ORG]);
  await clienteDisse("Oi");
});

/** Handovers recorded for the conversation, and whether the AI is now silent on it. */
async function passagem(): Promise<{ n: number; silenciada: boolean }> {
  const { rows } = await pool.query<{ n: string; silenciada: boolean }>(
    `select (select count(*) from passagens_de_atendimento p
              where p.organization_id = c.organization_id and p.conversation_id = c.id) as n,
            coalesce(c.bot_silenced_until > now(), false) as silenciada
       from conversations c where c.organization_id = $1 and c.id = $2`,
    [ORG, CONV],
  );
  return { n: Number(rows[0]!.n), silenciada: rows[0]!.silenciada };
}

describe("turno completo — o canal recusa o envio", () => {
  it("⭐ recusa definitiva: sem retry, uma chamada ao canal, modelo avisado, um aviso na Central", async () => {
    const erro = await rodaTurno(montaHandler(modeloQueInsiste(3, "permanente-a"), true));

    expect(erro, "o turno lançou — a fila vai re-rodá-lo e mandar de novo").toBeNull();
    expect(chamadasAoCanal, "as insistências do modelo chegaram ao canal que já recusou").toHaveLength(1);
    expect(JSON.stringify(resultadosVistos)).toMatch(/envio_recusado_pelo_canal/);
    const avisos = await avisosAbertos();
    expect(avisos.map((a) => a.kind), "dois avisos pela mesma recusa").toEqual(["handoff"]);
    expect(avisos[0]!.body).toContain(MOTIVO);
    expect(await passagem()).toEqual({ n: 1, silenciada: true });
    // Two notices would ring the phone twice, even with one of them closed a moment later.
    const { rows } = await pool.query("select 1 from agent_inbox_items where organization_id = $1", [ORG]);
    expect(rows).toHaveLength(1);
  });

  it("the customer only said thanks: nobody is called, and the refusal is still told", async () => {
    await clienteDisse("Obrigado!");
    expect(await rodaTurno(montaHandler(modeloQueInsiste(1, "permanente-d"), true))).toBeNull();
    const avisos = await avisosAbertos();
    expect(avisos.map((a) => a.title)).toEqual([m.titulo]);
    expect(avisos[0]!.body).toContain(MOTIVO);
    expect(await passagem()).toEqual({ n: 0, silenciada: false });
  });

  it("a segunda recusa na mesma conversa cai no MESMO aviso aberto", async () => {
    expect(await rodaTurno(montaHandler(modeloQueInsiste(1, "permanente-b"), true))).toBeNull();
    expect(await rodaTurno(montaHandler(modeloQueInsiste(1, "permanente-c"), true))).toBeNull();
    expect(await avisosAbertos()).toHaveLength(1);
  });

  it("the channel is refusing everybody: the outage has one notice, and this conversation none of its own", async () => {
    await pool.query(
      `insert into job_queue (organization_id, contact_id, kind, status, payload)
       select $1, $2, 'inbound_turn', 'done', jsonb_build_object('causa_da_falha', 'envio_recusado',
              'conversa_passada', gen_random_uuid(), 'handoff_por_falha', now()) from generate_series(1, 10)`,
      [ORG, CONTACT],
    );
    expect(await rodaTurno(montaHandler(modeloQueInsiste(1, "permanente-e"), true))).toBeNull();
    expect(await avisosAbertos()).toEqual([]);
    expect(await passagem()).toEqual({ n: 1, silenciada: true });
    const { rows } = await pool.query("select title from agent_inbox_items where organization_id = $1", [ORG]);
    expect(rows).toHaveLength(1);
    await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  });

  it("falha transitória (5xx/rede): o turno lança e a fila re-tenta, como sempre — sem aviso", async () => {
    // The job has attempts left. With a single one, as this case had until bec2abdc3c, nothing runs again.
    const erro = await rodaTurno(montaHandler(modeloQueInsiste(1, "transitoria-a"), false), 3);

    expect(erro?.message).toMatch(/re-tentado pela fila/);
    expect(chamadasAoCanal).toHaveLength(1);
    expect(await avisosAbertos()).toEqual([]);
    expect(await passagem()).toEqual({ n: 0, silenciada: false });
  });

  it("the same failure on the last attempt: nothing runs again, so a person gets the conversation, with one notice", async () => {
    const erro = await rodaTurno(montaHandler(modeloQueInsiste(1, "transitoria-b"), false));

    expect(erro?.message).toMatch(/re-tentado pela fila/);
    expect((await avisosAbertos()).map((a) => a.kind)).toEqual(["handoff"]);
    expect(await passagem()).toEqual({ n: 1, silenciada: true });
  });
});
