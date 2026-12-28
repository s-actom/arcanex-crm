import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";

import type * as Passagem from "@/lib/agent-engine/agent/passagem-por-falha";
import type * as Queue from "@/lib/agent-engine/queue/queue";

/**
 * No customer is left with an unanswered message without a person knowing. How a job that ended is
 * closed, on a real database: from what is stored, whatever the turn believed.
 */

const avisarLead = vi.hoisted(() => vi.fn(async () => ({ avisado: true as const })));
vi.mock("@/lib/ai/handoff/aviso-ao-lead", async (original) => ({
  ...(await original<object>()), avisarLeadDoCrm: avisarLead,
}));

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — run through scripts/test-db.sh");
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 6,
});
const ORG = "eeeeeeee-9823-4000-8000-000000000001";
const SESSION = "eeeeeeee-9823-4000-8000-000000000002";
const PESSOA = "eeeeeeee-9823-4000-8000-000000000003";
const id = (grupo: string, n: number) => `eeeeeeee-9823-4000-${grupo}-${String(n).padStart(12, "0")}`;
const contato = (n: number) => id("8001", n);
const conversa = (n: number) => id("8002", n);
const erros: unknown[] = [];
const log = { info: () => undefined, warn: () => undefined, error: (msg: string, c?: unknown) => void erros.push([msg, c]), debug: () => undefined } as never;
let passagem: typeof Passagem;
let queue: typeof Queue;

const q = <T extends pg.QueryResultRow>(sql: string, v: unknown[] = []) => pool.query<T>(sql, v).then((r) => r.rows);

/** A customer with a conversation and, unless told otherwise, one question. Times are minutes ago. */
async function cliente(n: number, body: string | null = "Quero saber do plano anual", ha = 10): Promise<void> {
  await q(`insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Marta',$3)`, [contato(n), ORG, `+5511900${98220 + n}`]);
  await q(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
     values ($1,$2,$3,$4,'ai_handling',false)`,
    [conversa(n), ORG, contato(n), SESSION],
  );
  if (body !== null) await diz(n, body, ha);
}
async function mensagem(n: number, dir: "inbound" | "outbound", body: string, ha: number, via: string, metadata: object = {}, type = "text") {
  const [m] = await q<{ id: string }>(
    `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, metadata, created_at)
     values ($1,$2,$3,$4,$5,$6,'delivered',$7,$8,$9, now() - $10 * interval '1 minute') returning id`,
    [ORG, conversa(n), SESSION, contato(n), type, dir, body, via, JSON.stringify(metadata), ha],
  );
  await q(`update conversations set last_${dir}_at = now() - $2 * interval '1 minute' where id = $1`, [conversa(n), ha]);
  return m!.id;
}
const diz = (n: number, body: string, ha = 0, type = "text") => mensagem(n, "inbound", body, ha, "external_device", {}, type);

async function trabalho(n: number, opts: { kind?: string; status?: string; payload?: object; ha?: number; marcado?: boolean } = {}): Promise<string> {
  const { job } = await queue.enqueueJob(pool, ORG, {
    kind: (opts.kind ?? "inbound_turn") as "inbound_turn",
    leadId: contato(n),
    payload: { conversation_id: conversa(n), contact_id: contato(n), channel_session_id: SESSION, ...opts.payload },
  });
  await q(
    `update job_queue set status = $2, created_at = now() - $3 * interval '1 minute',
            payload = payload || case when $4 then '{"fecho_pendente":"-infinity"}'::jsonb else '{}'::jsonb end where id = $1`,
    [job.id, opts.status ?? "done", opts.ha ?? 9, opts.marcado ?? true],
  );
  return job.id;
}
/** What the engine leaves when it sends: the message, tied to its job. */
async function envia(n: number, job: string, body: string, ha = 5, metadata: object = {}, seq = 1): Promise<void> {
  const msg = await mensagem(n, "outbound", body, ha, "ai", metadata);
  await q(
    `insert into send_ledger (organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
     values ($1,$2,$3,$4,'h','accepted',$5)`,
    [ORG, contato(n), job, seq, msg],
  );
}
const fecha = (job: string, base: pg.Pool = pool) => passagem.fecharTurno(base, job, log);
const varre = (base: pg.Pool = pool) => passagem.passarFalhasDaIaParaPessoa(base, log, async () => undefined);

async function estado(n: number) {
  const [e] = await q<{ silenciada: boolean; avisos: number; passagens: number; atividades: number }>(
    `select coalesce(c.bot_silenced_until > now(), false) as silenciada,
            (select count(*)::int from agent_inbox_items i where i.organization_id = c.organization_id
              and i.ref_id = c.id and i.status = 'open') as avisos,
            (select count(*)::int from passagens_de_atendimento p where p.conversation_id = c.id) as passagens,
            (select count(*)::int from crm_lead_activities a where a.contact_id = c.contact_id and a.type = 'handoff_triggered') as atividades
       from conversations c where c.id = $1`,
    [conversa(n)],
  );
  return { ...e!, aoCliente: avisarLead.mock.calls.filter((c) => (c as unknown[] as [unknown, { conversationId: string }])[1].conversationId === conversa(n)).length };
}
const NADA = { silenciada: false, avisos: 0, passagens: 0, atividades: 0, aoCliente: 0 };
const PASSADA = { silenciada: true, avisos: 1, passagens: 1, atividades: 0, aoCliente: 1 };
/** A published agent on the channel. */
async function publicado(modo: "automatic" | "assisted"): Promise<{ agente: string; versao: string }> {
  const [a] = await q<{ id: string }>(
    `insert into ai_agents (organization_id, name, system_prompt, operation_mode) values ($1,'A','s',$2) returning id`, [ORG, modo]);
  const [v] = await q<{ id: string }>(
    `insert into ai_agent_versions (organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status)
     values ($1,$2,1,'s','anthropic','claude-sonnet-4-6',$3,'published') returning id`, [ORG, a!.id, SESSION]);
  await q(`update ai_agents set published_version_id = $2 where id = $1`, [a!.id, v!.id]);
  return { agente: a!.id, versao: v!.id };
}
const marcado = async (job: string) => (await q<{ m: boolean }>("select payload ? 'fecho_pendente' as m from job_queue where id = $1", [job]))[0]!.m;

beforeAll(async () => {
  passagem = await import("@/lib/agent-engine/agent/passagem-por-falha");
  queue = await import("@/lib/agent-engine/queue/queue");
  await q(`insert into organizations (id, slug, legal_name, display_name) values ($1,'fecho','Fecho','Fecho') on conflict do nothing`, [ORG]);
  await q(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1,$2,'fecho','WORKING','\\x00'::bytea) on conflict do nothing`,
    [SESSION, ORG],
  );
  await q(`insert into auth.users (id, email) values ($1,'fecho@invariant.test') on conflict do nothing`, [PESSOA]);
  await q(`insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1,$2,'agent',now()) on conflict do nothing`, [PESSOA, ORG]);
});
beforeEach(async () => {
  erros.length = 0;
  avisarLead.mockClear();
  for (const t of ["ai_reply_drafts", "before_send_traces", "event_log", "cron_jobs", "agent_inbox_items", "passagens_de_atendimento", "send_ledger", "job_queue", "agent_cases", "messages", "conversations", "contacts", "ai_agent_versions", "ai_agents"]) {
    await q(`update ai_agents set published_version_id = null where organization_id = $1`, [ORG]);
    await q(`delete from ${t} where organization_id = $1`, [ORG]);
  }
});
afterAll(() => pool.end());

