import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { APAGAR, FILTRAR, MANTIDAS, TRATADA_NA_9804 } from "./lgpd-colunas-decisoes";
import { CONTATO, ORG, colunasLigadas, residuo, semear, tratarFila } from "./lgpd-colunas-semeadura";

/**
 * EVERY TEXT OR JSON COLUMN THAT CAN HOLD A PERSON HAS A WRITTEN DECISION.
 *
 * The list of columns comes from the catalogue, so a new column (or table) fails
 * here until someone decides whether erasing a person empties it. The decision is
 * proven by behaviour: a person is seeded into every such column, erased, and the
 * database is scanned.
 */

describe("LGPD: column inventory", () => {
  it("every linked text or json column is classified, and no entry is stale", () => {
    const todas = colunasLigadas();
    const decididas = [...APAGAR, ...FILTRAR, ...TRATADA_NA_9804, ...MANTIDAS];
    expect(todas.filter((c) => !decididas.includes(c)), "unclassified: decide erase or keep").toEqual([]);
    expect(decididas.filter((c) => !todas.includes(c)), "stale entry").toEqual([]);
    expect(new Set(decididas).size).toBe(decididas.length);
  });
});

/** Columns that still hold the seeded person and were supposed to be emptied. */
const sobra = () => residuo().filter((c) => APAGAR.includes(c));

describe("LGPD: erasing reaches every column marked to be erased", () => {
  let antes: string[] = [];
  beforeAll(() => {
    semear();
    antes = residuo();
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG}','${CONTATO}',null);`);
    tratarFila();
  }, 600_000);

  it("control: the person was in those columns before", () => {
    expect(antes.length).toBeGreaterThan(300);
    for (const c of ["crm_leads.lost_reason", "crm_tasks.title", "calendar_appointments.participant_name"]) {
      expect(antes).toContain(c);
    }
  });

  it("nothing marked to be erased still holds them", () => {
    expect(sobra()).toEqual([]);
  });

  it("running it again changes nothing and does not fail", () => {
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG}','${CONTATO}',null);`);
    tratarFila();
    expect(sobra()).toEqual([]);
  });
});
