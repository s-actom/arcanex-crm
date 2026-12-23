import { readFileSync } from "node:fs";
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
    expect(handoff.description).toMatch(/NÃO escreva o aviso/);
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
