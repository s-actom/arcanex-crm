"use client";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";

export interface Amostra {
  colunas: string[];
  linhas: Record<string, unknown>[];
}

export type EstadoDaAmostra = { fase: "lendo" } | { fase: "erro" } | ({ fase: "lida" } & Amostra);

const texto = (valor: unknown) =>
  valor !== null && typeof valor === "object" ? JSON.stringify(valor) : String(valor ?? "");

/** "See what the customer will be able to see", before something is made public. */
export function AmostraDoCliente({
  estado,
  tabelaDireta = false,
  disabled,
  onVer,
}: {
  estado: EstadoDaAmostra | undefined;
  /** The recipe reads a table the administrator chose. */
  tabelaDireta?: boolean;
  disabled?: boolean;
  onVer: () => void;
}) {
  const t = useT();
  return (
    <div className="min-w-0 space-y-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-auto min-h-8 whitespace-normal"
        disabled={disabled || estado?.fase === "lendo"}
        onClick={onVer}
      >
        {t("Ver o que o cliente poderá ver")}
      </Button>
      <div aria-live="polite">
        {estado?.fase === "lendo" && <p className="text-xs text-muted-foreground">{t("Carregando…")}</p>}
      </div>
      {estado?.fase === "erro" && (
        <p role="alert" className="text-xs text-destructive">
          {t("Não foi possível consultar o banco de origem agora.")}
        </p>
      )}
      {estado?.fase === "lida" && (
        <div className="min-w-0 space-y-2">
          <p className="text-xs font-medium">{t("Campos e amostra (até 5 linhas)")}</p>
          <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            <p>
              {t(
                "Qualquer pessoa que falar com o assistente poderá ver estes campos, em todas as linhas, não só nestas. Confira se não há dados de clientes.",
              )}
            </p>
            {tabelaDireta && (
              <p>
                {t(
                  "Esta receita lê a tabela que você escolheu. Não torne pública se ela tiver nomes, telefones, pedidos ou pagamentos.",
                )}
              </p>
            )}
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  {estado.colunas.map((c) => (
                    <TableHead key={c} className="text-xs">
                      {c}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {estado.linhas.map((linha, i) => (
                  <TableRow key={i}>
                    {estado.colunas.map((c) => (
                      <TableCell key={c} className="text-xs">
                        {texto(linha[c])}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {estado.linhas.length === 0 && (
            <p className="text-xs text-muted-foreground">
              {t("Nenhuma linha encontrada. Confira os campos acima antes de tornar pública.")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
