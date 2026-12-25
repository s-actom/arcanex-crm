"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { safeNext } from "@/lib/auth/safe-next";
import { z } from "zod";

import { recoveryCodeWait } from "@/lib/auth/rate-limit";
import { encerrarPushDeTodosOsAparelhos } from "@/lib/notifications/encerrar-push-de-todos-os-aparelhos";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit, hashEmail, isServiceRoleConfigured } from "@/lib/audit";
<<<<<<< HEAD
import { createClient } from "@/lib/supabase/server";
=======
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
import { hashRecoveryCode, normalizeRecoveryCode } from "@/lib/auth/recovery-codes";
import { esquecerDispositivosConfiaveis } from "@/lib/auth/dispositivo-confiavel";
import { AUTH_LIMITS, authRateLimited, liberarBloqueioDeMfa } from "@/lib/auth/rate-limit";
import { zerarTentativasNoServico } from "@/lib/auth/tentativas-no-servico";

export type UseRecoveryCodeResult =
  | { ok: false; error: "invalid_or_used" }
<<<<<<< HEAD
  | { ok: false; error: "rate_limited"; retry_in_seconds: number }
=======
  | { ok: false; error: "rate_limited" }
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
  | { ok: false; error: "service_unavailable" };

const inputSchema = z.object({
  email: z.string().email(),
  code: z.string().regex(/^[A-Z0-9]{8}$/, "Código inválido"),
});

/**
 * Burns a recovery code: marks it used, deletes ALL TOTP factors of the user
 * (so they can re-enroll on next login) and ends every session of the account,
 * then redirects to /login. A wrong code and an unknown e-mail get the same
 * answer; a failure of the database or the account service says so.
 *
 * Security:
 *  - Attempts limited per IP and per submitted email, whether or not the
 *    account exists; every refusal is audited with the email hashed.
 *  - 200ms artificial delay on miss (timing leak protection).
 *  - hashRecoveryCode: the same bytea literal the actions write (see the helper).
 *  - Audit emits with masked code (`AB****YZ`).
 */
