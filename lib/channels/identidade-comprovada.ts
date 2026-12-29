/**
 * The phone number the customer of this turn has PROVEN to hold, or `null`.
 *
 * The only place that decides it. The contact record alone proves nothing: the
 * number is the one the channel marked on the LAST inbound message of the
 * conversation; a LID alone identifies nobody.
 *
 * The reply must reach the same person: WAHA sends to the record's `wa_lid` before
 * the phone. With a `wa_lid`, it has to be the LID of that message (the record's
 * phone, typed by hand, is neither proof nor conflict); without one, and on every
 * other channel, the record's phone has to be the proven number.
 *
 * A LID and a number that any message the organization received ties elsewhere give no
 * identity, and neither does WAHA naming another number for the LID. WAHA having
 * no answer changes nothing.
 *
 * A record with extra phones has no identity: the reply follows the last message
 * received and the history is shared between those phones.
 */
import {
  CHAVE_DO_LID_COMPROVADO,
  CHAVE_DO_REMETENTE_COMPROVADO,
  lerLidComprovado,
  lerRemetenteComprovado,
} from "@/lib/channels/remetente-comprovado";
import { phoneLookupVariants, samePhone } from "@/lib/channels/phone-variants";
import { logger } from "@/lib/logger";
import type { McpContext } from "@/lib/mcp/types";
import { getWahaClient } from "@/lib/waha/client";

export const VALIDADE_DA_IDENTIDADE_MS = 24 * 60 * 60 * 1000;
/** A customer is waiting for the answer. */
const TETO_DA_TRADUCAO_MS = 5_000;

type ContextoDaIdentidade = Pick<McpContext, "supabase" | "organizationId" | "contatoDoTurno" | "conversaDaIdentidade">;

/** For the operator. The reason only: never a number, a LID or a message. */
function semResposta(ctx: ContextoDaIdentidade, motivo: "erro_de_base" | "excecao"): null {
  logger.warn("[external-db.identidade] sem identificador do cliente", {
    motivo,
    organizationId: ctx.organizationId,
  });
  return null;
}

type Sessao = { provider: string; waha_session_name: string | null };

/** The session that received the message; `null` when it cannot be read. */
async function sessaoDaMensagem(ctx: ContextoDaIdentidade, sessaoId: string | null): Promise<Sessao | null> {
  if (!sessaoId) return null;
  const sessao = await ctx.supabase
    .from("channel_sessions")
    .select("provider, waha_session_name")
    .eq("organization_id", ctx.organizationId)
    .eq("id", sessaoId)
    .maybeSingle();
  return sessao.error ? semResposta(ctx, "erro_de_base") : sessao.data;
}

/** `true` when any message the organization received ties this number or this LID elsewhere. */
async function parVistoDeOutroModo(
  ctx: ContextoDaIdentidade,
  numero: string,
  lid: string,
): Promise<boolean> {
  const variantes = phoneLookupVariants(numero);
  const porNumero = `metadata->>${CHAVE_DO_REMETENTE_COMPROVADO}`;
  const porLid = `metadata->>${CHAVE_DO_LID_COMPROVADO}`;
  const mensagens = () =>
    ctx.supabase
      .from("messages")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("direction", "inbound");
  // A row missing either mark matches neither read: NULL is never different.
  const leituras = await Promise.all([
    mensagens().in(porNumero, variantes).neq(porLid, lid).limit(1),
    mensagens()
      .eq(porLid, lid)
      .not(porNumero, "in", `(${variantes.map((v) => `"${v}"`).join(",")})`)
      .limit(1),
  ]);
  if (leituras.some((l) => l.error)) {
    semResposta(ctx, "erro_de_base");
    return true;
  }
  return leituras.some((l) => l.data?.length !== 0);
}

/** `true` only when WAHA names another number; no answer is not a contradiction. */
async function wahaDizOutroNumero(sessao: Sessao, lid: string, numero: string): Promise<boolean> {
  if (!sessao.waha_session_name) return false;
  const waha = getWahaClient({ tetoMs: TETO_DA_TRADUCAO_MS });
  const outro = await waha?.resolvePhoneForLid(sessao.waha_session_name, lid);
  return Boolean(outro) && !samePhone(outro!, numero);
}

export async function telefoneComprovado(ctx: ContextoDaIdentidade): Promise<string | null> {
  const { supabase, organizationId, contatoDoTurno, conversaDaIdentidade } = ctx;
  if (!contatoDoTurno || !conversaDaIdentidade) return null;
  try {
    // Arrival order: `created_at` is stamped by this server.
    const mensagem = await supabase
      .from("messages")
      .select("contact_id, metadata, sent_at, created_at, channel_session_id")
      .eq("organization_id", organizationId)
      .eq("conversation_id", conversaDaIdentidade)
      .eq("direction", "inbound")
      .neq("type", "reaction")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (mensagem.error) return semResposta(ctx, "erro_de_base");
    if (mensagem.data?.contact_id !== contatoDoTurno) return null;
    const lid = lerLidComprovado(mensagem.data.metadata);
    const numero = lerRemetenteComprovado(mensagem.data.metadata);
    const desde = Math.min(Date.parse(mensagem.data.sent_at), Date.parse(mensagem.data.created_at));
    // A date that does not parse gives NaN, which fails the comparison.
    if (!numero || !(Date.now() - desde < VALIDADE_DA_IDENTIDADE_MS)) return null;

    const conversa = await supabase
      .from("conversations")
      .select("contact_id, is_group")
      .eq("organization_id", organizationId)
      .eq("id", conversaDaIdentidade)
      .maybeSingle();
    if (conversa.error) return semResposta(ctx, "erro_de_base");
    if (conversa.data?.contact_id !== contatoDoTurno || conversa.data.is_group !== false) return null;

    const ficha = await supabase
      .from("contacts")
      .select("phone_number, wa_lid")
      .eq("organization_id", organizationId)
      .eq("id", contatoDoTurno)
      .maybeSingle();
    if (ficha.error) return semResposta(ctx, "erro_de_base");
    if (!ficha.data) return null;
    const { phone_number: principal, wa_lid: lidDaFicha } = ficha.data;
    const extras = await supabase
      .from("contact_phones")
      .select("phone_number")
      .eq("organization_id", organizationId)
      .eq("contact_id", contatoDoTurno)
      .limit(1);
    if (extras.error) return semResposta(ctx, "erro_de_base");
    if (extras.data?.length !== 0) return null;
    const sessao =
      lid || lidDaFicha ? await sessaoDaMensagem(ctx, mensagem.data.channel_session_id) : null;
    if ((lid || lidDaFicha) && !sessao) return null;
    // Only WAHA marks a LID.
    if (lid && sessao?.provider !== "waha") return null;
    if (lidDaFicha && sessao?.provider === "waha") {
      if (lidDaFicha !== lid) return null;
    } else if (!principal || !samePhone(numero, principal)) {
      return null;
    }
    if (lid && sessao) {
      if (await parVistoDeOutroModo(ctx, numero, lid)) return null;
      if (await wahaDizOutroNumero(sessao, lid, numero)) return null;
    }
    return numero;
  } catch {
    return semResposta(ctx, "excecao");
  }
}
