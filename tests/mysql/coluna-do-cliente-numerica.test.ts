/**
 * How a real MySQL compares the text parameters of the customer filter with the
 * column type, and what the forms allowed for that type reach.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fecharTodosOsPoolsMysql, obterPoolMysql } from "@/lib/external-db/dialetos/mysql/conexao";
import { lerTabelaMysql } from "@/lib/external-db/dialetos/mysql/leitura";
import { formasDoNumeroNaColuna } from "@/lib/external-db/formas-do-numero";

import { apagarBanco, conectarComoRoot, conexaoDe, novoBanco, type Root } from "./ajudante";

let root: Root;
let banco: string;

beforeAll(async () => {
  root = await conectarComoRoot();
  banco = await novoBanco(root, "chave");
  await root.query(`create table \`${banco}\`.pedidos (id int primary key, numero bigint, texto varchar(20))`);
  await root.query(`insert into \`${banco}\`.pedidos values (1, 34912345678, '34912345678')`);
});

afterAll(async () => {
  await fecharTodosOsPoolsMysql();
  await apagarBanco(root, banco);
  await root.end().catch(() => undefined);
});

async function ids(coluna: "numero" | "texto", valor: string[]) {
  const r = await lerTabelaMysql(
    obterPoolMysql(conexaoDe(banco)),
    banco,
    { schema: banco, tabela: "pedidos", colunas: ["id"], filtros: [{ coluna, operador: "in", valor }], limite: 10, offset: 0 },
    new Set(["id", "numero", "texto"]),
  );
  return r.linhas.map((l) => l.id);
}

describe("customer filter against real MySQL column types", () => {
  it("a numeric column reads `+digits` as the digits", async () => {
    expect(await ids("numero", ["+34912345678"])).toEqual([1]);
    expect(await ids("texto", ["+34912345678"])).toEqual([]);
  });

  it("the forms allowed for a numeric column reach only an allowed number", async () => {
    expect(formasDoNumeroNaColuna("+34912345678", "BR", "bigint")).toEqual([]);
    expect(await ids("numero", formasDoNumeroNaColuna("+34912345678", "ES", "bigint"))).toEqual([1]);
  });
});
