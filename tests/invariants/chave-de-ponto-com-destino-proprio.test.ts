/**
 * Excluir a chave de um ponto com destino próprio, contra o Postgres real.
 *
 * A FK do ponto é `on delete set null`, e nulo é "chave automática": OUTRA chave
 * da empresa passaria a ir para aquele endereço. A conferência e a exclusão são
 * uma transação só, e é a disputa com quem está a gravar o ponto que só o banco prova.
 */
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { excluirCredencial } from "@/lib/ai/credenciais/excluir";

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

const ORG = "d1320000-0000-4000-8000-00000000000a";
const OUTRA_ORG = "d1320000-0000-4000-8000-00000000000b";
const CHAVE = "d1320000-0000-4000-8000-0000000000c1";
const OUTRA_CHAVE = "d1320000-0000-4000-8000-0000000000c2";
const PROPRIO = "https://gw.exemplo/v1";

const GRAVAR_PONTO = `
  insert into public.ai_purpose_bindings (organization_id, purpose, provider, credential_id, model_id, base_url)
  values ($1, 'checkpoint', 'openai', $2, 'm', $3)
  on conflict (organization_id, purpose) do update
    set credential_id = excluded.credential_id, base_url = excluded.base_url`;

const existe = async () =>
  (await pool.query("select 1 from public.ai_provider_credentials where id = $1", [CHAVE])).rowCount === 1;
const ponto = async () =>
  (await pool.query("select credential_id, base_url from public.ai_purpose_bindings where organization_id = $1", [ORG]))
    .rows[0];

/** Espera até a exclusão ficar mesmo parada numa trava, e não só "ainda não chegou lá". */
async function atePararNaTrava(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rowCount } = await pool.query(
      `select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and query ilike '%for update%'`,
    );
    if (rowCount) return;
    await new Promise((ok) => setTimeout(ok, 25));
  }
  throw new Error("a exclusão não esperou por quem estava a gravar o ponto");
}

beforeEach(async () => {
  await pool.query("delete from public.ai_purpose_bindings where organization_id = $1", [ORG]);
  await pool.query("delete from public.ai_provider_credentials where organization_id = $1", [ORG]);
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, 'inv-chave-ponto', 'Invariante', 'Invariante') on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into public.ai_provider_credentials
       (id, organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active, validated_at)
     select v.id::uuid, $1, 'openai', v.rotulo, '\\x00', '\\x00', '\\x00', '1234', true, now()
       from (values ($2, 'uma'), ($3, 'outra')) as v(id, rotulo)`,
    [ORG, CHAVE, OUTRA_CHAVE],
  );
});

describe("excluir a chave de um ponto de IA", () => {
  it("com destino próprio: não exclui e diz qual ponto", async () => {
    await pool.query(GRAVAR_PONTO, [ORG, CHAVE, PROPRIO]);
    expect(await excluirCredencial(pool, ORG, CHAVE)).toEqual(["checkpoint"]);
    expect(await existe()).toBe(true);
    expect(await ponto()).toEqual({ credential_id: CHAVE, base_url: PROPRIO });
  });

  it("sem destino próprio: exclui, e o ponto volta ao automático (controle)", async () => {
    await pool.query(GRAVAR_PONTO, [ORG, CHAVE, null]);
    expect(await excluirCredencial(pool, ORG, CHAVE)).toEqual([]);
    expect(await existe()).toBe(false);
    expect(await ponto()).toEqual({ credential_id: null, base_url: null });
  });

  it("outra organização não exclui a chave", async () => {
    await excluirCredencial(pool, OUTRA_ORG, CHAVE);
    expect(await existe()).toBe(true);
  });

  it.each([
    ["o ponto passa a usar a chave", OUTRA_CHAVE],
    ["o ponto que já usa a chave ganha endereço próprio", CHAVE],
  ])("gravação a meio — %s: a exclusão espera e recusa", async (_caso, chaveAntes) => {
    await pool.query(GRAVAR_PONTO, [ORG, chaveAntes, null]);
    const quemGrava = await pool.connect();
    try {
      await quemGrava.query("begin");
      await quemGrava.query(GRAVAR_PONTO, [ORG, CHAVE, PROPRIO]);
      const exclusao = excluirCredencial(pool, ORG, CHAVE);
      await atePararNaTrava();
      await quemGrava.query("commit");
      expect(await exclusao).toEqual(["checkpoint"]);
    } finally {
      quemGrava.release();
    }
    expect(await existe()).toBe(true);
    expect(await ponto()).toEqual({ credential_id: CHAVE, base_url: PROPRIO });
  });

  it("quem grava depois da exclusão leva a recusa da FK, e não uma chave automática", async () => {
    await excluirCredencial(pool, ORG, CHAVE);
    await expect(pool.query(GRAVAR_PONTO, [ORG, CHAVE, PROPRIO])).rejects.toMatchObject({ code: "23503" });
  });
});
