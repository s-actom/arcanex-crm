import type pg from "pg";

import { temDestinoProprio } from "@/lib/agent-engine/edge/llm/providers";

/**
 * Exclui a credencial, salvo se um ponto com destino próprio a usa: a FK do
 * ponto é `on delete set null`, e nulo quer dizer "chave automática", ou seja,
 * OUTRA chave da empresa passaria a ir para aquele endereço.
 *
 * Conferir e excluir são uma transação só. A trava na credencial segura quem
 * esteja a apontar um ponto para ela, e a trava no ponto espera quem lhe esteja
 * a mudar o endereço. Quem chega depois da exclusão leva `23503` da FK.
 *
 * Devolve os pontos que impediram; lista vazia = excluída.
 */
export async function excluirCredencial(pool: pg.Pool, organizationId: string, id: string): Promise<string[]> {
  const db = await pool.connect();
  let falha: Error | undefined;
  try {
    await db.query("begin");
    await db.query(
      "select 1 from public.ai_provider_credentials where id = $1 and organization_id = $2 for update",
      [id, organizationId],
    );
    const { rows } = await db.query<{ purpose: string; provider: string; base_url: string | null }>(
      `select purpose, provider, base_url from public.ai_purpose_bindings
        where credential_id = $1 and organization_id = $2 for update`,
      [id, organizationId],
    );
    const impedem = rows.filter((p) => temDestinoProprio(p.provider, p.base_url)).map((p) => p.purpose);
    if (impedem.length === 0) {
      await db.query("delete from public.ai_provider_credentials where id = $1 and organization_id = $2", [
        id,
        organizationId,
      ]);
    }
    await db.query("commit");
    return impedem;
  } catch (erro) {
    // Marcado ANTES do rollback: se ele também falhar, o cliente sai do pool.
    falha = erro instanceof Error ? erro : new Error(String(erro));
    await db.query("rollback").catch(() => undefined);
    throw falha;
  } finally {
    db.release(falha);
  }
}