describe("a person is owed, whatever else was answered", () => {
  const RETIDA = "now() - interval '7 minutes'";
  const outroTurno = async (body: string, metadata: object = {}) => {
    await diz(1, "E o prazo?", 6);
    await envia(1, await trabalho(1, { marcado: false, ha: 6 }), body, 5, metadata);
  };
  it.each([
    ["nothing more was said", RETIDA, async () => undefined, PASSADA],
    ["another turn only asked to wait", RETIDA, () => outroTurno("Vou verificar.", { so_espera: true }), PASSADA],
    ["another turn only gave notice", RETIDA, () => outroTurno("Alguém da equipe vai continuar.", { aviso_de_escalacao: true }), PASSADA],
    // It read the customer's message again, and the customer never read the promise.
    ["another turn answered", RETIDA, () => outroTurno("São 3 dias úteis."), NADA],
    ["a person answered", RETIDA, () => mensagem(1, "outbound", "Já vi, está tratado.", 5, "user"), NADA],
    // The customer was told: no answer settles that.
    ["the goodbye had started, and another turn answered", "'infinity'::timestamptz", () => outroTurno("São 3 dias úteis."), PASSADA],
  ])("%s", async (_caso, desde, depois, fim) => {
    await cliente(1);
    const job = await trabalho(1);
    await envia(1, job, "Sim, aceitamos cartão.", 8);
    await q(`update job_queue set payload = payload || jsonb_build_object('pessoa_devida', ${desde}) where id = $1`, [job]);
    await depois();
    await fecha(job);
    expect(await estado(1)).toMatchObject({ ...fim, atividades: expect.any(Number) as number });
    // Closed once, for good: a refusal that arrives later does not find it there.
    expect(await q("select 1 from job_queue where id = $1 and payload ? 'pessoa_devida'", [job])).toEqual([]);
  });

  it("a follow-up that promised nothing dies after its notice: the sweep closes it all the same", async () => {
    const { marcarPessoaDevida } = await import("@/lib/agent-engine/agent/fecho-do-turno");
    await cliente(1);
    await envia(1, await trabalho(1, { marcado: false }), "São 100 euros.", 9);
    const job = await trabalho(1, { kind: "followup_turn", status: "dead", marcado: false, ha: 3 });
    await varre();
    expect(await estado(1)).toMatchObject(NADA);
    await marcarPessoaDevida(pool, { id: job, organization_id: ORG }, "despedida");
    expect(await marcado(job)).toBe(true);
    await varre();
    expect(await estado(1)).toMatchObject({ silenciada: true, passagens: 1 });
  });

  it("the mark of a goodbye stays when a promise is held back or written again; the other one does not", async () => {
    const { marcarPessoaDevida } = await import("@/lib/agent-engine/agent/fecho-do-turno");
    await cliente(1);
    const job = { id: await trabalho(1), organization_id: ORG };
    const marca = async () => (await q<{ m: string | null }>("select payload->>'pessoa_devida' as m from job_queue where id = $1", [job.id]))[0]!.m;
    await marcarPessoaDevida(pool, job, "retida");
    expect(Date.parse((await marca())!)).toBeGreaterThan(Date.now() - 60_000);
    await marcarPessoaDevida(pool, job, null);
    expect(await marca()).toBeNull();
    await marcarPessoaDevida(pool, job, "despedida");
    for (const porque of ["retida", null] as const) await marcarPessoaDevida(pool, job, porque);
    expect(await marca()).toBe("infinity");
    await marcarPessoaDevida(pool, { ...job, organization_id: crypto.randomUUID() }, null);
    expect(await marca()).toBe("infinity");
  });
});

describe("the mark", () => {
  it("a reply job is marked when it is claimed, and the mark leaves with the decision", async () => {
    await cliente(1);
    const job = await trabalho(1, { status: "pending", marcado: false });
    const [tomado] = await queue.claimJobs(pool, { workerId: "w", maxConcurrency: 1 });
    expect(tomado!.id).toBe(job);
    expect(await marcado(job)).toBe(true);
    expect(await fecha(job)).toBeNull(); // still running: whoever runs it closes it
    await queue.completeJob(pool, job, "w");
    expect(await fecha(job)).toBe("com_pessoa");
    expect(await marcado(job)).toBe(false);
    expect(await fecha(job)).toBeNull();
    expect(await estado(1)).toEqual(PASSADA);
  });

  it.each([["followup_turn", {}, false], ["followup_turn", { promised_at: "2026-12-24T10:00:00Z" }, true], ["operator_turn", {}, false]])(
    "%s %j",
    async (kind, payload, esperado) => {
      await cliente(1);
      const job = await trabalho(1, { kind, payload, status: "pending", marcado: false });
      await queue.claimJobs(pool, { workerId: "w", maxConcurrency: 1 });
      expect(await marcado(job)).toBe(esperado);
    },
  );

  it("a job created three days ago that dies now still reaches a person", async () => {
    await cliente(1, "Têm stock?", 3 * 24 * 60);
    await trabalho(1, { status: "dead", ha: 3 * 24 * 60 });
    await varre();
    expect(await estado(1)).toEqual(PASSADA);
  });

  it("a job cancelled while the customer waits reaches a person", async () => {
    await cliente(1);
    await trabalho(1, { status: "failed" });
    await varre();
    expect(await estado(1)).toEqual(PASSADA);
  });

  it("two sweeps and the worker closing at the same time tell the customer once", async () => {
    await cliente(1);
    const job = await trabalho(1);
    avisarLead.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 200));
      return { avisado: true as const };
    });
    await Promise.all([varre(), varre(), fecha(job)]);
    expect(await estado(1)).toEqual(PASSADA);
  });
});

