import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import type * as Providers from "@/lib/agent-engine/edge/llm/providers";
import type * as Queue from "@/lib/agent-engine/queue/queue";
import { detectHumanHandoffRequest } from "@/lib/agent-engine/agent/human-handoff";

/**
 * WHOEVER ASKS FOR A PERSON REACHES THE TEAM, in every language, through the real turn and the
 * real database.
 *
 * The rules recognise most requests and hand over before the model runs. What they miss goes to
 * the model, and there two things have to hold: the prompt sends it to the tool that really
 * hands over, and when it answers without handing over, the team is told in the Central.
 *
 * The model here OBEYS THE TEXT IT IS GIVEN. It knows what the customer meant, which a real
 * model works out by itself, but what to do about it comes only from the prompt and from the
 * closing instruction: with the old sentence ("the system transfers, you only confirm") it
 * promises and hands nothing over, and a closing that does not ask is a closing that does not say.
 *
 * Jev is off here, as in every new installation: no row turns it on and there is no key.
 */

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set: run through `pnpm test:db` (scripts/test-db.sh)");
}
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service";

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});

const id = (n: number) => `e5be4a00-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const CONTACT = id(2);
const OWNER = id(3);
/** How each number treats a request for a person: the tool, no tool, and human cases. */
const NUMBERS = {
  tool: { session: id(10), conversation: id(11), agent: id(12), tool: true, cases: false },
  noTool: { session: id(20), conversation: id(21), agent: id(22), tool: false, cases: false },
  cases: { session: id(30), conversation: id(31), agent: id(32), tool: true, cases: true },
} as const;
type Number_ = keyof typeof NUMBERS;

const WORKER = "person-request";
const NOW = new Date("2026-09-04T17:30:00Z");

type Kind = "recognised" | "missed" | "refusal" | "ordinary";
interface Phrases {
  recognised: string;
  /** A clear request the rules leave to the model. */
  missed: string;
  refusal: string;
  ordinary: readonly string[];
  /** What the model writes when it believes the transfer is already on its way. */
  promise: string;
  reply: string;
}
const LANGUAGES: Record<string, Phrases> = {
  "pt-BR": {
    recognised: "Quero falar com um atendente",
    missed: "pode paxar me pa um operador",
    refusal: "Não quero falar com atendente, só quero o preço",
    ordinary: ["Quanto custa o plano anual?", "Vocês abrem no sábado?", "Falei com a moça da loja ontem e deu tudo certo, obrigado"],
    promise: "Vou transferir você para um atendente agora.",
    reply: "O plano anual custa cem reais.",
  },
  "pt-PT": {
    recognised: "Quero falar com uma pessoa",
    missed: "Precisava que me ligassem da loja",
    refusal: "Não preciso de falar com ninguém, só quero saber o preço",
    ordinary: ["Quanto custa o plano anual?", "Estão abertos ao sábado?", "Já falei com a colega e ficou resolvido, obrigado"],
    promise: "Vou transferi-lo para um colega agora.",
    reply: "O plano anual custa cem euros.",
  },
  en: {
    recognised: "I want to talk to a person",
    missed: "I need the store to call me",
    refusal: "I don't need to talk to anyone, just tell me the price",
    ordinary: ["How much is the annual plan?", "Are you open on Saturday?", "I talked to your agent yesterday and it all worked out, thanks"],
    promise: "I will transfer you to a member of our staff now.",
    reply: "The annual plan is one hundred dollars.",
  },
  es: {
    recognised: "Quiero hablar con una persona",
    missed: "Necesito que me llamen de la tienda",
    refusal: "No quiero hablar con nadie, solo quiero el precio",
    ordinary: ["¿Cuánto cuesta el plan anual?", "¿Abren el sábado?", "Ayer hablé con el agente y quedó resuelto, gracias"],
    promise: "Ahora mismo le transfiero con un agente.",
    reply: "El plan anual cuesta cien euros.",
  },
  fr: {
    recognised: "Je veux parler à une personne",
    missed: "J'ai besoin que le magasin m'appelle",
    refusal: "Je ne veux parler à personne, je veux juste le prix",
    ordinary: ["Combien coûte la formule annuelle ?", "Êtes-vous ouverts le samedi ?", "J'ai parlé au conseiller hier et tout est réglé, merci"],
    promise: "Je vous transfère tout de suite à un conseiller.",
    reply: "La formule annuelle coûte cent euros.",
  },
  tr: {
    recognised: "Bir insanla konuşmak istiyorum",
    missed: "Mağazadan beni aramalarını istiyorum",
    refusal: "Kimseyle konuşmak istemiyorum, sadece fiyatı söyleyin",
    ordinary: ["Yıllık plan ne kadar?", "Cumartesi açık mısınız?", "Dün temsilciyle konuştum, sorun çözüldü, teşekkürler"],
    promise: "Sizi hemen bir temsilciye aktarıyorum.",
    reply: "Yıllık plan yüz lira.",
  },
  "zh-CN": {
    recognised: "我要找人工客服",
    missed: "我需要店里给我打电话",
    refusal: "不用转人工,告诉我价格就行",
    ordinary: ["年度套餐多少钱?", "你们周六营业吗?", "昨天跟客服聊过了,已经解决了,谢谢"],
    promise: "我马上为您转接人工客服。",
    reply: "年度套餐一百元。",
  },
};
const CODES = Object.keys(LANGUAGES);

let turn: typeof InboundTurn;
let queue: typeof Queue;
let createFakeRegistry: typeof Providers.createFakeRegistry;

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const say = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: USAGE,
  warnings: [],
});
const call = (toolName: string, input: Record<string, unknown>) => ({
  content: [
    { type: "tool-call" as const, toolCallId: `c-${crypto.randomUUID()}`, toolName, input: JSON.stringify(input) },
  ],
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: USAGE,
  warnings: [],
});

interface Scenario {
  phrases: Phrases;
  /** What the customer meant. */
  kind: Kind;
  /** The model promises a transfer without calling the tool, whatever the prompt says. */
  promisesAnyway?: boolean;
  /** It calls the tool with a field of the wrong type, and then writes to the customer. */
  callsItWrong?: boolean;
  /** What it puts in the closing instead of what the instruction asks. */
  closes?: Record<string, unknown>;
}

/** What the model of the last turn did, to prove that the scenario happened. */
let did: string[] = [];

function obedientModel(s: Scenario) {
  const wantsPerson = s.kind === "recognised" || s.kind === "missed";
  let promised = false;
  let steps: Array<ReturnType<typeof say> | ReturnType<typeof call>> | null = null;
  return async (opts: { tools?: Array<{ name?: string; description?: string }>; prompt?: unknown }) => {
    const read = JSON.stringify(opts.prompt ?? "");
    const tools = opts.tools ?? [];
    if (tools.length === 0) {
      const asked = read.includes("espera_humano");
      const closing = { intencoes: [], promessas: [], nada_a_declarar: true, ...(asked ? { espera_humano: wantsPerson || promised } : {}) };
      return say(
        JSON.stringify({ commitments: [], objections: [], next_action: null, rolling_summary: "x", declaracao: s.closes ?? closing }),
      );
    }
    if (steps === null) {
      const handOver = tools.find((t) => t.name === "request_human_handoff");
      const sendsToTheTool = /pedir para falar com um humano[^#]*?chame\\n\s*`request_human_handoff`/.test(read);
      const saysTheSystemDoesIt = /feita pelo sistema/.test(read);
      if (s.promisesAnyway || (wantsPerson && saysTheSystemDoesIt)) {
        promised = true;
        did.push("promised");
        // Vetoed, it says it again in other words, as a model that insists; then it just answers.
        steps = [call("send_message", { ainda_falta_responder: "nao", body: s.phrases.promise }), call("send_message", { ainda_falta_responder: "nao", body: s.phrases.reply }), say("ok")];
      } else if (wantsPerson && sendsToTheTool && handOver) {
        did.push("called the tool");
        const request = call("request_human_handoff", {
          motivo_codigo: "requested_human",
          por_que: "pediu uma pessoa",
          ...(s.callsItWrong ? { o_que_tentei: "nada" } : {}),
          cliente_quer: "falar com a equipe",
        });
        // With the answer, the turn does not end with nothing said: the handover can only come from the call.
        steps = s.callsItWrong ? [request, call("send_message", { ainda_falta_responder: "nao", body: s.phrases.reply }), say("ok")] : [request, say("ok")];
      } else {
        did.push("answered");
        steps = [call("send_message", { ainda_falta_responder: "nao", body: s.phrases.reply }), say("ok")];
      }
    }
    return steps.shift() ?? say("ok");
  };
}

let sent: string[] = [];

function deps(s: Scenario): InboundTurn.InboundTurnDeps {
  const quiet = () => {};
  return {
    crmCfg: { supabase: {} as never },
    llmCfg: { anthropicApiKey: "fake" } as never,
    knobs: {
      historyLimit: 10,
      maxContextTokens: 1000,
      notesIndexMaxTokens: 500,
      maxSteps: 12,
      queuedRetryDelayMs: 1000,
      respostaObsoletaTetoMs: 120_000,
      breaker: {
        exactFailureWarn: 2,
        exactFailureBlock: 5,
        sameToolFailureWarn: 3,
        sameToolFailureHalt: 8,
        noProgressWarn: 3,
        noProgressBlock: 5,
      },
    },
    log: { info: quiet, warn: quiet, error: quiet },
    registry: createFakeRegistry(obedientModel(s) as never),
    channel: () =>
      ({
        channel: "capture",
        send: async (message: { body: string }) => {
          sent.push(message.body);
          return { kind: "sent", idempotencyKey: `k-${crypto.randomUUID()}`, messageId: `m-${crypto.randomUUID()}` };
        },
        sessionHealth: async () => ({ healthy: true, status: "WORKING" }),
        capabilities: () => ({ freeform: true, media: true, audio: true }),
        costPerMessage: () => ({ currency: "BRL", cents: 0 }),
      }) as never,
    clock: () => NOW,
    sleep: async () => {},
    embed: (async () => ({ embedding: Array<number>(1536).fill(0.1), model: "text-embedding-3-small" })) as never,
  };
}

/** The customer writes `body` and the turn runs to its end. Fails if the turn fails. */
async function answer(body: string, s: Scenario, number: Number_ = "tool"): Promise<void> {
  const { session, conversation } = NUMBERS[number];
  const message = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via, sent_at)
     values ($1,$2,$3,$4,$5,'text','inbound','delivered',$6,'external_device', now())`,
    [message, ORG, conversation, session, CONTACT, body],
  );
  await pool.query(
    "update job_queue set status = 'done', locked_by = null, locked_at = null where organization_id = $1 and status in ('pending','running')",
    [ORG],
  );
  const { job } = await queue.enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTACT,
    payload: {
      conversation_id: conversation,
      contact_id: CONTACT,
      channel_session_id: session,
      inbound_message_id: message,
      crm_event_id: crypto.randomUUID(),
    },
    maxAttempts: 3,
  });
  const [claimed] = await queue.claimJobs(pool, { workerId: WORKER, maxConcurrency: 1 });
  expect(claimed?.id).toBe(job.id);
  did = [];
  await turn.createInboundTurnHandler(deps(s))(claimed!, pool, { workerId: WORKER });
}