export async function useRecoveryCode(
  rawInput: { email: string; code: string },
  next?: string,
): Promise<UseRecoveryCodeResult | void> {
  const hdrs = await headers();
  const requestId = hdrs.get("x-request-id");
  const ip = ipDoCliente(hdrs);
  const userAgent = hdrs.get("user-agent") ?? null;

  const parsed = inputSchema.safeParse({
    email: rawInput.email?.trim().toLowerCase(),
    code: normalizeRecoveryCode(String(rawInput.code ?? "")),
  });
  if (!parsed.success) {
    await delay(200);
    return { ok: false, error: "invalid_or_used" };
  }

  if (!isServiceRoleConfigured()) {
    console.warn(
      "[useRecoveryCode] SUPABASE_SERVICE_ROLE_KEY not configured — recovery flow unavailable",
    );
    return { ok: false, error: "service_unavailable" };
  }

  const { email, code } = parsed.data;
<<<<<<< HEAD
  // Whoever comes from the code challenge already proved the password: they have
  // a budget strangers cannot spend. The identity is the server's, never the form's.
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  const provenUserId = user?.email?.toLowerCase() === email ? user.id : null;
  const wait = await recoveryCodeWait(email, provenUserId);
  if (wait) {
    await audit({
      action: "auth.recovery_code_rate_limited",
      actorUserId: provenUserId,
      metadata: { scope: wait.scope, retry_in_seconds: wait.seconds, email_hash: hashEmail(email) },
=======

  const auditarFalha = (motivo: "invalid_or_used" | "rate_limited") =>
    audit({
      action: "auth.recovery_code_failed",
      metadata: { email_hash: hashEmail(email), reason: motivo },
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
      requestId,
      ip,
      userAgent,
    });
<<<<<<< HEAD
    return { ok: false, error: "rate_limited", retry_in_seconds: wait.seconds };
=======

  if (await authRateLimited("recovery_code", email, AUTH_LIMITS.recovery_code)) {
    await auditarFalha("rate_limited");
    return { ok: false, error: "rate_limited" };
  }

  // 1) Resolve user by email via admin API. Generic error if missing.
  const { data: list, error: listErr } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 200,
  });
  if (listErr) {
    await delay(200);
    return { ok: false, error: "invalid_or_used" };
  }
  const targetUser = list.users.find((u) => u.email?.toLowerCase() === email);
  if (!targetUser) {
    await auditarFalha("invalid_or_used");
    await delay(200);
    return { ok: false, error: "invalid_or_used" };
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
  }
  const admin = createAdminClient();

  // 1) Find the unused codes with this hash, then confirm whose e-mail it is.
  // Never the other way round: listing users is paged, and an account beyond the
  // first page could not use its code.
  const { data: rows, error: rowErr } = await admin
    .from("user_recovery_codes")
    .select("id, user_id")
    .eq("code_hash", hashRecoveryCode(code))
    .is("used_at", null)
<<<<<<< HEAD
    .limit(5);
  if (rowErr) return unavailable("code lookup", rowErr);
  let row: { id: string; user_id: string } | undefined;
  for (const candidate of rows ?? []) {
    const { data, error } = await admin.auth.admin.getUserById(candidate.user_id);
    if (error) return unavailable("account lookup", error);
    if (data?.user?.email?.toLowerCase() === email) {
      row = candidate;
      break;
    }
  }
  if (!row) {
=======
    .limit(1)
    .maybeSingle();

  if (rowErr || !row) {
    await auditarFalha("invalid_or_used");
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
    await delay(200);
    return { ok: false, error: "invalid_or_used" };
  }
  const userId = row.user_id;

  // 2) Burn it. Of two concurrent requests only the one that gets the row back enters.
  const { data: burnt, error: updErr } = await admin
    .from("user_recovery_codes")
    .update({ used_at: new Date().toISOString(), used_ip: ip })
    .eq("id", row.id)
    .is("used_at", null)
    .select("id");
  if (updErr) return unavailable("spending the code", updErr);
  if (burnt?.length !== 1) {
    return { ok: false, error: "invalid_or_used" };
  }

  // 3) End every session, then delete ALL TOTP factors so they re-enroll on next
  // login. Sessions go first: without the factor a password-only session would
  // count as proven. If anything fails the code is given back: a spent code with
  // the factor still in place locks the person out.
  try {
    const { error: endErr } = await admin.rpc("fn_end_user_sessions", { p_user: userId });
    if (endErr) throw endErr;
    // Same companion as "sign out everywhere": a signed-out device gets no alerts. Never throws.
    await encerrarPushDeTodosOsAparelhos(userId, requestId);
    const { data: factors, error: listErr } = await admin.auth.admin.mfa.listFactors({ userId });
    if (listErr) throw listErr;
    for (const f of factors?.factors ?? []) {
      const { error } = await admin.auth.admin.mfa.deleteFactor({ userId, id: f.id });
      if (error) throw error;
    }
<<<<<<< HEAD
=======
    // O banco já não aceita confiança de fator removido; apagar as linhas é
    // para a lista de Segurança não mostrar dispositivo morto quando o fator voltar.
    await esquecerDispositivosConfiaveis(targetUser.id);
    await liberarBloqueioDeMfa(targetUser.id);
    await zerarTentativasNoServico(targetUser.id, "mfa");
>>>>>>> fa64b61faaed1d0b6f39e4a0d5f63aa843ff6079
  } catch (err) {
    console.error("[useRecoveryCode] failed to end sessions or delete factors", err);
    const { error } = await admin.from("user_recovery_codes").update({ used_at: null }).eq("id", row.id);
    if (error) console.error("[useRecoveryCode] could not give the code back", error.message);
    return { ok: false, error: "service_unavailable" };
  }
  // The database no longer accepts trust from a removed factor; deleting the rows
  // keeps the Security list from showing dead devices once the factor returns.
  try {
    await esquecerDispositivosConfiaveis(userId);
  } catch (err) {
    console.error("[useRecoveryCode] failed to forget trusted devices", err);
  }
  await invalidarUsuario(userId);

  // 4) Audit (masked).
  await audit({
    action: "auth.recovery_code_used",
    actorUserId: userId,
    metadata: {
      masked_code: `${code.slice(0, 2)}****${code.slice(-2)}`,
      next: next ?? null,
    },
    requestId,
    ip,
    userAgent,
  });

  // 5) Redirect to /login fresh — user logs in normally and re-enrolls MFA.
  const params = new URLSearchParams({ recovery_used: "1" });
  // Sanitiza aqui também: este `next` volta para /login e de lá alimenta o
  // redirect de signInWithPassword — carregar destino externo por este caminho
  // daria na mesma coisa, só com um salto a mais.
  const destino = safeNext(next, "");
  if (destino) params.set("next", destino);
  redirect(`/login?${params.toString()}`);
}

function unavailable(step: string, error: { message: string }): UseRecoveryCodeResult {
  console.error(`[useRecoveryCode] ${step} failed`, error.message);
  return { ok: false, error: "service_unavailable" };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
