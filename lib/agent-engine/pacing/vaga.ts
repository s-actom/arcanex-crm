/**
 * The number's daily slot over `pg`: the worker's side of `fn_reservar_envio`. One function,
 * one count, for every sender; `checkDailyLimit` and `criarPacingDoCanal` call it over RPC.
 */
import type { Queryable } from '../queue/queue';

/** The slot id; `null` = the cap is full; `undefined` = the database answered nothing. */
export async function reservarVaga(
  db: Queryable,
  e: {
    organizationId: string;
    channelSessionId: string;
    desde: Date;
    teto: number;
    quantas?: number;
    lote?: string;
    soAbordagem?: boolean;
  },
): Promise<string | null | undefined> {
  const { rows } = await db.query<{ vaga: string | null }>(
    'select fn_reservar_envio($1, $2, $3, $4, $5, $6, $7) as vaga',
    [e.organizationId, e.channelSessionId, e.desde, e.teto, e.quantas ?? 1, e.lote ?? null, e.soAbordagem ?? false],
  );
  return rows[0]?.vaga;
}

export async function devolverVaga(db: Queryable, organizationId: string, id: string): Promise<void> {
  await db.query('delete from pacing_ledger where organization_id = $1 and id = $2', [organizationId, id]);
}

/** Gives back positions `de`..`ate` (1-based) of a lot. */
export async function devolverLote(
  db: Queryable,
  organizationId: string,
  lote: string,
  de: number,
  ate: number,
): Promise<void> {
  if (ate < de) return;
  await db.query(
    `delete from pacing_ledger where organization_id = $1
       and id in (select md5($2::text || ':' || n)::uuid from generate_series($3::int, $4::int) n)`,
    [organizationId, lote, de, ate],
  );
}

/** A taken position becomes the record of the send, at the instant it left. */
export async function confirmarNoLote(
  db: Queryable,
  organizationId: string,
  lote: string,
  posicao: number,
  quando: Date,
): Promise<void> {
  await db.query(
    "update pacing_ledger set sent_at = $3 where organization_id = $1 and id = md5($2::text || ':' || $4::int)::uuid",
    [organizationId, lote, quando, posicao],
  );
}