describe("who may not be written to", () => {
  it.each([
    ["blocked", "update contacts set is_blocked = true where id = $1"],
    ["anonymized", "update contacts set is_anonymized = true, name = null, phone_number = null, email = null, anonymized_at = now() where id = $1"],
  ])("%s: no notice, no handover", async (_nome, sql) => {
    await cliente(1);
    const antes = await trabalho(1);
    await q(sql, [contato(1)]);
    // Anonymizing empties the finished jobs of the contact, mark included: nothing is left to close.
    await fecha(antes);
    expect(await fecha(await trabalho(1))).toBe("fechada");
    await varre();
    expect(await estado(1)).toEqual(NADA);
  });

  it("a rule of the turn that silences closes it; the reply limit does not", async () => {
    for (const [n, codigo] of [[1, "lgpd_missing_legal_basis"], [2, "teto_de_respostas"]] as const) {
      await cliente(n);
      const job = await trabalho(n);
      await q(
        `insert into before_send_traces (organization_id, job_id, contact_id, channel_session_id, trace, vetoed_gate, vetoed_code)
         values ($1,$2,$3,$4,'[]','x',$5)`,
        [ORG, job, contato(n), SESSION, codigo === "teto_de_respostas" ? (await import("@/lib/agent-engine/agent/teto-de-respostas")).CODIGO_DO_TETO_DE_RESPOSTAS : codigo],
      );
      await fecha(job);
    }
    expect(await estado(1)).toEqual(NADA);
    expect(await estado(2)).toEqual(PASSADA);
  });
});

describe("assisted mode", () => {
  const rascunho = (n: number, a: { agente: string; versao: string }, status: string) =>
    q(
      `insert into ai_reply_drafts (organization_id, conversation_id, contact_id, agent_id, agent_version_id, channel_session_id,
         service_boundary, context_revision, operation_revision, generation_token, revision, status, original_body)
       values ($1,$2,$3,$4,$5,$6,'{}',1,1,gen_random_uuid(),1,$7,'Olá')`,
      [ORG, conversa(n), contato(n), a.agente, a.versao, SESSION, status],
    );

  it("a draft waiting for approval: nothing is sent and nobody is called", async () => {
    const a = await publicado("assisted");
    await cliente(1);
    await rascunho(1, a, "pending");
    expect(await fecha(await trabalho(1))).toBe("fechada");
    expect(await estado(1)).toEqual(NADA);
  });

  it("the draft that failed, or was never written, reaches a person and not the customer", async () => {
    const a = await publicado("assisted");
    await cliente(1);
    await rascunho(1, a, "failed");
    await fecha(await trabalho(1));
    await cliente(2);
    await fecha(await trabalho(2));
    expect(await estado(1)).toEqual({ ...PASSADA, aoCliente: 0 });
    expect(await estado(2)).toEqual({ ...PASSADA, aoCliente: 0 });
  });
});

describe("what counts as an answer", () => {
  const casos: Array<[string, (n: number, job: string) => Promise<unknown>, object]> = [
    ["the turn's own reply", (n, j) => envia(n, j, "O plano anual custa cem euros."), NADA],
    ["a person's message", (n) => mensagem(n, "outbound", "Já lhe digo", 5, "user"), NADA],
    ["only \"one moment\"", (n, j) => envia(n, j, "Um momento, vou verificar.", 5, { so_espera: true }), PASSADA],
    ["our own notice", (n, j) => envia(n, j, "Já chamei a equipa.", 5, { aviso_de_escalacao: true }, 0), PASSADA],
    ["an automation", (n) => mensagem(n, "outbound", "Siga-nos no Instagram", 5, "automation"), PASSADA],
    ["an institutional notice", (n) => mensagem(n, "outbound", "Hoje estamos fechados.", 5, "system"), PASSADA],
    ["nothing", async () => undefined, PASSADA],
  ];
  it.each(casos)("%s", async (_nome, sai, esperado) => {
    await cliente(1);
    const job = await trabalho(1);
    await sai(1, job);
    await fecha(job);
    expect(await estado(1)).toEqual(esperado);
  });

  it("\"one moment\" and then the answer, in the same turn, is an answer; the other way round is not", async () => {
    for (const [n, primeira, segunda] of [[1, { so_espera: true }, {}], [2, {}, { so_espera: true }]] as const) {
      await cliente(n);
      const job = await trabalho(n);
      await envia(n, job, "a", 6, primeira, 1);
      await envia(n, job, "b", 5, segunda, 2);
      await fecha(job);
    }
    expect(await estado(1)).toEqual(NADA);
    expect(await estado(2)).toEqual(PASSADA);
  });

  it("\"I will tell you tomorrow\" is enough while the return it promised is scheduled", async () => {
    // 1 has none, 2 has it, 3 had it cancelled, 4 has one that promised nothing.
    for (const n of [1, 2, 3, 4]) {
      await cliente(n);
      const job = await trabalho(n);
      await envia(n, job, "Vou confirmar e amanhã digo-lhe.", 5, { so_espera: true });
      if (n > 1)
        await q(
          `insert into cron_jobs (organization_id, contact_id, kind, job_kind, payload, next_run_at, cancelled_at)
           values ($1,$2,'at','followup_turn',$4::jsonb, '2099-01-01T10:00:00Z', case when $3 then now() end)`,
          [ORG, contato(n), n === 3, n === 4 ? {} : { promised_at: "2099-01-01T10:00:00Z" }]);
      await fecha(job);
    }
    expect(await estado(1)).toEqual(PASSADA);
    expect(await estado(2)).toEqual(NADA);
    expect(await estado(3)).toEqual(PASSADA);
    expect(await estado(4)).toEqual(PASSADA);
  });

  it("a reply cut by the limit before its last part is not an answer", async () => {
    const { CODIGO_DO_TETO_DE_RESPOSTAS } = await import("@/lib/agent-engine/agent/teto-de-respostas");
    await cliente(1);
    const job = await trabalho(1);
    await envia(1, job, "Temos três planos.");
    await q(
      `insert into before_send_traces (organization_id, job_id, contact_id, channel_session_id, trace, vetoed_gate, vetoed_code)
       values ($1,$2,$3,$4,'[]','x',$5)`, [ORG, job, contato(1), SESSION, CODIGO_DO_TETO_DE_RESPOSTAS]);
    await fecha(job);
    expect(await estado(1)).toEqual(PASSADA);
  });

  it("a thank-you after our notice does not erase the question before it", async () => {
    await cliente(1, "Quanto custa o plano anual?", 10);
    const job = await trabalho(1);
    await envia(1, job, "Estamos com atraso, já respondemos.", 8, { aviso_de_escalacao: true }, 0);
    await diz(1, "ok, obrigado", 5);
    await fecha(job);
    expect(await estado(1)).toMatchObject({ silenciada: true, avisos: 1 });
  });

  it("a thank-you after a complete answer calls nobody; after an invitation it does", async () => {
    for (const [n, nossa] of [[1, "A sua encomenda segue amanhã."], [2, "Posso reservar, é só confirmar"]] as const) {
      await cliente(n, "Olá", 20);
      const antes = await trabalho(n, { ha: 19, marcado: false });
      await envia(n, antes, nossa, 18);
      await diz(n, "Obrigado!", 5);
      await fecha(await trabalho(n, { ha: 4 }));
    }
    expect(await estado(1)).toEqual(NADA);
    expect(await estado(2)).toEqual(PASSADA);
  });

  it("a thank-you to something we asked, in words nobody listed, is not a goodbye", async () => {
    for (const [n, metadata] of [[1, {}], [2, { convite: true }]] as const) {
      await cliente(n, "Olá", 20);
      const antes = await trabalho(n, { ha: 19, marcado: false });
      await envia(n, antes, "Fica então para sábado às dez, a seu gosto.", 18, metadata);
      await diz(n, "Obrigada", 5);
      await fecha(await trabalho(n, { ha: 4 }));
    }
    expect(await estado(1)).toEqual(NADA);
    expect(await estado(2)).toEqual(PASSADA);
  });

  it("a reaction is not a message that waits", async () => {
    await cliente(1, null);
    await diz(1, "👍", 5, "reaction");
    await fecha(await trabalho(1));
    expect(await estado(1)).toEqual(NADA);
  });
});

