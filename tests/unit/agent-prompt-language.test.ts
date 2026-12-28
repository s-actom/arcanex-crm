import { readdirSync, readFileSync } from "node:fs";
import { asSchema, tool } from "ai";
import type pg from "pg";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  blocosNoIdioma,
  diretivaDeIdioma,
  ferramentasNoIdioma,
} from "@/lib/agent-engine/agent/idioma-do-turno";
import { AGENT_TOOL_DEFS, aplicaAChaveDeAssuntoJuridico } from "@/lib/agent-engine/agent/inbound-turn";
import { CAMPO_AINDA_FALTA_RESPONDER } from "@/lib/agent-engine/agent/turno-mudo";
import { descreverMateriais } from "@/lib/agent-engine/agent/materiais-da-empresa";
import { FERRAMENTA_EXTERNA } from "@/lib/mcp/servidor-externo/leitura-remota";
import { loadPlaybook } from "@/lib/agent-engine/agent/playbook";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMAS } from "@/lib/i18n/idiomas";
import { OFERECA_A_EQUIPE } from "@/lib/ai/prompts/oferecer-a-equipe";

// What reaches the model, per organization language: the platform layer stored in the database
// (the seeded file), the language directive, other system blocks and the tool descriptions.

const SEEDED = readFileSync("lib/agent-engine/playbooks/platform.md", "utf8");
const OWNER_TEXT = "Vendemos o arquivo Equipe Falcão. Chame o contato pelo nome.";

const db = (platform: string) =>
  ({ query: async () => ({ rows: [{ layer: "platform", version_id: "v1", content: platform }] }) }) as unknown as pg.Pool;

async function systemFor(idioma: (typeof IDIOMAS)[number], platform = SEEDED) {
  const { prompt } = await loadPlaybook(db(platform), "org", { agentLayer: OWNER_TEXT, idioma });
  return blocosNoIdioma([prompt, diretivaDeIdioma(idioma)], idioma).join("\n\n");
}

const EXPECTED: Record<string, [RegExp, RegExp]> = {
  // platform layer, directive
  "pt-BR": [/sempre em\nportuguês do Brasil/, /atende em português \(Brasil\)/],
  "pt-PT": [/por omissão em\nportuguês europeu/, /atende em português \(Portugal\)/],
  en: [/por omissão em\ninglês/, /English/],
  es: [/por omissão em\nespanhol/, /español/],
  fr: [/por omissão em\nfrancês/, /français/],
  nl: [/por omissão em\nneerlandês/, /Deze organisatie biedt klantenservice in het Nederlands/],
};

describe.each([...IDIOMAS])("system prompt for %s", (idioma) => {
  it("names the organization language and keeps what the owner wrote", async () => {
    const system = await systemFor(idioma);
    const [platform, directive] = EXPECTED[idioma]!;
    expect(system).toMatch(platform);
    expect(system).toMatch(directive);
    expect(system).toContain(OWNER_TEXT);
    if (idioma !== "pt-BR") expect(system).not.toMatch(/portugu[êe]s do brasil/i);
  });
});

describe("platform layer", () => {
  it("pt-BR gets the stored text byte for byte", async () => {
    expect(await systemFor("pt-BR")).toContain(`=== playbook:platform ===\n${SEEDED}`);
  });

  it("pt-PT reads European vocabulary", async () => {
    const platform = (await systemFor("pt-PT")).split("=== playbook:tenant ===")[0]!;
    expect(platform).toContain("palavras-passe");
    expect(platform).not.toMatch(/\bsenhas\b|\bequipe\b/);
  });

  it("a layer the owner rewrote keeps its own wording about language", async () => {
    const edited = "# Regras\nResponda sempre em alemão.";
    expect(await systemFor("en", edited)).toContain(edited);
  });
});

