import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A text of the model reaches the customer by two roads: `send_message`, and the notice that
 * `request_human_handoff` sends before the conversation goes to a person. A discount refused on the
 * first went out on the second, because each road listed its own guards. Now they come from one place,
 * and this is what keeps it so when somebody adds the next one.
 */
const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const turn = parse("lib/agent-engine/agent/inbound-turn.ts");
const notice = parse("lib/agent-engine/agent/aviso-de-escalacao.ts");
const chain = parse("lib/agent-engine/guardrails/before-send.ts");

function find<T extends ts.Node>(root: ts.Node, is: (n: ts.Node) => n is T): T[] {
  const found: T[] = [];
  const visit = (n: ts.Node): void => {
    if (is(n)) found.push(n);
    ts.forEachChild(n, visit);
  };
  visit(root);
  return found;
}
const named = (root: ts.Node, name: string) =>
  find(root, (n): n is ts.VariableDeclaration => ts.isVariableDeclaration(n) && n.name.getText() === name)[0]!.initializer!;
const objects = (root: ts.Node) => find(root, ts.isObjectLiteralExpression);
/** The keys of an object literal, with those of the literals spread into it. */
const keys = (object: ts.ObjectLiteralExpression): string[] =>
  object.properties.flatMap((p) => (ts.isSpreadAssignment(p) ? topObjects(p.expression).flatMap(keys) : [p.name!.getText()]));
const topObjects = (e: ts.Node): ts.ObjectLiteralExpression[] =>
  ts.isObjectLiteralExpression(e) ? [e]
  : ts.isParenthesizedExpression(e) ? topObjects(e.expression)
  : ts.isConditionalExpression(e) ? [...topObjects(e.whenTrue), ...topObjects(e.whenFalse)]
  : [];

const args = find(chain, ts.isInterfaceDeclaration).find((i) => i.name.text === "RunBeforeSendArgs")!.members.map((m) => m.name!.getText());
const aboutTheSend = find(
  find(notice, ts.isTypeAliasDeclaration).find((t) => t.name.text === "ArgumentosDoEnvio")!, ts.isStringLiteral,
).map((l) => l.text);
const guards = args.filter((a) => !aboutTheSend.includes(a)).sort();

describe("the notice of a handover and send_message have the same guards", () => {
  it("the lists are read", () => {
    expect(args.length).toBeGreaterThan(30);
    expect(aboutTheSend.filter((a) => !args.includes(a))).toEqual([]);
    expect(guards).toEqual(expect.arrayContaining(["lastroComercial", "classifyPromiseSemantic", "followup", "enforceClinicalClaim"]));
  });

  it("one place builds them all", () => {
    expect(keys(objects(named(turn, "travasDoCorpoDoModelo"))[0]!).sort()).toEqual(guards);
  });

  it("send_message takes them from there and adds none of its own", () => {
    const own = objects(named(turn, "beforeSendArgs"))[0]!;
    expect(own.getText()).toContain("...(await travasDoCorpoDoModelo(body))");
    expect(keys(own).filter((k) => !aboutTheSend.includes(k) || k === "gates")).toEqual([]);
  });

  it("the notice takes them from there too, and changes only the reply limit", () => {
    const guardsOfTheNotice = objects(named(turn, "avisar")).flatMap((o) => o.properties)
      .find((p) => p.name?.getText() === "travas") as ts.PropertyAssignment;
    expect(guardsOfTheNotice.getText()).toContain("...(await travasDoCorpoDoModelo(texto))");
    expect(keys(guardsOfTheNotice.initializer as ts.ObjectLiteralExpression)).toEqual(["tetoDeRespostas"]);
    // Spread after what the notice says of its own text, so nothing there switches one off.
    const call = notice.getFullText();
    expect(call.indexOf("? opts.corpo.travas")).toBeGreaterThan(call.indexOf("enforceCommercialRestriction: false,"));
  });

  it("what is checked before the chain is checked for both", () => {
    const text = turn.getFullText();
    expect(text).toContain("recusaDoCorpoDoModelo(body)");
    expect(text).toContain("recusaDoCorpoDoModelo(escrito)");
    // What was held back goes with it, and never went through them when it only lacked its declaration.
    expect(text).toContain("recusaDoCorpoDoModelo(corpoRetido)");
    for (const check of ["semConteudoVisivel(body)", "claimsCurrentInboundIsEmpty(body", "contemAssuntoComercialNaSaida(body)"])
      expect(named(turn, "recusaDoCorpoDoModelo").getText()).toContain(check);
  });
});