describe("a person already has it", () => {
  it("an owner or an open handover notice; a pause or a flag left by a crash is nobody", async () => {
    for (const n of [1, 2, 3, 4]) await cliente(n);
    await q("update conversations set assigned_to_user_id = $2 where id = $1", [conversa(1), PESSOA]);
    await q(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id) values ($1,'handoff','critical','t','b','conversation',$2)`,
      [ORG, conversa(2)]);
    await q("update conversations set bot_silenced_until = now() + interval '1 hour' where id = $1", [conversa(3)]);
    await q("update contacts set force_human = true where id = $1", [contato(4)]);
    for (const n of [1, 2, 3, 4]) await fecha(await trabalho(n));
    expect((await estado(1)).passagens).toBe(0);
    expect(await estado(2)).toMatchObject({ avisos: 1, passagens: 0, aoCliente: 0 });
    expect((await estado(3)).passagens).toBe(1);
    expect((await estado(4)).passagens).toBe(1);
  });

  it("a person who takes the conversation while the handover starts keeps it, and nobody is told twice", async () => {
    await cliente(1);
    const job = await trabalho(1);
    // The person clicks between the first reading and the claim.
    const assumiu = {
      connect: () => pool.connect(),
      query: async (sql: string, v?: unknown[]) => {
        if (sql.includes("'{passagem_por_falha}'")) await q("update conversations set assigned_to_user_id = $2 where id = $1", [conversa(1), PESSOA]);
        return pool.query(sql, v);
      },
    } as unknown as pg.Pool;
    expect(await fecha(job, assumiu)).toBe("fechada");
    expect(await estado(1)).toEqual(NADA);
  });

  it("the notice that a customer asked for a person closes when the handover opens its own", async () => {
    await cliente(1);
    await q(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id) values ($1,'jev_pedido_de_humano','warn','t','b','conversation',$2)`,
      [ORG, conversa(1)]);
    await fecha(await trabalho(1));
    expect(await estado(1)).toEqual(PASSADA);
  });

  it("the notice of a dead job closes with the handover, and also when a person already had the conversation", async () => {
    const morre = async (n: number) => {
      const job = await trabalho(n, { status: "running" });
      await q("update job_queue set attempts = max_attempts, locked_by = 'w' where id = $1", [job]);
      expect((await queue.failJob(pool, job, "w", new Error("boom")))?.status).toBe("dead");
      return job;
    };
    const aberto = async (job: string) =>
      (await q("select 1 from agent_inbox_items where kind = 'job_dead' and ref_id = $1 and status = 'open'", [job])).length;
    await cliente(1);
    const primeiro = await morre(1);
    expect(await aberto(primeiro)).toBe(1);
    expect(await fecha(primeiro)).toBe("com_pessoa");
    expect(await aberto(primeiro)).toBe(0);
    await diz(1, "Continuam aí?");
    const segundo = await morre(1);
    expect(await fecha(segundo)).toBe("fechada");
    expect(await aberto(segundo)).toBe(0);
    expect(await estado(1)).toEqual(PASSADA);
    // Nobody was told about this one: the dead job is still news.
    await cliente(2, "Obrigado!");
    const terceiro = await morre(2);
    expect(await fecha(terceiro)).toBe("fechada");
    expect(await aberto(terceiro)).toBe(1);
  });
});