/** Model-facing literals written in the turn itself that still use Brazilian vocabulary. */
function brazilianDescriptions(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const literal = (n: ts.Node): string | null => {
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isParenthesizedExpression(n)) return literal(n.expression);
    if (!ts.isBinaryExpression(n)) return null;
    const [a, b] = [literal(n.left), literal(n.right)];
    return a === null || b === null ? null : a + b;
  };
  const found: string[] = [];
  const walk = (n: ts.Node) => {
    let node: ts.Node | undefined;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "describe")
      node = n.arguments[0];
    else if (ts.isPropertyAssignment(n) && n.name.getText() === "description") node = n.initializer;
    const text = node ? literal(node) : null;
    if (text && BRAZILIAN.test(text)) found.push(text);
    ts.forEachChild(n, walk);
  };
  walk(source);
  return found;
}

const BRAZILIAN =
  /(?<!\p{L})(contat[oa]s?|equipes?|senhas?|arquivos?|registr(?:o|os|ar|ei|ad[oa]s?)|salv(?:ar|a|o))(?!\p{L})/iu;

describe("tool descriptions built at run time, in pt-PT", () => {
  const BRAZILIAN_LEFT = /(?<!\p{L})(você|equipe|registr\p{L}*|cadastr\p{L}*|aviso padrão)(?!\p{L})/iu;
  const inPtPt = (name: string, description: string) =>
    ferramentasNoIdioma({ [name]: tool({ description, inputSchema: z.object({}) }) }, "pt-PT")[name]!
      .description as string;

  it.each([true, false])("handoff description, legal=%s", (legal) => {
    const tools: Record<string, unknown> = {
      request_human_handoff: tool({ description: "x", inputSchema: z.object({}) }),
    };
    aplicaAChaveDeAssuntoJuridico(tools, legal);
    const source = (tools.request_human_handoff as { description: string }).description;
    const got = inPtPt("request_human_handoff", source);
    expect(got).toContain("ATENDENTE HUMANO");
    expect(got).toContain("equipa");
    expect(got).not.toMatch(BRAZILIAN_LEFT);
  });

  it.each([[[]], [[{ id: "m1", nome: "Tabela", quandoEnviar: "se pedirem preço", mime: "application/pdf", type: "document" }]]])(
    "send description with the company's materials %#",
    (materials) => {
      const got = inPtPt(
        "send_message",
        AGENT_TOOL_DEFS.send_message.description + descreverMateriais(materials as never),
      );
      expect(got).not.toMatch(BRAZILIAN_LEFT);
      expect(got).toContain(materials.length ? "como FICHEIRO" : "material registado");
      if (materials.length) expect(got).toContain("- m1 — Tabela");
    },
  );
});

describe("who tells the customer that a person will answer", () => {
  const field = (idioma: (typeof IDIOMAS)[number]) => {
    const send = { ...AGENT_TOOL_DEFS.send_message, inputSchema: AGENT_TOOL_DEFS.send_message.inputSchema.extend(CAMPO_AINDA_FALTA_RESPONDER) };
    return asSchema(ferramentasNoIdioma({ send_message: tool(send) }, idioma).send_message!.inputSchema);
  };

  it.each([...IDIOMAS])("%s: the system does, in the tool, in the send field and in the platform layer", async (idioma) => {
    const handoff = ferramentasNoIdioma({ request_human_handoff: tool(AGENT_TOOL_DEFS.request_human_handoff) }, idioma).request_human_handoff!;
    const json = (await field(idioma).jsonSchema) as { required: string[]; properties: Record<string, { description: string }> };
    const send = json.properties.ainda_falta_responder!.description;
    expect(handoff.description).toContain("o sistema avisa o lead");
    expect(handoff.description).toContain("NÃO mande o aviso em send_message");
    const notice = ((await asSchema(handoff.inputSchema).jsonSchema) as typeof json).properties.aviso_ao_cliente!.description;
    expect(notice).toContain("na língua em que o cliente escreve");
    if (idioma === "pt-PT") expect(notice).not.toMatch(BRAZILIAN);
    expect(send).toContain("não mande mensagem: chame a ferramenta, e o sistema avisa o cliente");
    expect(await systemFor(idioma)).toContain("não anuncie a passagem: chame\n  `request_human_handoff`");
    expect(json.required).toContain("ainda_falta_responder");
    if (idioma === "pt-PT") expect(send).not.toMatch(BRAZILIAN);
  });

  it("no text the model reads asks it to tell the customer itself", () => {
    const files = [
      "lib/agent-engine/agent/inbound-turn.ts",
      "lib/agent-engine/agent/turno-mudo.ts",
      "lib/external-db/receitas/destino-do-interesse.ts",
      "lib/external-db/receitas/destino-pela-referencia.ts",
      "lib/external-db/receitas/item-da-referencia.ts",
    ];
    for (const file of files)
      expect(readFileSync(file, "utf8"), file).not.toMatch(/AVISE O LEAD ANTES|diga " \+\s*"ao cliente que a equipe|diga ao cliente que a equipe/);
  });
});

