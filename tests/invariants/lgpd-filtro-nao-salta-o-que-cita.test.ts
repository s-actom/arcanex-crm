/**
 * `fn_lgpd_sem_identificadores` leaves a document that cannot cite the person untouched, to stay inside the 8 s of
 * the anonymise button. That shortcut must never skip something the full walk would clean: same function, without it.
 */
import { beforeAll, expect, it } from "vitest";

import { sql } from "./gov-helpers";

beforeAll(() => {
  sql(`do $do$ begin
    execute replace(replace(pg_get_functiondef('public.fn_lgpd_sem_identificadores(jsonb,text[])'::regprocedure),
      'fn_lgpd_sem_identificadores', 'inv_sem_filtro'), 'when not exists', 'when false and not exists');
  end $do$;`);
});

const limpa = (funcao: string, doc: unknown, agulhas: string[]) => {
  const q = (v: string) => `'${v.replaceAll("'", "''")}'`;
  return sql(`select public.${funcao}(${q(JSON.stringify(doc))}::jsonb, array[${agulhas.map(q).join(",")}]::text[])::text`).trim();
};

it.each<[string, unknown, string]>([
  ["accented name", { nota: "entregar a JOSÉ ÁVILA hoje" }, "josé ávila"],
  ["accented single word", { nome: "  Conceição " }, "conceição"],
  ["name with double space", { nota: "para Rita  Moura" }, "rita  moura"],
  ["name with quotes", { nota: 'para Zé "Tó" Silva' }, 'zé "tó" silva'],
  ["name with a backslash", { nota: "para Ana\\Rita Sousa" }, "ana\\rita sousa"],
  ["upper-case e-mail", { nota: "RITA.Moura@Invariant.TEST" }, "rita.moura@invariant.test"],
  ["e-mail as a key", { "rita.moura@invariant.test": 1, fica: 2 }, "rita.moura@invariant.test"],
  ["phone split by punctuation", { nota: "ligar (11) 98765-4321." }, "5511987654321"],
  ["phone with country code", { nota: "+55 11 9 8765 4321" }, "5511987654321"],
  ["phone as a number", { fone: 5511987654321 }, "5511987654321"],
  ["phone as a key, nested", { a: [{ "11987654321": "x" }] }, "5511987654321"],
  ["nine-digit phone", { nota: "912 345 678" }, "351912345678"],
])("%s: cleaned exactly as without the shortcut", (_forma, doc, agulha) => {
  const semFiltro = limpa("inv_sem_filtro", doc, [agulha]);
  expect(semFiltro).not.toBe(limpa("inv_sem_filtro", doc, []));
  expect(limpa("fn_lgpd_sem_identificadores", doc, [agulha])).toBe(semFiltro);
});
