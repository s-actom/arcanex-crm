/**
 * A lista de exclusão da OPERAÇÃO — "não mande campanha para este número".
 *
 * ═══ Por que não é opt-out ═══
 *
 * Opt-out é do TITULAR: ele pediu para parar, e `contacts.is_blocked` responde
 * por isso no produto inteiro — o agente também para. A exclusão aqui é uma
 * decisão de quem opera ("este número é do contador", "este é um concorrente",
 * "este cliente a gente fala por telefone"), e ela não pode virar bloqueio
 * geral: se a pessoa escrever, o atendimento responde normalmente.
 *
 * Por isso são duas listas, e não uma com um campo a mais. Juntá-las faria a
 * decisão operacional silenciar o atendimento — o oposto do que quem excluiu
 * quis dizer.
 *
 * ═══ Por que hash ═══
 *
 * Dedup e consulta funcionam igual com hash, e uma lista de "não mandar" não
 * precisa ser mais um lugar onde telefone de gente mora. O que fica legível são
 * os últimos dígitos, o suficiente para a pessoa reconhecer o que ela mesma
 * cadastrou.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { lerPaginado, lerPaginadoEmLotes } from "@/lib/supabase/pagina";

/**
 * O hash do endereço. Normaliza antes: o que entra pela tela pode vir com
 * espaço, traço e parêntese, e `+55 (48) 99999-0000` tem de casar com
 * `+5548999990000` — senão a exclusão existe e não pega.
 *
 * O mesmo cálculo está documentado no comentário da coluna (migration 0376):
 * mudar um lado sem o outro faz a lista parar de casar, em silêncio.
 */
export function hashDoEndereco(bruto: string): string {
  const normalizado = normalizarEndereco(bruto);
  return createHash("sha256").update(normalizado, "utf8").digest("hex");
}

/** Só dígitos, com o `+` na frente — a mesma forma de `contacts.phone_number`. */
export function normalizarEndereco(bruto: string): string {
  const digitos = (bruto ?? "").replace(/\D/g, "");
  return digitos === "" ? "" : `+${digitos}`;
}

/** Os últimos dígitos, para a tela. Nunca o número inteiro. */
export function finalDoEndereco(bruto: string): string {
  const n = normalizarEndereco(bruto);
  return n.length <= 4 ? n : n.slice(-4);
}

/** Um endereço só vira exclusão se for telefone de verdade. */
export function enderecoValido(bruto: string): boolean {
  return /^\+\d{8,15}$/.test(normalizarEndereco(bruto));
}

// 200 pages of 1000: past this the read is refused, never silently cut.
const PAGINAS_DA_LISTA = 200;

/** The whole suppression list of the organization. PostgREST cuts one answer at 1000 rows. */
async function listaDeExclusao(
  admin: SupabaseClient,
  organizationId: string,
): Promise<Array<{ contact_id: string | null; recipient_address_hash: string }>> {
  const { linhas, erro, truncado } = await lerPaginado<{
    contact_id: string | null;
    recipient_address_hash: string;
  }>(
    (de, ate, contar) =>
      admin
        .from("campaign_suppressions")
        .select("contact_id, recipient_address_hash", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .order("id")
        .range(de, ate),
    PAGINAS_DA_LISTA,
  );
  if (erro || truncado) throw new Error(`exclusões: leitura — ${erro ?? "lista incompleta"}`);
  return linhas;
}

/**
 * Os hashes excluídos da organização.
 *
 * Devolve `Set` porque quem chama é a classificação da audiência, que pergunta
 * uma vez por lista e consulta por contato — e uma consulta por contato numa
 * lista de 500 seriam 500 idas ao banco.
 */
export async function hashesExcluidos(
  admin: SupabaseClient,
  organizationId: string,
): Promise<Set<string>> {
  const lista = await listaDeExclusao(admin, organizationId);
  return new Set(lista.map((l) => l.recipient_address_hash));
}

/**
 * Which of these contacts are excluded through anything that is theirs, whatever their
 * current number: a suppression linked to the contact, or one for the number of a record
 * merged into it, or for one of its extra numbers. The current number is the caller's check.
 */
export async function contatosExcluidos(
  admin: SupabaseClient,
  organizationId: string,
  contactIds: readonly string[],
): Promise<Set<string>> {
  const excluidos = new Set<string>();
  if (contactIds.length === 0) return excluidos;
  const linhas = await listaDeExclusao(admin, organizationId);
  if (linhas.length === 0) return excluidos;

  const hashes = new Set(linhas.map((l) => l.recipient_address_hash));
  const ligados = new Set(linhas.map((l) => l.contact_id));
  for (const id of contactIds) if (ligados.has(id)) excluidos.add(id);

  const conferir = (dono: string | null, telefone: string | null) => {
    if (dono && telefone && hashes.has(hashDoEndereco(telefone))) excluidos.add(dono);
  };
  const absorvidos = await lerPaginadoEmLotes<{ is_merged_into: string | null; phone_number: string | null }>(
    contactIds,
    (lote, de, ate, contar) =>
      admin
        .from("contacts")
        .select("is_merged_into, phone_number", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("is_merged_into", lote)
        .order("id")
        .range(de, ate),
  );
  if (absorvidos.erro || absorvidos.truncado) {
    throw new Error(`exclusões: fichas juntadas — ${absorvidos.erro ?? "lista incompleta"}`);
  }
  for (const c of absorvidos.linhas) conferir(c.is_merged_into, c.phone_number);
  const extras = await lerPaginadoEmLotes<{ contact_id: string; phone_number: string | null }>(
    contactIds,
    (lote, de, ate, contar) =>
      admin
        .from("contact_phones")
        .select("contact_id, phone_number", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("contact_id", lote)
        .order("id")
        .range(de, ate),
  );
  if (extras.erro || extras.truncado) {
    throw new Error(`exclusões: telefones extras — ${extras.erro ?? "lista incompleta"}`);
  }
  for (const t of extras.linhas) conferir(t.contact_id, t.phone_number);
  return excluidos;
}
