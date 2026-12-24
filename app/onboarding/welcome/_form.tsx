"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";

import { acceptWelcome } from "@/app/actions/onboarding/acceptWelcome";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { CheckboxField } from "@/components/ui/checkbox";
import { OnboardingActions } from "../_components/OnboardingActions";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FUSO_PADRAO, FUSOS_DO_ONBOARDING } from "@/lib/tempo/fusos";
import { fusoDoNavegador } from "@/lib/tempo/fuso-do-navegador";

export function WelcomeForm({
  defaultOrgName,
  orgId,
  timezone: companyTimezone = FUSO_PADRAO,
  regionUndecided = true,
}: {
  defaultOrgName: string;
  orgId: string;
  /** `organizations.timezone`: what this step shows and writes back. */
  timezone?: string;
  /** Nobody has chosen the company's region: the browser may replace the factory value. */
  regionUndecided?: boolean;
}) {
  const t = useT();
  const [displayName, setDisplayName] = useState(defaultOrgName);
  const [oQueFaz, setOQueFaz] = useState("");
  const [timezone, setTimezone] = useState(companyTimezone);
  /** Offered besides the list, also after picking another: the company's zone and the browser's. */
  const [extraZones, setExtraZones] = useState([companyTimezone]);
  const suggest = (zone: string) => {
    setTimezone(zone);
    setExtraZones((zones) => (zones.includes(zone) ? zones : [...zones, zone]));
  };

  // The company's zone, except while it is still the factory São Paulo that nobody chose: then
  // the browser's. In an effect because the server does not know the browser's zone.
  useEffect(() => {
    const doNavegador = fusoDoNavegador();
    // Read once, after hydration, of a value only the browser has.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (regionUndecided && companyTimezone === FUSO_PADRAO && doNavegador) suggest(doNavegador);
  }, [companyTimezone, regionUndecided]);
  const options = [
    ...FUSOS_DO_ONBOARDING,
    ...extraZones
      .filter((zone) => !FUSOS_DO_ONBOARDING.some((f) => f.id === zone))
      .map((zone) => ({ id: zone, cidade: zone })),
  ];
  const [accepted, setAccepted] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="space-y-6"
      // Not `action`: React resets the form after it, and the select would go back to its first zone.
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        if (!accepted) {
          toast.error(t("Aceite os termos para continuar."));
          return;
        }
        startTransition(async () => {
          const res = await acceptWelcome(formData);
          if (res && !res.ok) {
            if (res.error === "region_in_use") {
              suggest(res.timezone);
              toast.error(
                t(
                  "A empresa já trabalha com preços ou com uma região escolhida, por isso o fuso ficou como estava. Mude-o em Configurações › Empresa.",
                ),
              );
              return;
            }
            toast.error(
              res.error === "organization_changed"
                ? t("A empresa ativa mudou. Recarregue a página antes de continuar.")
                : `Falha: ${res.error}`,
            );
          }
        });
      }}
    >
      <div className="space-y-5 rounded-lg border bg-surface p-6">
      <Field
        label={t("Como se chama o seu negócio?")}
        description={t(
            "É o nome que aparece para o seu time e nos relatórios. Pode ser clínica, loja, escritório — o que for seu.",
          )}
      >
        <Input
          id="display_name"
          name="display_name"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          minLength={2}
          maxLength={120}
          required
        />
      </Field>

      {/*
        A pergunta que faltava no produto inteiro. Sem ela, o funcionário nasce
        se apresentando como atendente de uma "loja online" — era o que os três
        modelos de prompt diziam — e o quadro de clientes nasce com as colunas
        de e-commerce que o gatilho semeia. Os dois defeitos têm a mesma origem:
        uma instalação que nunca pergunta em que ramo entrou.
      */}
      <Field
        label={t("O que vocês fazem?")}
        description={t(
            "Uma linha basta. É com isso que seu funcionário aprende com quem ele está falando — e que a gente monta o quadro de clientes do seu jeito.",
          )}
      >
        <Input
          id="o_que_faz"
          name="o_que_faz"
          value={oQueFaz}
          onChange={(e) => setOQueFaz(e.target.value)}
          maxLength={280}
          placeholder={t("Ex.: clínica odontológica, ou venda de roupa fitness pelo WhatsApp")}
        />
      </Field>

      <div>
        <Field
          id="timezone"
          label={t("Onde você atende")}
          description={t("Decide o horário em que seu funcionário pode falar com clientes.")}
        >
          {(controle) => (
          <Select value={timezone} onValueChange={setTimezone}>
            <SelectTrigger {...controle}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {t(f.cidade)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          )}
        </Field>
        <input type="hidden" name="timezone" value={timezone} />
        {/* A org para a qual ESTA aba foi aberta. No submit, o server action
            resolve por ela (validada como membership), não pela org ativa do
            momento — que outra aba pode ter trocado. */}
        <input type="hidden" name="organization_id" value={orgId} />
      </div>

      <CheckboxField
        checked={accepted}
        onChange={(e) => setAccepted(e.target.checked)}
        required
        label={
          <>
          {t("Li e aceito os")}{" "}
          <a className="underline" href="/legal/terms" target="_blank" rel="noreferrer">
            {t("Termos de Uso")}
          </a>{" "}
          {t("e a")}{" "}
          <a className="underline" href="/legal/privacy" target="_blank" rel="noreferrer">
            {t("Política de Privacidade")}
          </a>
          .
        </>
        }
      />
      </div>

      <OnboardingActions>
        <Button type="submit" disabled={pending || !accepted}>
          {pending ? t("Salvando...") : t("Continuar")}
        </Button>
      </OnboardingActions>
    </form>
  );
}
