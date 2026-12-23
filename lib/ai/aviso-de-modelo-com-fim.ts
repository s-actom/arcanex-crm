/**
 * Sixty days before the provider switches off a model the phone calls use, the organization is told
 * in Central, once per model. Without it the replacement would arrive on the day, unannounced.
 */
import type pg from "pg";

import { traduzir } from "@/lib/i18n/dicionario";
import { preencher, type Idioma } from "@/lib/i18n/idioma-do-aviso";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { fimAnunciado, substitutoDoModelo } from "./modelos-com-fim";

const ANTECEDENCIA_EM_DIAS = 60;
const PADRAO_DE_VOZ = "gpt-realtime-2.1";

export async function avisarModelosDeVozComFim(pool: pg.Pool, agora: Date = new Date()): Promise<void> {
  // Organizations that take calls, with every voice model their agents name; `whisper-1`
  // transcribes every call.
  const { rows } = await pool.query<{ organization_id: string; locale: string | null; modelo: string }>(
    `select distinct p.organization_id, o.locale, m.modelo
       from phone_numbers p
       join organizations o on o.id = p.organization_id
      cross join lateral (
        select 'whisper-1' as modelo
        union
        select coalesce(a.config->>'voice_model', $1) from ai_agents a
         where a.organization_id = p.organization_id
      ) m
      where p.is_active`,
    [PADRAO_DE_VOZ],
  );
  const limite = new Date(agora.getTime() + ANTECEDENCIA_EM_DIAS * 86_400_000).toISOString().slice(0, 10);
  for (const r of rows) {
    const fim = fimAnunciado(r.modelo);
    if (!fim || fim > limite) continue;
    const idioma = normalizarIdioma(r.locale) as Idioma;
    await pool.query(
      `insert into agent_inbox_items (organization_id, kind, severity, title, body)
       select $1, 'other', 'warn', $2, $3
        where not exists (select 1 from agent_inbox_items where organization_id = $1 and title = $2)`,
      [
        r.organization_id,
        preencher(traduzir("A voz usa o modelo {modelo}, que o fornecedor desliga em {data}", idioma), {
          modelo: r.modelo,
          data: fim,
        }),
        preencher(
          traduzir(
            "A partir dessa data as chamadas passam a usar {substituto}. Confirme o modelo em IA, Agentes, aba Voz, e faça uma chamada de teste.",
            idioma,
          ),
          { substituto: substitutoDoModelo(r.modelo)! },
        ),
      ],
    );
  }
}
