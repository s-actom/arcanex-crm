/**
 * The refusals `sendTurnMessage` (lib/agent-engine/edge/crm/send-message.ts)
 * applies before anything reaches the channel, run against the real database. A
 * fake channel that accepts everything hides a send the real one would refuse.
 */
import type pg from 'pg';

import { parseServiceBoundary } from '@/lib/atendimento/fronteira';
import {
  regraDaFronteiraDoJob,
  requireCurrentAutonomousTurn,
  requireCurrentServiceBoundary,
} from '@/lib/atendimento/fronteira-server';
import type { JobClaim } from '@/lib/agent-engine/queue/claim';

export interface EnvioDoTurno {
  tenantId: string;
  leadId: string;
  jobId: string;
  jobClaim?: JobClaim;
}

export async function recusasDoEnvio(db: pg.Pool, envio: EnvioDoTurno): Promise<void> {
  const { rows } = await db.query(
    'select payload,kind from job_queue where id=$1 and organization_id=$2 and contact_id=$3',
    [envio.jobId, envio.tenantId, envio.leadId],
  );
  const job = rows[0] as { payload: Record<string, unknown>; kind: string } | undefined;
  await requireCurrentServiceBoundary(
    db,
    parseServiceBoundary(job?.payload.service_boundary),
    regraDaFronteiraDoJob(job?.kind ?? ''),
  );
  if (!job) return;
  await requireCurrentAutonomousTurn(db, {
    id: envio.jobId,
    organization_id: envio.tenantId,
    contact_id: envio.leadId,
    kind: job.kind as never,
    locked_by: envio.jobClaim?.worker_id ?? null,
    claim_acquired_at: envio.jobClaim?.acquired_at,
  });
}