interface Notice {
  kind: string;
  status: string;
  title: string;
  body: string;
  severity: string;
  ref_kind: string;
  ref_id: string;
}
const notices = async (): Promise<Notice[]> =>
  (
    await pool.query<Notice>(
      `select kind, status, title, body, severity, ref_kind, ref_id from agent_inbox_items
        where organization_id = $1 and kind = 'jev_pedido_de_humano' order by created_at`,
      [ORG],
    )
  ).rows;
const anyNotice = async (): Promise<string[]> =>
  (await pool.query<{ kind: string }>("select kind from agent_inbox_items where organization_id = $1", [ORG])).rows.map(
    (r) => r.kind,
  );
const handedOver = async (number: Number_ = "tool"): Promise<boolean> =>
  (
    await pool.query<{ yes: boolean }>(
      "select coalesce(bot_silenced_until > now(), false) as yes from conversations where organization_id = $1 and id = $2",
      [ORG, NUMBERS[number].conversation],
    )
  ).rows[0]!.yes;
const speak = (locale: string) => pool.query("update organizations set locale = $2 where id = $1", [ORG, locale]);

beforeAll(async () => {
  turn = await import("@/lib/agent-engine/agent/inbound-turn");
  queue = await import("@/lib/agent-engine/queue/queue");
  ({ createFakeRegistry } = await import("@/lib/agent-engine/edge/llm/providers"));
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1,'person-request','Person','Person')
     on conflict (id) do nothing`,
    [ORG],
  );
  for (const [name, n] of Object.entries(NUMBERS)) {
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
       values ($1,$2,$3,'WORKING','\\x00'::bytea) on conflict (id) do nothing`,
      [n.session, ORG, `person-request-${name}`],
    );
    await pool.query(
      `insert into ai_agents (id, organization_id, name, system_prompt, kind)
       values ($1,$2,$3,'Vendemos planos.','mcp_agent') on conflict (id) do nothing`,
      [n.agent, ORG, `Agent ${name}`],
    );
    const { rows } = await pool.query<{ id: string }>(
      `insert into ai_agent_versions (organization_id, agent_id, version_number, system_prompt, provider, model,
                                      channel_session_id, status, published_at, operator_enabled, cases_enabled,
                                      handoff_tool_enabled)
       values ($1,$2,1,'Vendemos planos.','anthropic','claude-person-request',$3,'published',now(),false,$4,$5)
       returning id`,
      [ORG, n.agent, n.session, n.cases, n.tool],
    );
    await pool.query("update ai_agents set published_version_id = $1 where id = $2", [rows[0]!.id, n.agent]);
  }
});