describe("a turn skipped because the conversation is paused", () => {
  /** The customer writes, and the job runs through the engine's own handler until it is closed. */
  const escreve = async (n: number, body: string, tentativas = 0) => {
    const { createInboundTurnHandler } = await import("@/lib/agent-engine/agent/inbound-turn");
    const msg = await diz(n, body);
    const job = await trabalho(n, { status: "pending", marcado: false, ha: 0, payload: { inbound_message_id: msg, crm_event_id: crypto.randomUUID() } });
    await q("update job_queue set attempts = $2 where id = $1", [job, tentativas]);
    const [tomado] = await queue.claimJobs(pool, { workerId: "w", maxConcurrency: 1 });
    expect(tomado!.id).toBe(job);
    await createInboundTurnHandler({ log, knobs: {} } as never)(tomado!, pool, { workerId: "w" });
    await queue.completeJob(pool, job, "w");
    return fecha(job);
  };
  const pausa = async (n: number) =>
    (await q("select bot_silenced_until::text as ate, last_handoff_reason as motivo from conversations where id = $1", [conversa(n)]))[0];

  it("the team answered by phone and the customer writes again: no false notice, and the pause still ends", async () => {
    await publicado("assisted");
    await cliente(1);
    await mensagem(1, "outbound", "Sim, temos vaga de manhã.", 5, "external_device");
    await q("update conversations set bot_silenced_until = now() + interval '1 hour' where id = $1", [conversa(1)]);
    const antes = await pausa(1);
    expect(await escreve(1, "E à tarde?")).toBe("fechada");
    expect(await estado(1)).toEqual({ ...NADA, silenciada: true });
    expect(await pausa(1)).toEqual(antes);
  });

  it("a contact always served by people: the notice does not come back after each time it is resolved", async () => {
    await publicado("assisted");
    await cliente(1);
    await q("update contacts set ai_opt_out = true where id = $1", [contato(1)]);
    await q(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id, status, resolved_at)
       values ($1,'handoff','critical','t','b','conversation',$2,'resolved',now())`, [ORG, conversa(1)]);
    for (const body of ["Têm vaga?", "E amanhã?"]) {
      expect(await escreve(1, body)).toBe("fechada");
      expect(await estado(1)).toEqual(NADA);
    }
  });

  it("a second attempt that finds the flag its own crash left still gets a person", async () => {
    await publicado("assisted");
    await cliente(1);
    await q("update contacts set force_human = true where id = $1", [contato(1)]);
    expect(await escreve(1, "Têm vaga?", 1)).toBe("com_pessoa");
    expect(await estado(1)).toMatchObject({ silenciada: true, avisos: 1, passagens: 1 });
  });
});

describe("the channel accepted the answer and refused it later", () => {
  /** What the engine leaves when it sends, and then the receipt that takes it back. */
  const responde = async (n: number, job: string, body: string, seq = 1, metadata: object = {}) => {
    const msg = await mensagem(n, "outbound", body, 5, "ai", metadata);
    await q("update messages set status = 'sent' where id = $1", [msg]);
    await q(
      `insert into send_ledger (id, organization_id, contact_id, job_id, seq, body_hash, status, crm_message_id)
       values ($1,$2,$3,$4,$5,'h','accepted',$1)`, [msg, ORG, contato(n), job, seq]);
    return msg;
  };
  const recusa = (msg: string) => q("update messages set status = 'failed', error_code = '131026' where id = $1", [msg]);
  /** The channel has two minutes to change its mind. */
  const passaram = (job: string) =>
    q("update job_queue set payload = payload || '{\"fecho_pendente\":\"-infinity\"}' where id = $1 and payload ? 'fecho_pendente'", [job]);
  const corpos = async (n: number) =>
    (await q<{ body: string }>("select body from agent_inbox_items where ref_id = $1 and status = 'open'", [conversa(n)])).map((a) => a.body);

  it("a person gets the conversation, one notice says why, and nothing more goes through that channel", async () => {
    await cliente(1);
    const job = await trabalho(1);
    const msg = await responde(1, job, "Custa 90 euros.");
    expect(await fecha(job)).toBe("fechada");
    expect(await marcado(job)).toBe(false);
    await recusa(msg);
    expect(await marcado(job)).toBe(true);
    await varre(); // too soon
    expect(await estado(1)).toEqual(NADA);
    await passaram(job);
    await varre();
    expect(await estado(1)).toEqual({ ...PASSADA, aoCliente: 0 });
    expect((await corpos(1))[0]).toContain("Este número não tem WhatsApp.");
    await varre();
    expect(await estado(1)).toEqual({ ...PASSADA, aoCliente: 0 });
    // The jobs that send are not run again: nothing is sent twice.
    expect((await q<{ status: string }>("select status from job_queue where id = $1", [job]))[0]!.status).toBe("done");
  });

  it("a delivery confirmed after the refusal calls nobody", async () => {
    await cliente(1);
    const job = await trabalho(1);
    const msg = await responde(1, job, "Custa 90 euros.");
    await fecha(job);
    await recusa(msg);
    await q("update messages set status = 'delivered' where id = $1", [msg]);
    await passaram(job);
    await varre();
    expect(await estado(1)).toEqual(NADA);
    expect(await marcado(job)).toBe(false);
  });

  it("only part of the answer was refused, or nothing was asked: the team is still told, once, and the AI goes on", async () => {
    await cliente(1);
    await cliente(2, "Obrigado!");
    const [a, b] = [await trabalho(1), await trabalho(2)];
    const parte = await responde(1, a, "Custa 90 euros.", 1);
    await responde(1, a, "Temos vaga na terça.", 2);
    const vazia = await responde(2, b, "De nada!");
    for (const job of [a, b]) await fecha(job);
    await recusa(parte);
    await recusa(vazia);
    for (const job of [a, b]) await passaram(job);
    await varre();
    await varre();
    for (const n of [1, 2]) {
      expect(await estado(n)).toEqual({ ...NADA, avisos: 1 });
      expect((await corpos(n))[0]).toContain("Este número não tem WhatsApp.");
    }
  });

  it("a draft the team approved, and a conversation the AI already closed", async () => {
    const { agente, versao } = await publicado("assisted");
    await cliente(1);
    const draft = crypto.randomUUID();
    const aprovada = await trabalho(1, { kind: "approved_reply", marcado: false, ha: 5 });
    await q("update job_queue set payload = $2 where id = $1", [aprovada, JSON.stringify({ draft_id: draft })]);
    await q(
      `insert into ai_reply_drafts (id, organization_id, conversation_id, contact_id, agent_id, agent_version_id, channel_session_id,
         service_boundary, context_revision, operation_revision, status, send_job_id)
       values ($1,$2,$3,$4,$5,$6,$7,'{}',1,1,'sent',$8)`,
      [draft, ORG, conversa(1), contato(1), agente, versao, SESSION, aprovada]);
    await recusa(await responde(1, aprovada, "Custa 90 euros."));
    await cliente(2);
    const job = await trabalho(2);
    const msg = await responde(2, job, "Custa 90 euros.");
    await q("update conversations set status = 'closed' where id = $1", [conversa(2)]);
    await fecha(job);
    // Held by the channel when the turn ended, and refused when it was sent again.
    await q("update send_ledger set status = 'queued' where id = $1", [msg]);
    await recusa(msg);
    for (const j of [aprovada, job]) await passaram(j);
    await varre();
    expect(await estado(1)).toEqual({ ...PASSADA, aoCliente: 0 });
    expect(await estado(2)).toEqual({ ...NADA, avisos: 1 });
  });

  it("a refusal that arrives while the turn is being closed is not lost", async () => {
    await cliente(1);
    const job = await trabalho(1);
    const msg = await responde(1, job, "Custa 90 euros.");
    let recusou = false;
    const recusaAMeio = {
      connect: () => pool.connect(),
      query: async (sql: string, v?: unknown[]) => {
        // The facts were already read, and the answer still counted.
        if (!recusou && sql.includes("- 'fecho_desde'")) { recusou = true; await recusa(msg); }
        return pool.query(sql, v);
      },
    } as unknown as pg.Pool;
    expect(await fecha(job, recusaAMeio)).toBe("fechada");
    expect(recusou).toBe(true);
    expect(await marcado(job)).toBe(true);
  });

  it("our own notice, a person's message and an unpromised follow-up reopen nothing", async () => {
    await cliente(1);
    const job = await trabalho(1, { marcado: false });
    const retorno = await trabalho(1, { kind: "followup_turn", marcado: false });
    await recusa(await responde(1, job, "Uma pessoa vai responder.", 1, { aviso_de_escalacao: true }));
    await recusa(await responde(1, retorno, "Ainda tem interesse?"));
    const deles = await mensagem(1, "outbound", "Já vejo.", 1, "user");
    await recusa(deles);
    for (const j of [job, retorno]) expect(await marcado(j)).toBe(false);
  });
});

describe("the channel refused for good", () => {
  it("is read from the message: one notice with the reason, and the channel is not asked again", async () => {
    await cliente(1);
    const job = await trabalho(1);
    await envia(1, job, "Custa 90 euros.", 5, { falha_de_envio: { natureza: "permanente" } });
    await q("update messages set status = 'failed', error_code = '131026' where conversation_id = $1 and direction = 'outbound'", [conversa(1)]);
    await q("update send_ledger set status = 'failed' where job_id = $1", [job]);
    // The process died after the refusal, or an older version left its notice.
    const { avisarEquipeDaFalhaPermanenteDeEnvio } = await import("@/lib/agent-engine/agent/falha-permanente-de-envio");
    await avisarEquipeDaFalhaPermanenteDeEnvio(pool, { organizationId: ORG, conversationId: conversa(1), jobId: job });
    expect(await fecha(job)).toBe("com_pessoa");
    expect(await estado(1)).toEqual({ ...PASSADA, aoCliente: 0 });
    const [aviso] = await q<{ body: string }>("select body from agent_inbox_items where ref_id = $1 and status = 'open'", [conversa(1)]);
    expect(aviso!.body).toContain("Este número não tem WhatsApp.");
  });

  it("another conversation's refusal, and a refusal that may pass, change nothing", async () => {
    await cliente(1);
    const job = await trabalho(1);
    await envia(1, job, "Custa 90 euros.", 5, { falha_de_envio: { natureza: "transitoria" } });
    await q("update messages set status = 'failed', error_code = '131026' where conversation_id = $1 and direction = 'outbound'", [conversa(1)]);
    await q("update send_ledger set status = 'failed' where job_id = $1", [job]);
    const { avisarEquipeDaFalhaPermanenteDeEnvio } = await import("@/lib/agent-engine/agent/falha-permanente-de-envio");
    await cliente(2);
    await avisarEquipeDaFalhaPermanenteDeEnvio(pool, { organizationId: ORG, conversationId: conversa(2), jobId: job });
    expect(await fecha(job)).toBe("com_pessoa");
    expect(await estado(1)).toEqual(PASSADA);
    expect((await estado(2)).avisos).toBe(1);
  });
});

describe("a deal stage that requires a person", () => {
  const passa = (n: number, job: string) =>
    passagem.passarConversaPorFalha(
      pool, { organizationId: ORG, contactId: contato(n), conversationId: conversa(n), jobId: job }, log, { causa: "etapa_exige_pessoa" });
  const motivo = async (n: number) =>
    (await q<{ m: string }>("select motivo_codigo as m from passagens_de_atendimento where conversation_id = $1", [conversa(n)])).map((r) => r.m);

  it("is not an outage: every conversation keeps its own notice, however many come at once", async () => {
    for (let n = 1; n <= 12; n++) {
      await cliente(n);
      expect(await passa(n, await trabalho(n, { status: "running" }))).toBe("com_pessoa");
    }
    for (let n = 1; n <= 12; n++) expect(await estado(n)).toEqual(PASSADA);
    expect(await q("select 1 from agent_inbox_items where organization_id = $1 and status = 'open'", [ORG])).toHaveLength(12);
  });

  it("a crash after the row and before the notice leaves one row, with the reason of the stage", async () => {
    await cliente(1);
    const job = await trabalho(1, { status: "running" });
    const cai = new Proxy(pool, {
      get: (alvo, nome) => nome === "query"
        ? (sql: string, v?: unknown[]) => /insert into agent_inbox_items/i.test(sql) ? Promise.reject(new Error("gone")) : alvo.query(sql, v)
        : Reflect.get(alvo, nome).bind?.(alvo) ?? Reflect.get(alvo, nome),
    }) as pg.Pool;
    await passagem.passarConversaPorFalha(
      cai, { organizationId: ORG, contactId: contato(1), conversationId: conversa(1), jobId: job }, log, { causa: "etapa_exige_pessoa" }).catch(() => undefined);
    expect(await motivo(1)).toEqual(["critical_stage"]);
    await passa(1, job);
    expect(await motivo(1)).toEqual(["critical_stage"]);
    expect((await estado(1)).avisos).toBe(1);
  });
});

describe("the one request to answer", () => {
  it("is on record before the model is called: a retry does not ask again, and an hour allows two", async () => {
    const { reservarCorrecao } = await import("@/lib/agent-engine/agent/fecho-do-turno");
    await cliente(1);
    const pede = async (job: string) =>
      reservarCorrecao(pool, { organizationId: ORG, contactId: contato(1), conversationId: conversa(1), jobId: job });
    const correr = async () => {
      const job = await trabalho(1, { status: "running" });
      const vezes = [await pede(job), await pede(job)];
      await q("update job_queue set status = 'done' where id = $1", [job]);
      return vezes;
    };
    expect([await correr(), await correr(), await correr()]).toEqual([[true, false], [true, false], [false, false]]);
  });

  it("is not made for a thank-you, nor to who may not be written to", async () => {
    const { reservarCorrecao } = await import("@/lib/agent-engine/agent/fecho-do-turno");
    await cliente(1, "Obrigado!");
    await cliente(2);
    await q("update contacts set is_blocked = true where id = $1", [contato(2)]);
    for (const n of [1, 2]) {
      const job = await trabalho(n, { status: "running" });
      expect(await reservarCorrecao(pool, { organizationId: ORG, contactId: contato(n), conversationId: conversa(n), jobId: job })).toBe(false);
    }
  });
});

describe("waiting for another turn", () => {
  it("another reply turn, or a dispatch still in the queue, is waited for; when it ends mute, a person", async () => {
    await cliente(1);
    const outro = await trabalho(1, { status: "running", ha: 1, marcado: false });
    const job = await trabalho(1);
    expect(await fecha(job)).toBe("adiada");
    expect(await estado(1)).toEqual(NADA);
    await q("update job_queue set status = 'done' where id = $1", [outro]);
    expect(await fecha(job)).toBe("com_pessoa");

    await cliente(2);
    await q(`insert into event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
             values ($1,'ai_agent.dispatch_requested','message',$2,$3,'pending')`, [ORG, conversa(2), JSON.stringify({ conversation_id: conversa(2) })]);
    expect(await fecha(await trabalho(2))).toBe("adiada");
  });

  it("not for ever, not for a job held by its channel, not for a follow-up", async () => {
    await cliente(1);
    await trabalho(1, { status: "running", ha: 1, marcado: false });
    expect(await fecha(await trabalho(1, { payload: { fecho_desde: new Date(Date.now() - 31 * 60_000).toISOString() } }))).toBe("com_pessoa");
    await cliente(2);
    await trabalho(2, { status: "pending", ha: 1, marcado: false, payload: { held_run_after: "2026-01-01T00:00:00Z" } });
    expect(await fecha(await trabalho(2))).toBe("com_pessoa");
    await cliente(3);
    await trabalho(3, { status: "pending", kind: "followup_turn", ha: 1, marcado: false });
    expect(await fecha(await trabalho(3))).toBe("com_pessoa");
  });
});

describe("settings that leave a conversation out", () => {
  it("only when they were there before the message arrived", async () => {
    await cliente(1);
    expect(await fecha(await trabalho(1, { payload: { fora_por_configuracao: "-infinity" } }))).toBe("fechada");
    await cliente(2);
    expect(await fecha(await trabalho(2, { payload: { fora_por_configuracao: new Date().toISOString() } }))).toBe("com_pessoa");
  });

  it("since when is the last time an agent was published", async () => {
    const { carimbarForaPorConfiguracao } = await import("@/lib/agent-engine/agent/fecho-do-turno");
    const { agente } = await publicado("automatic");
    for (const [n, publicadoHa, esperado] of [[1, 60, "fechada"], [2, 5, "com_pessoa"]] as const) {
      await cliente(n, "Quero saber do plano anual", 10);
      await q("update ai_agent_versions set published_at = now() - $2 * interval '1 minute' where agent_id = $1", [agente, publicadoHa]);
      const job = await trabalho(n);
      await carimbarForaPorConfiguracao(pool, { id: job, organization_id: ORG });
      expect(await fecha(job)).toBe(esperado);
    }
  });
});

describe("waiting for credit", () => {
  const espera = async (job: string) =>
    passagem.avisarClienteDaEspera(pool, (await q<Queue.JobRow>("select * from job_queue where id = $1", [job]))[0]!, log);

  it("the customer who asked is told once that the reply is late; who only thanked is not", async () => {
    await cliente(1);
    await espera(await trabalho(1, { status: "pending" }));
    await cliente(2, "Obrigado!");
    await espera(await trabalho(2, { status: "pending" }));
    expect(avisarLead.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      expect.objectContaining({ conversationId: conversa(1), soEspera: true, clienteSemResposta: true }),
    ]);
    expect(await estado(1)).toMatchObject({ silenciada: false, avisos: 0, passagens: 0 });
  });
});

describe("what was promised", () => {
  const promessa = { promised_at: "2026-12-24T10:00:00Z" };
  it("a promised return that ends without a message reaches a person; one that spoke does not", async () => {
    await cliente(1);
    const job = await trabalho(1, { kind: "followup_turn", payload: promessa });
    expect(await fecha(job)).toBe("com_pessoa");
    await cliente(2, null);
    const outro = await trabalho(2, { kind: "followup_turn", payload: promessa });
    await mensagem(2, "outbound", "Bom dia, tal como combinado", 1, "user");
    expect(await fecha(outro)).toBe("fechada");
    await cliente(3, null);
    const daIa = await trabalho(3, { kind: "followup_turn", payload: promessa });
    await envia(3, daIa, "Bom dia, tal como combinado", 1);
    expect(await fecha(daIa)).toBe("fechada");
    expect(await estado(3)).toEqual(NADA);
  });

  it("the customer who came back earlier, and was answered, is not owed the return", async () => {
    await cliente(1, "Afinal quero hoje. Têm stock?", 60);
    await envia(1, await trabalho(1, { ha: 59, marcado: false }), "Sim, temos.", 58);
    const agendado = (minutos: number) => ({ ...promessa, agendado_em: new Date(Date.now() - minutos * 60_000).toISOString() });
    expect(await fecha(await trabalho(1, { kind: "followup_turn", payload: agendado(30) }))).toBe("com_pessoa");
    await q("update agent_inbox_items set status = 'resolved' where organization_id = $1", [ORG]);
    expect(await fecha(await trabalho(1, { kind: "followup_turn", payload: agendado(90) }))).toBe("fechada");
  });

  it("a promised return that cannot be fired reaches a person; one nobody promised does not", async () => {
    const { tickCron } = await import("@/lib/agent-engine/cron/scheduler");
    for (const [n, payload] of [[1, promessa], [2, {}]] as const) {
      await cliente(n, null);
      await q(
        `insert into cron_jobs (organization_id, contact_id, kind, job_kind, payload, next_run_at, tz, attempts, max_attempts)
         values ($1,$2,'at','followup_turn',$3, now() - interval '1 minute','UTC',4,5)`,
        [ORG, contato(n), JSON.stringify({ conversation_id: conversa(n), contact_id: contato(n), channel_session_id: SESSION, ...payload })],
      );
    }
    // The queue refuses the job of the shot, not the one that records it as dead.
    const recusa = {
      connect: async () => {
        const c = await pool.connect();
        return new Proxy(c, {
          get: (alvo, nome) =>
            nome === "query"
              ? (sql: string, v?: unknown[]) =>
                  sql.includes("coalesce($6::smallint, 100)") ? Promise.reject(new Error("connection reset")) : c.query(sql, v)
              : nome === "release" ? () => c.release() : Reflect.get(alvo, nome),
        });
      },
    } as unknown as pg.Pool;
    expect(await tickCron(recusa, { batchSize: 5, staggerWindowMs: 0, retryBaseMs: 1 }, log)).toMatchObject({ disabled: 2 });
    await varre();
    expect(await estado(1)).toEqual(PASSADA);
    expect(await estado(2)).toEqual(NADA);
  });
});

describe("a handover that dies half way", () => {
  /** The writes of a handover, in order. After each one, the process dies: everything later fails. */
  const PASSOS = [
    "set force_human = true",
    "bot_silenced_until",
    "update cron_jobs",
    "insert into passagens_de_atendimento",
    "insert into agent_inbox_items",
    "agent.activity_unrouted",
    "fn_pedir_roteamento_da_conversa",
    "kind = 'job_dead'",
  ];
  const caiDepoisDe = (passo: string) => {
    let morto = false;
    return {
      connect: () => pool.connect(),
      query: async (sql: string, v?: unknown[]) => {
        if (morto) throw new Error("process died");
        const r = await pool.query(sql, v);
        if (sql.includes(passo)) morto = true;
        return r;
      },
    } as unknown as pg.Pool;
  };
  it.each(PASSOS)("after \"%s\": one notice, one row, and it is finished", async (passo) => {
    await cliente(1);
    await q(
      `insert into cron_jobs (organization_id, contact_id, kind, job_kind, payload, next_run_at, tz)
       values ($1,$2,'at','followup_turn','{}','2030-03-05T10:00:00Z','UTC')`, [ORG, contato(1)]);
    const job = await trabalho(1);
    expect(await fecha(job, caiDepoisDe(passo))).toBeNull();
    // The dead process still holds the job and the conversation; they are released by time.
    await q("update job_queue set payload = payload || '{\"fecho_pendente\":\"-infinity\"}' where id = $1", [job]);
    await varre();
    expect(await estado(1)).toMatchObject({ silenciada: true, avisos: 1, passagens: 1 });
    expect(await marcado(job)).toBe(false);
    const [aviso] = await q<{ body: string }>("select body from agent_inbox_items where ref_id = $1 and kind = 'handoff'", [conversa(1)]);
    expect(aviso!.body.match(/05\/03\/2030/g)).toHaveLength(1);
    await varre();
    expect(await estado(1)).toMatchObject({ avisos: 1, passagens: 1 });
  });

  it("the claim of another job is respected until it expires", async () => {
    await cliente(1);
    const job = await trabalho(1);
    const reserva = (ha: string) =>
      q(`update conversations set metadata = jsonb_build_object('passagem_por_falha', jsonb_build_object('job','other','em', now() - $2::interval)) where id = $1`, [conversa(1), ha]);
    await reserva("1 minute");
    expect(await fecha(job)).toBe("adiada");
    expect(await marcado(job)).toBe(true);
    await reserva("6 minutes");
    await varre();
    expect(await estado(1)).toEqual(PASSADA);
  });
});

describe("a dispatch that dies before any turn", () => {
  it("reaches a person, once, with the conversation named", async () => {
    const { drainTick } = await import("@/lib/agent-engine/edge/crm/drain");
    await cliente(1);
    const [msg] = await q<{ id: string }>("select id from messages where conversation_id = $1", [conversa(1)]);
    const payload = { conversation_id: conversa(1), contact_id: contato(1), channel_session_id: SESSION, inbound_message_id: msg!.id };
    await q(
      `insert into event_log (organization_id, event_type, entity_kind, entity_id, payload, status, attempts)
       values ($1,'ai_agent.dispatch_requested','message',$2,$3,'pending',4)`, [ORG, msg!.id, JSON.stringify(payload)]);
    const quebra = {
      connect: () => pool.connect(),
      query: (sql: string, v?: unknown[]) =>
        sql.includes("settings->>'ai_dispatch_mode'") ? Promise.reject(new Error("connection reset")) : pool.query(sql, v),
    } as unknown as pg.Pool;
    await drainTick(quebra, { batchSize: 10, intervalMs: 1, idleIntervalMs: 1, debounceMs: 0, reapTimeoutMs: 60_000 }, log);
    await varre();
    await varre();
    expect(await estado(1)).toEqual(PASSADA);
  });
});

describe("an outage", () => {
  it("twelve conversations: every customer told once, every one queued, one notice", async () => {
    for (let n = 1; n <= 12; n++) {
      await cliente(n);
      await trabalho(n, { status: "dead" });
    }
    await varre();
    await varre();
    for (let n = 1; n <= 12; n++) expect(await estado(n)).toMatchObject({ silenciada: true, passagens: 1, aoCliente: 1 });
    expect(await q("select ref_id, title from agent_inbox_items where organization_id = $1 and status = 'open'", [ORG])).toEqual([
      { ref_id: null, title: expect.stringContaining("12") },
    ]);
  });
});
