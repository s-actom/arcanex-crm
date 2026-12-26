"use client";
/**
 * Contratos de honorários — o modelo de cobrança do caso.
 *
 * Módulo opcional (ADR-0002): antes de instalado, toda leitura devolve 409
 * `module_not_installed`. A tela não trata isso como erro genérico — mostra o
 * mesmo texto que a rota manda (quem resolve é o administrador da instalação,
 * em Configurações da instalação › Módulos, não quem está nesta tela).
 */
import { useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";

import { Paginacao } from "@/components/ui/paginacao";
import { Button } from "@/components/ui/button";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { LeituraDoValor } from "@/components/feedback/LeituraDoValor";
import { useMoedaDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import type { Idioma } from "@/lib/i18n/idiomas";
import { lerCampoDeMoeda } from "@/lib/leads/campo-de-moeda";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { MOEDA_PADRAO, formatCents } from "@/lib/money";

import { Parcelas } from "./_parcelas";

type Modelo = "fixo" | "exito" | "misto";

/** A typed percentage up to 100; `null` when it cannot be read or is out of range. */
function lerPercentual(texto: string): number | null {
  if (!/^\d+([.,]\d+)?$/.test(texto.trim())) return null;
  const valor = Number(texto.trim().replace(",", "."));
  return valor <= 100 ? valor : null;
}

export type Contrato = {
  id: string;
  lead_id: string | null;
  modelo: Modelo;
  valor_fixo_cents: number | null;
  percentual_exito: number | null;
  repasse_advogado_pct: number | null;
  created_at: string;
};

function rotuloDoModelo(modelo: Modelo, t: (s: string) => string): string {
  if (modelo === "fixo") return t("Fixo");
  if (modelo === "exito") return t("Êxito");
  return t("Misto");
}

function resumoDoValor(c: Contrato, t: (s: string) => string, moeda: string, idioma: Idioma): string {
  const partes: string[] = [];
  if (c.valor_fixo_cents != null) partes.push(formatCents(c.valor_fixo_cents, moeda, idioma));
  if (c.percentual_exito != null) partes.push(`${c.percentual_exito}% ${t("de êxito")}`);
  return partes.join(" + ") || "—";
}

export function Honorarios({ podeGerenciar }: { podeGerenciar: boolean }) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const idioma = useIdioma();
  const moeda = useMoedaDaOrgAtiva() ?? MOEDA_PADRAO;
  const qc = useQueryClient();
  const [selecionado, setSelecionado] = useState<string | null>(null);

  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  // A chave começa por ["honorarios", "contratos"]: a invalidação do criar a alcança.
  const contratos = useQuery({
    queryKey: ["honorarios", "contratos", pagina, tamanho],
    queryFn: async () =>
      await apiClient.get<{ data: Contrato[]; meta?: { total: number; total_pages: number } }>(
        `/api/v1/honorarios/contratos?page=${pagina}&per_page=${tamanho}`,
      ),
    retry: false,
    placeholderData: (anterior) => anterior,
  });
  const lista = contratos.data?.data ?? [];
  const meta = contratos.data?.meta;
  if (meta && pagina > meta.total_pages) setPagina(meta.total_pages);

  const criar = useMutation({
    mutationFn: (corpo: Record<string, unknown>) =>
      apiClient.post<{ data: Contrato }>("/api/v1/honorarios/contratos", corpo),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["honorarios", "contratos"] });
      setSelecionado(res.data.id);
    },
    onError: showApiError,
  });

  const naoInstalado =
    contratos.error instanceof ApiError && contratos.error.code === "module_not_installed";

  if (naoInstalado) {
    return (
      <p className="rounded-md border border-border p-3 text-sm text-text-muted" role="status">
        {(contratos.error as ApiError).message}
      </p>
    );
  }

  if (contratos.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t("Não foi possível carregar os contratos.")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {podeGerenciar ? (
        <FormularioDeContrato
          criando={criar.isPending}
          onCriar={(corpo, onSuccess) => criar.mutate(corpo, { onSuccess })}
        />
      ) : null}

      <section className="rounded-md border border-border p-3">
        <h2 className="mb-2 text-sm font-semibold">{t("Contratos")}</h2>
        {lista.length === 0 ? (
          <p className="text-sm text-text-muted">{t("Nenhum contrato ainda.")}</p>
        ) : (
          <table className="w-full text-sm">
            <tbody>
              {lista.map((c) => (
                <tr
                  key={c.id}
                  className={`cursor-pointer border-b border-border/60 ${
                    selecionado === c.id ? "bg-surface-elevated" : ""
                  }`}
                  onClick={() => setSelecionado(c.id)}
                  data-testid={`contrato-${c.id}`}
                >
                  <td className="py-2">
                    {/* The keyboard way in: Enter and Space click it, and the click reaches the row. */}
                    <button
                      type="button"
                      aria-pressed={selecionado === c.id}
                      aria-label={[
                        rotuloDoModelo(c.modelo, t),
                        resumoDoValor(c, t, moeda, idioma),
                        new Date(c.created_at).toLocaleDateString(tagDoIdioma),
                      ].join(", ")}
                      className="rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-500"
                    >
                      {rotuloDoModelo(c.modelo, t)}
                    </button>
                  </td>
                  <td className="py-2 tabular-nums">{resumoDoValor(c, t, moeda, idioma)}</td>
                  <td className="py-2 text-right text-xs text-text-muted">
                    {new Date(c.created_at).toLocaleDateString(tagDoIdioma)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {meta && meta.total > 0 ? (
          <Paginacao
            className="mt-3"
            pagina={pagina}
            totalDePaginas={meta.total_pages}
            total={meta.total}
            tamanho={tamanho}
            onPagina={setPagina}
            onTamanho={(n) => {
              setTamanho(n);
              setPagina(1);
            }}
            carregando={contratos.isFetching}
          />
        ) : null}
      </section>

      {selecionado ? (
        <Parcelas key={selecionado} contratoId={selecionado} podeGerenciar={podeGerenciar} />
      ) : null}
    </div>
  );
}

function FormularioDeContrato({
  criando,
  onCriar,
}: {
  criando: boolean;
  onCriar: (corpo: Record<string, unknown>, onSuccess: () => void) => void;
}) {
  const t = useT();
  const idioma = useIdioma();
  const [leadId, setLeadId] = useState("");
  const [modelo, setModelo] = useState<Modelo>("fixo");
  const [valorFixo, setValorFixo] = useState("");
  const [percentual, setPercentual] = useState("");
  const [repasse, setRepasse] = useState("");

  const precisaFixo = modelo === "fixo" || modelo === "misto";
  const precisaExito = modelo === "exito" || modelo === "misto";
  const moeda = useMoedaDaOrgAtiva() ?? MOEDA_PADRAO;
  const valorFixoCents = lerCampoDeMoeda(valorFixo, moeda, idioma);
  const percentualExito = lerPercentual(percentual);
  const exitoValido = percentualExito !== null && percentualExito >= 0.01;
  const repassePct = repasse === "" ? null : lerPercentual(repasse);
  const repasseInvalido = repasse !== "" && repassePct === null;

  const pode =
    !criando &&
    (!precisaFixo || (valorFixoCents !== null && valorFixoCents > 0)) &&
    (!precisaExito || exitoValido) &&
    !repasseInvalido;

  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-md border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pode) return;
        onCriar(
          {
            lead_id: leadId.trim() || null,
            modelo,
            valor_fixo_cents: precisaFixo ? valorFixoCents : null,
            percentual_exito: precisaExito ? percentualExito : null,
            repasse_advogado_pct: repassePct,
          },
          // Only a saved contract clears the form: a refusal keeps what was typed.
          () => {
            setLeadId("");
            setValorFixo("");
            setPercentual("");
            setRepasse("");
          },
        );
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-text-muted">
        {t("Modelo")}
        <select
          value={modelo}
          data-testid="contrato-modelo"
          onChange={(e) => setModelo(e.target.value as Modelo)}
          className="rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
        >
          <option value="fixo">{t("Fixo")}</option>
          <option value="exito">{t("Êxito")}</option>
          <option value="misto">{t("Misto")}</option>
        </select>
      </label>

      {precisaFixo ? (
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("Valor fixo")}
          <input
            value={valorFixo}
            inputMode="decimal"
            placeholder="0,00"
            data-testid="contrato-valor-fixo"
            disabled={criando}
            onChange={(e) => setValorFixo(e.target.value)}
            className="w-28 rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
          />
          <LeituraDoValor texto={valorFixo} moeda={moeda} />
        </label>
      ) : null}

      {precisaExito ? (
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          {t("% de êxito")}
          <input
            value={percentual}
            inputMode="decimal"
            placeholder="10"
            data-testid="contrato-percentual-exito"
            aria-invalid={percentual !== "" && !exitoValido ? true : undefined}
            disabled={criando}
            onChange={(e) => setPercentual(e.target.value)}
            className="w-20 rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
          />
          {percentual !== "" && !exitoValido ? (
            <span role="alert" className="block text-xs text-error-fg">
              {t("Informe um percentual maior que 0 e até 100.")}
            </span>
          ) : null}
        </label>
      ) : null}

      <label className="flex flex-col gap-1 text-xs text-text-muted">
        {t("Repasse ao advogado (%)")}
        <input
          value={repasse}
          inputMode="decimal"
          placeholder={t("opcional")}
          data-testid="contrato-repasse"
          aria-invalid={repasseInvalido ? true : undefined}
          disabled={criando}
          onChange={(e) => setRepasse(e.target.value)}
          className="w-24 rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
        />
        {repasseInvalido ? (
          <span role="alert" className="block text-xs text-error-fg">
            {t("Informe um percentual de 0 a 100.")}
          </span>
        ) : null}
      </label>

      <label className="flex flex-col gap-1 text-xs text-text-muted">
        {t("ID do lead (opcional)")}
        <input
          value={leadId}
          placeholder={t("cole o ID do lead")}
          data-testid="contrato-lead-id"
          disabled={criando}
          onChange={(e) => setLeadId(e.target.value)}
          className="w-48 rounded-md border border-border bg-surface-elevated p-2 text-sm text-text"
        />
      </label>

      <Button type="submit" disabled={!pode} data-testid="criar-contrato">
        {t("Criar contrato")}
      </Button>
    </form>
  );
}