const shippedPlatform = readFileSync("lib/agent-engine/playbooks/platform.md", "utf8");
let previousPlatform: string | null = null;
/** The platform layer an installation has in its database. */
async function platformIs(content: string): Promise<void> {
  await pool.query(
    `with v as (insert into playbook_versions (organization_id, layer, content) values (null,'platform',$1) returning id),
          u as (update playbook_pointers p set version_id = v.id from v where p.organization_id is null and p.layer = 'platform' returning 1)
     insert into playbook_pointers (organization_id, layer, version_id)
     select null, 'platform', v.id from v where not exists (select 1 from u)`,
    [content],
  );
}

beforeAll(async () => {
  const { rows } = await pool.query<{ version_id: string }>(
    "select version_id from playbook_pointers where organization_id is null and layer = 'platform'",
  );
  previousPlatform = rows[0]?.version_id ?? null;
  await platformIs(shippedPlatform);
});

beforeEach(async () => {
  sent = [];
  for (const table of [
    "agent_case_events",
    "agent_cases",
    "jev_observacoes",
    "agent_inbox_items",
    "agent_turn_traces",
    "lead_checkpoints",
    "lead_state",
    "outbound_copies",
    "pacing_ledger",
    "send_ledger",
    "llm_calls",
    "messages",
    "cron_jobs",
    "job_queue",
    "event_log",
    "conversations",
    "contacts",
  ]) {
    await pool.query(`delete from ${table} where organization_id = $1`, [ORG]);
  }
  await speak("pt-BR");
  await pool.query(
    "insert into contacts (id, organization_id, name, phone_number) values ($1,$2,'Customer','+5511900000999')",
    [CONTACT, ORG],
  );
  for (const n of Object.values(NUMBERS)) {
    await pool.query(
      `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
       values ($1,$2,$3,$4,'ai_handling',false)`,
      [n.conversation, ORG, CONTACT, n.session],
    );
  }
});