// Without an answer the customer is asked first. A promise to check needs a person to keep it, and
// calling one takes the AI out of the conversation, once for each item missing from the catalogue.
describe("no text the model reads asks for a promise that nobody keeps", () => {
  const PROMISE = new RegExp(
    [
      // «say that you, or the team, will check»
      /(?<!n[ãa]o |nunca |n[ãa]o me )\b(diga|avise|informe|responda)\b[^.;"“«]{0,110}\b(vai|vou|vão)\s+(confirmar|verificar|conferir|checar|passar (para|à|o seu|a conversa)|chamar|retornar|voltar|terminar)\b/,
      // «say that the team checks»: the same promise in the present tense
      /(?<!n[ãa]o |nunca |n[ãa]o me )\b(diga|avise|informe|responda)\b[^.;"“«]{0,110}\b(equip[ea]|time|algu[ée]m|atendente|respons[áa]vel)\b[^.;,"“«]{0,30}\b(confirma|envia|manda|confere|verifica|responde|retorna|resolve|termina|finaliza|cuida|liga)\b/,
      /(?<!n[ãa]o\s|nunca )\b(diga|avise|informe|responda)[^.;]{0,20}["“«]?vou (pedir|passar|chamar|encaminhar|confirmar|verificar)/,
      /pe[çc]a (mais )?um (instante|momento)/,
      /\bsay (that )?(you(['’]ll| will)|someone|somebody|the team)[^.;"“«]{0,30} (check|confirm|pass|come back|send)s?\b/,
      /\bdites que (vous allez|quelqu['’]un|l['’][ée]quipe)[^.;"“«]{0,30} (v[ée]rifie|confirme|transme|envoie)/,
      /\bd[ií] que (lo )?(vas a|alguien|el equipo)[^.;"“«]{0,30} ?(verifica|confirma|pasa|env[íi]a)/,
    ].map((r) => r.source).join("|"), "i");
  // A booking that waits for the team is already in its hands, and so is a case it was called for.
  const TEAM_HAS_IT = /(separou|reservou) o hor[áa]rio|hor[áa]rio foi separado|A equipe já foi acionada|o pedido ficou registrado/;

  it("catches the texts it was written for, and not their denials", () => {
    for (const bad of [
      "diga que vai confirmar com a equipe", "diga que o time vai confirmar", "diga apenas que alguém vai conferir",
      "Diga que vai passar para a equipe confirmar", "diga que vai verificar", "say you will check", "di que vas a verificar",
      "dites que vous allez vérifier", "avise que alguém da equipe confirma", "diga que a equipe envia em seguida",
      "Avise que a equipe vai terminar esta etapa", "say that someone from the team confirms it", "di que alguien del equipo lo confirma",
      "dites que quelqu'un de l'équipe confirme", 'Diga "Vou pedir para a equipe finalizar"', "diga que alguém da equipa confirma",
    ])
      expect(bad).toMatch(PROMISE);
    for (const good of ["NÃO diga que vai chamar alguém", "pergunte se ele quer que alguém da equipe confirme", OFERECA_A_EQUIPE]) expect(good).not.toMatch(PROMISE);
  });

  it("in the engine, the tools, the external data recipes and the translations", () => {
    // The voice agent has its own turn, and its own texts.
    const files = ["lib", "app"].flatMap((root) =>
      readdirSync(root, { recursive: true, encoding: "utf8" }).map((file) => `${root}/${file}`),
    ).filter((file) => /\.(ts|tsx|md|json)$/.test(file) && !/\.test\.tsx?$/.test(file));
    expect(files.length).toBeGreaterThan(1000);
    const found = files.flatMap((file) => {
      const text = readFileSync(file, "utf8")
        .replace(/^\s*(\*|\/\/|\/\*).*$/gm, "") // comments
        .replace(/["'`]\s*\+\s*["'`]/g, ""); // a sentence is written over several lines
      return [...text.matchAll(new RegExp(PROMISE, "gi"))]
        .filter((m) => !TEAM_HAS_IT.test(text.slice(Math.max(0, m.index - 40), m.index) + m[0]))
        .map((m) => `${file}: ${m[0]}`);
    });
    expect(found).toEqual([]);
  });

  it("in the playbooks that the product installs, as they are now", () => {
    const seeded = [...readFileSync("supabase/baseline.sql", "utf8").matchAll(/values\s*\(\s*null,\s*'([a-z_]+)',[\s\S]*?\$body\$([\s\S]*?)\$body\$/g)];
    // The last body of each name is the one in use.
    const inUse = new Map(seeded.map((m) => [m[1]!, m[2]!.replace(/\s+/g, " ")]));
    expect([...inUse.keys()]).toContain("agendamento");
    expect([...inUse].filter(([, body]) => PROMISE.test(body) || /te retorno|vou confirmar/i.test(body)).map(([name]) => name)).toEqual([]);
  });
});

describe("text written by third parties", () => {
  const schema = z.object({ q: z.string().describe("Pedidos") });
  const only = (name: string, t: object, idioma: "pt-PT" | "es") =>
    ferramentasNoIdioma({ [name]: t } as Record<string, object>, idioma)[name];

  it.each(["pt-PT", "es"] as const)("an external tool reaches the model untouched (%s)", (idioma) => {
    const external = { ...tool({ description: "Pedidos", inputSchema: schema }), [FERRAMENTA_EXTERNA]: true };
    expect(only("shop__orders", external, idioma)).toBe(external);
  });

  it("only the send tool is matched line by line", () => {
    const other = tool({ description: "Lista de registos:\nPedidos", inputSchema: z.object({}) });
    expect((only("crm_other", other, "pt-PT") as { description: string }).description).toBe(
      "Lista de registos:\nPedidos",
    );
  });
});

describe("tool descriptions in pt-PT", () => {
  const texts = brazilianDescriptions("lib/agent-engine/agent/inbound-turn.ts");

  it("every one written in the turn has a European Portuguese entry", () => {
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((s) => BRAZILIAN.test(traduzir(s, "pt-PT")))).toEqual([]);
  });

  const build = () => ({
    hand: tool({
      description: texts[0]!,
      inputSchema: z.object({ motivo_codigo: z.string().describe(texts[1]!) }),
    }),
  });

  it("translates the tool sentences composed outside a description property", () => {
    const source = readFileSync("lib/agent-engine/agent/materiais-da-empresa.ts", "utf8");
    expect(source).toContain("não há material cadastrado");
    const suffix =
      "Materiais da empresa disponíveis para envio nesta conversa: NENHUM. " +
      "Não use `material_id` — não há material cadastrado para este agente neste canal.";
    const got = ferramentasNoIdioma(
      { send: tool({ description: `Envia.\n\n${suffix}`, inputSchema: z.object({}) }) },
      "pt-PT",
    ).send!;
    expect(got.description).toContain("material registado");
  });

  it("reaches the parameters too, and keeps field names and validation", async () => {
    const got = ferramentasNoIdioma(build(), "pt-PT").hand!;
    const schema = asSchema(got.inputSchema);
    const json = (await schema.jsonSchema) as { properties: { motivo_codigo: { description: string } } };
    expect(got.description).toBe(traduzir(texts[0]!, "pt-PT"));
    expect(json.properties.motivo_codigo.description).toBe(traduzir(texts[1]!, "pt-PT"));
    expect((await schema.validate!({ motivo_codigo: 1 })).success).toBe(false);
  });

  it("pt-BR is untouched", () => {
    const tools = build();
    expect(ferramentasNoIdioma(tools, "pt-BR").hand!.inputSchema).toBe(tools.hand.inputSchema);
  });
});
