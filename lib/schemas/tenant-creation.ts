import { configuracaoAgenciaSchema } from "@/lib/agencias/configuracao";
import { z } from "zod";
import { IDIOMAS } from "@/lib/i18n/idiomas";
import { paisesOferecidos } from "@/lib/legal/perfil-do-pais";
import { MOEDAS_SERVIDAS } from "@/lib/money";
import { interfaceSettingsSchema, interfaceTemDestino } from "@/lib/navigation/interface";
import { FUSOS_OFERECIDOS } from "@/lib/tempo/fusos";

/** Mesmo vocabulário no formulário e no limite HTTP. */
export const tenantCreationFields = {
  agencia: configuracaoAgenciaSchema.optional(),
  display_name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9-]+$/, "Apenas letras minúsculas, números e hífens"),
  legal_name: z.string().max(255).optional(),
  cnpj: z.string().max(18).optional(),
  plan: z.enum(["standard", "pro", "enterprise"]),
  /** Spec da cobrança §9: com a chave `cobranca` ligada, o plano de cobrança (ausente = isenta). */
  plano_id: z.string().uuid().optional(),
  owner_interface_settings: interfaceSettingsSchema.optional(),
  owner_email: z.string().trim().email(),
  /** Language of the new organization; absent = the server resolves it like sign-up does. */
  locale: z.enum(IDIOMAS as [string, ...string[]]).optional(),
  // Optional: the route infers them like sign-up does. Only values the settings screen can show.
  timezone: z.enum(FUSOS_OFERECIDOS.map((f) => f.codigo) as [string, ...string[]]).optional(),
  currency: z.enum(MOEDAS_SERVIDAS as unknown as [string, ...string[]]).optional(),
  country: z.enum(paisesOferecidos().map((p) => p.codigo) as [string, ...string[]]).optional(),
  /** What the browser reports: only a hint for the sign-up rule, so any string is accepted. */
  browser_timezone: z.string().max(64).optional().catch(undefined),
};
export const createTenantSchema = z
  .object({ ...tenantCreationFields, plan: tenantCreationFields.plan.default("standard") })
  .refine(
    (v) => !v.owner_interface_settings || interfaceTemDestino(v.owner_interface_settings, "admin"),
    { message: "Selecione ao menos uma área de trabalho.", path: ["owner_interface_settings"] },
  );