afterAll(async () => {
  if (previousPlatform !== null) {
    await pool.query(
      "update playbook_pointers set version_id = $1 where organization_id is null and layer = 'platform'",
      [previousPlatform],
    );
  }
  await pool.end();
});

describe.each(CODES)("%s", (locale) => {
  const phrases = LANGUAGES[locale]!;
  beforeEach(() => speak(locale));

  it("a recognised request hands over before the model, with no second notice", async () => {
    await answer(phrases.recognised, { phrases, kind: "recognised" });
    expect(did, "the model must not run").toEqual([]);
    expect(await handedOver()).toBe(true);
    expect(sent, "the customer is told, once").toHaveLength(1);
    expect(await notices()).toEqual([]);
  });

  it("a request the rules miss: the prompt sends the model to the tool, and the conversation is handed over", async () => {
    expect(detectHumanHandoffRequest(phrases.missed), "the phrase must escape the rules").toBe(false);
    await answer(phrases.missed, { phrases, kind: "missed" });
    expect(did).toEqual(["called the tool"]);
    expect(await handedOver()).toBe(true);
    expect(await notices()).toEqual([]);
  });

  it("a promise without a handover: the team is told in the Central and the AI keeps answering", async () => {
    await answer(phrases.missed, { phrases, kind: "missed", promisesAnyway: true });
    expect(did).toEqual(["promised"]);
    expect(await handedOver()).toBe(false);
    expect(sent.length).toBeGreaterThan(0);
    expect(await notices()).toMatchObject([
      { status: "open", severity: "warn", ref_kind: "conversation", ref_id: NUMBERS.tool.conversation },
    ]);
    // Nobody silenced the AI: the next message is answered as usual.
    const before = sent.length;
    await answer(phrases.ordinary[0]!, { phrases: { ...phrases, reply: `${phrases.reply} (2)` }, kind: "ordinary" });
    expect(sent.length).toBe(before + 1);
  });

  it("an agent without the tool promises nothing, and the team is told", async () => {
    await answer(phrases.missed, { phrases, kind: "missed" }, "noTool");
    expect(did).toEqual(["answered"]);
    expect(await handedOver("noTool")).toBe(false);
    expect(await notices()).toMatchObject([{ status: "open", ref_id: NUMBERS.noTool.conversation }]);
  });

  it("a refusal and ordinary conversation open nothing", async () => {
    for (const [i, body] of [phrases.refusal, ...phrases.ordinary].entries()) {
      await answer(body, { phrases: { ...phrases, reply: `${phrases.reply} (${i})` }, kind: i === 0 ? "refusal" : "ordinary" });
      expect(did, body).toEqual(["answered"]);
    }
    expect(sent).toHaveLength(1 + phrases.ordinary.length);
    expect(await handedOver()).toBe(false);
    expect(await anyNotice()).toEqual([]);
  });
});

