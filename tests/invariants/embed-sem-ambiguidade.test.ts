import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * Every literal embed of the app must name exactly one relationship.
 *
 * PostgREST answers PGRST201 (or PGRST200) and the caller often drops the error:
 * the screen is just empty. The generated types cannot tell this: a junction
 * table counts as a second relationship only when its primary key holds both
 * foreign keys, and the types carry no primary keys. So the catalog is asked.
 * shortcut: selects built at runtime and views are not checked.
 */

type Fk = { nome: string; de: string; para: string; cols: string[] };
type Catalogo = {
  tabelas: Record<string, string[]>;
  views: string[];
  fks: Fk[];
  pks: Record<string, string[]>;
};

const CATALOGO = `
with rel as (
  select c.oid, c.relname, c.relkind from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')),
col as (select a.attrelid, a.attnum, a.attname from pg_attribute a where a.attnum > 0 and not a.attisdropped)
select json_build_object(
  'tabelas', (select json_object_agg(r.relname, (select json_agg(col.attname) from col where col.attrelid = r.oid)) from rel r where r.relkind in ('r','p')),
  'views', (select coalesce(json_agg(relname), '[]') from rel where relkind in ('v','m')),
  'fks', (select json_agg(json_build_object('nome', k.conname, 'de', a.relname, 'para', b.relname,
            'cols', (select json_agg(col.attname) from col where col.attrelid = a.oid and col.attnum = any(k.conkey))))
            from pg_constraint k join rel a on a.oid = k.conrelid join rel b on b.oid = k.confrelid where k.contype = 'f'),
  'pks', (select json_object_agg(a.relname, (select json_agg(col.attname) from col where col.attrelid = a.oid and col.attnum = any(k.conkey)))
            from pg_constraint k join rel a on a.oid = k.conrelid where k.contype = 'p'));`;

type Consulta = { tabela: string; select: string; onde: string };

function arquivos(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : arquivos(p);
    return /\.tsx?$/.test(e.name) && !/\.(test|spec)\./.test(e.name) ? [p] : [];
  });
}

/** `.from("t")....select("...")` with literal (or same-file constant) strings. */
function consultas(arquivo: string): Consulta[] {
  const fonte = ts.createSourceFile(arquivo, readFileSync(arquivo, "utf8"), ts.ScriptTarget.Latest, true);
  const consts = new Map<string, ts.Expression>();
  const texto = (n: ts.Node | undefined): string | null => {
    if (!n) return null;
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return texto(n.expression);
    if (ts.isIdentifier(n)) return texto(consts.get(n.text));
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = texto(n.left);
      const b = texto(n.right);
      return a === null || b === null ? null : a + b;
    }
    if (ts.isTemplateExpression(n)) {
      let s = n.head.text;
      for (const parte of n.templateSpans) {
        const v = texto(parte.expression);
        if (v === null) return null;
        s += v + parte.literal.text;
      }
      return s;
    }
    return null;
  };
  const tabelaDe = (n: ts.Node): string | null => {
    if (ts.isPropertyAccessExpression(n)) return tabelaDe(n.expression);
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return null;
    return n.expression.name.text === "from" ? texto(n.arguments[0]) : tabelaDe(n.expression.expression);
  };
  const achadas: Consulta[] = [];
  const anotar = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) consts.set(n.name.text, n.initializer);
    ts.forEachChild(n, anotar);
  };
  const visitar = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "select") {
      const tabela = tabelaDe(n.expression.expression);
      const select = texto(n.arguments[0]);
      if (tabela && select?.includes("(")) {
        const linha = fonte.getLineAndCharacterOfPosition(n.expression.name.getStart()).line + 1;
        achadas.push({ tabela, select: select.replace(/\s+/g, ""), onde: `${arquivo}:${linha}` });
      }
    }
    ts.forEachChild(n, visitar);
  };
  anotar(fonte);
  visitar(fonte);
  return achadas;
}

function itens(select: string): string[] {
  const saida: string[] = [];
  let nivel = 0;
  let atual = "";
  for (const c of select) {
    if (c === "(") nivel++;
    if (c === ")") nivel--;
    if (c === "," && nivel === 0) {
      saida.push(atual);
      atual = "";
    } else atual += c;
  }
  return [...saida, atual];
}

function problemas(cat: Catalogo, base: string, select: string): string[] {
  return itens(select).flatMap((item) => {
    const m = /^(?:\.\.\.)?(?:\w+:)?(\w+)((?:!\w+)*)\((.*)\)$/.exec(item);
    if (!m) return [];
    const [, alvo, marcas, dentro] = m as unknown as [string, string, string, string];
    const dica = marcas.split("!").find((h) => h && h !== "inner" && h !== "left");
    // A module table that is not installed, or a view, is out of reach here.
    if (!cat.tabelas[base] || cat.views.includes(alvo)) return [];

    if (cat.tabelas[alvo]) {
      if (alvo === base) return [];
      const diretas = cat.fks
        .filter((f) => (f.de === base && f.para === alvo) || (f.de === alvo && f.para === base))
        .map((f) => [f.nome, ...f.cols]);
      const pontes = Object.entries(cat.pks).flatMap(([ponte, pk]) => {
        const lado = (t: string) => cat.fks.filter((f) => f.de === ponte && f.para === t && f.cols.every((c) => pk.includes(c)));
        return lado(base).flatMap((a) =>
          lado(alvo).filter((b) => b.nome !== a.nome).map(() => [ponte]),
        );
      });
      const nomes = [...diretas, ...pontes].filter((r) => !dica || r.includes(dica));
      const erro = nomes.length === 1 ? [] : [`${base} -> ${item.split("(")[0]}: ${nomes.length} (${nomes.map((r) => r[0]).join(", ")})`];
      return [...erro, ...problemas(cat, alvo, dentro)];
    }

    if (!cat.tabelas[base].includes(alvo)) return [];
    const porColuna = cat.fks.filter((f) => f.de === base && f.cols.length === 1 && f.cols[0] === alvo);
    if (porColuna.length !== 1) return [`${base} -> ${item.split("(")[0]}: column with ${porColuna.length} foreign keys of its own`];
    return problemas(cat, porColuna[0]!.para, dentro);
  });
}

describe("PostgREST embeds in the app", () => {
  const cat = () => JSON.parse(sql(CATALOGO)) as Catalogo;

  it("the rule sees a junction table and a named foreign key", () => {
    const c = cat();
    expect(problemas(c, "channel_sessions", "id,organizations!inner(display_name)")).toHaveLength(1);
    expect(problemas(c, "channel_sessions", "organizations!channel_sessions_organization_id_fkey!inner(display_name)")).toEqual([]);
  });

  it("each literal embed resolves to exactly one relationship", () => {
    const c = cat();
    const todas = ["app", "lib", "workers", "components", "hooks"].flatMap((d) => arquivos(d).flatMap(consultas));
    expect(todas.length, "the reader found no embeds").toBeGreaterThan(80);
    expect(todas.flatMap((q) => problemas(c, q.tabela, q.select).map((p) => `${q.onde} ${p}`))).toEqual([]);
  });
});