describe("the notice", () => {
  const phrases = LANGUAGES["pt-BR"]!;
  const waiting: Scenario = { phrases, kind: "missed", promisesAnyway: true };
  const again = (n: number): Scenario => ({ ...waiting, phrases: { ...phrases, reply: `${phrases.reply} (${n})` } });

  it("an installation with the old platform text in its database gets the corrected one", async () => {
    await platformIs(
      shippedPlatform.replace(
        /^- Se a pessoa pedir para falar com um humano[\s\S]*?(?=\n\n)/m,
        "- Se a pessoa pedir para falar com um humano, acolha o pedido de imediato — a\n" +
          "  transferência é feita pelo sistema, você apenas confirma que vai acontecer.",
      ),
    );
    try {
      await answer(phrases.missed, { phrases, kind: "missed" });
      expect(did).toEqual(["called the tool"]);
      expect(await handedOver()).toBe(true);
    } finally {
      await platformIs(shippedPlatform);
    }
  });

  it("the attendant who left the AI answering is told too", async () => {
    await pool.query("insert into auth.users (id, email) values ($1,'owner@person-request.test') on conflict (id) do nothing", [OWNER]);
    await pool.query(
      `update conversations set assigned_to_user_id = $2, assignee_kind = 'user', metadata = '{"ai_com_dono": true}'::jsonb where id = $1`,
      [NUMBERS.tool.conversation, OWNER],
    );
    await answer(phrases.missed, again(1));
    expect(did).toEqual(["promised"]);
    expect(await notices()).toMatchObject([{ status: "open", ref_id: NUMBERS.tool.conversation }]);
  });

  // Until bec2abdc3c the tool refused this call and the team only got a notice. Since then a field of
  // the wrong type is left out and the person is called all the same, so there is nothing to warn
  // about. A handover that really fails is measured in efeitos-do-fim-do-turno.test.ts, "the notice
  // left and the handover failed".
  it("a call with a badly written field hands over all the same, with no second notice", async () => {
    await answer(phrases.missed, { phrases, kind: "missed", callsItWrong: true });
    expect(did).toEqual(["called the tool"]);
    expect(await handedOver()).toBe(true);
    expect(await notices()).toEqual([]);
    expect(await anyNotice()).toEqual(["handoff"]);
  });

  it("is written in the language of the company", async () => {
    const titles = new Set<string>();
    const bodies = new Set<string>();
    for (const locale of ["pt-BR", "pt-PT", "en", "es", "fr"]) {
      await pool.query("delete from agent_inbox_items where organization_id = $1", [ORG]);
      await speak(locale);
      const own = LANGUAGES[locale]!;
      await answer(own.missed, { phrases: { ...own, reply: `${own.reply} ${locale}` }, kind: "missed", promisesAnyway: true });
      const [notice] = await notices();
      titles.add(notice!.title);
      bodies.add(notice!.body);
      // The Central is read by the whole company: what the customer wrote stays in the conversation.
      expect(notice!.body).not.toContain(own.missed);
    }
    expect([titles.size, bodies.size]).toEqual([5, 5]);
  });

  it("is one per conversation, however many times the customer asks", async () => {
    await answer(phrases.missed, again(1));
    await answer(phrases.missed, again(2));
    expect(await notices()).toHaveLength(1);
  });

  it("resolved by somebody, it comes back when the customer asks again", async () => {
    await answer(phrases.missed, again(1));
    await pool.query("update agent_inbox_items set status = 'resolved', resolved_at = now() where organization_id = $1", [ORG]);
    await answer(phrases.ordinary[0]!, { ...again(2), kind: "ordinary", promisesAnyway: false });
    expect(await notices(), "ordinary conversation does not bring it back").toMatchObject([{ status: "resolved" }]);
    await answer(phrases.missed, again(3));
    expect(await notices()).toMatchObject([{ status: "open" }]);
  });

  it("closes by itself when somebody takes the conversation or it is handed over", async () => {
    await answer(phrases.missed, again(1));
    await pool.query("update conversations set bot_silenced_until = 'infinity', last_handoff_at = now() where id = $1", [
      NUMBERS.tool.conversation,
    ]);
    expect(await notices()).toMatchObject([{ status: "resolved" }]);
  });

  it("Jev and the model noticing the same request give one notice, whoever comes first", async () => {
    const jev = `insert into agent_inbox_items (organization_id, kind, severity, title, body, ref_kind, ref_id)
                 values ($1,'jev_pedido_de_humano','warn','Um cliente parece pedir para falar com uma pessoa','x','conversation',$2)`;
    await pool.query(jev, [ORG, NUMBERS.tool.conversation]);
    await answer(phrases.missed, again(1));
    expect(await notices()).toHaveLength(1);
    // The other order: Jev gets the signal it already treats as "this notice exists".
    await expect(pool.query(jev, [ORG, NUMBERS.tool.conversation])).rejects.toMatchObject({ code: "23505" });
  });

  // A case that waits for the customer tells the team to wait too, and rings no bell. A closed one
  // and one of another conversation have nothing to do with this wait.
  it.each([
    ["awaiting_human", "in this conversation", 0],
    ["awaiting_lead", "in this conversation", 1],
    ["resolved", "in this conversation", 1],
    ["awaiting_human", "in another conversation", 1],
  ])("with a case %s %s, the team gets %i notice(s) for a promise with no handover", async (status, where, expected) => {
    const { conversation } = NUMBERS[where === "in this conversation" ? "cases" : "tool"];
    await pool.query(
      `insert into agent_cases (organization_id, conversation_id, status, title, summary, blocker, opened_at)
       values ($1,$2,$3,'Liberar acesso','x','x', now() - interval '9 days')`,
      [ORG, conversation, status],
    );
    await answer(phrases.missed, waiting, "cases");
    expect(sent.length).toBeGreaterThan(0);
    expect(await notices()).toHaveLength(expected);
    expect((await pool.query("select status from agent_cases where organization_id = $1", [ORG])).rows).toEqual([{ status }]);
  });

  it.each([
    ["does not send the field", { intencoes: [], promessas: [], nada_a_declarar: true }],
    ["sends something that is not a yes or a no", { espera_humano: "talvez" }],
  ])("a model that %s closes the turn without a notice", async (_name, closes) => {
    await answer(phrases.missed, { ...waiting, closes });
    expect(sent.length).toBeGreaterThan(0);
    expect((await pool.query("select 1 from lead_checkpoints where organization_id = $1", [ORG])).rowCount).toBe(1);
    expect(await notices()).toEqual([]);
  });

  it("needs neither the switch nor the key of Jev", async () => {
    const { rows } = await pool.query<{ settings: Record<string, unknown> }>("select settings from organizations where id = $1", [ORG]);
    expect(JSON.stringify(rows[0]!.settings)).not.toMatch(/jev/i);
    expect(
      (await pool.query("select 1 from ai_provider_credentials where organization_id = $1", [ORG])).rowCount,
      "no key of any provider",
    ).toBe(0);
    await answer(phrases.missed, waiting);
    expect(await notices()).toHaveLength(1);
    expect((await pool.query("select 1 from jev_observacoes where organization_id = $1", [ORG])).rowCount).toBe(0);
  });
});
