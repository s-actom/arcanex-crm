"use client";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useT } from "@/hooks/i18n/useT";
import { SeletorDeContato } from "@/components/kanban/SeletorDeContato";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { Contact } from "@/lib/types/contacts";

type Tipo = "access" | "export" | "erasure";

/** Opens a data subject request by hand (PRIV-06). Approval stays on the request's page. */
export function NovoPedido() {
  const t = useT();
  const cliente = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [tipo, setTipo] = useState<Tipo>("access");
  const [contato, setContato] = useState<Contact | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function abrir() {
    if (!contato) return;
    setEnviando(true);
    try {
      await apiClient.post("/api/v1/lgpd/requests", { contact_id: contato.id, request_type: tipo });
      toast.success(t("Pedido aberto."));
      await cliente.invalidateQueries({ queryKey: ["lgpd-requests"] });
      setAberto(false);
      setContato(null);
    } catch (err) {
      showApiError(err);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Dialog open={aberto} onOpenChange={setAberto}>
      <DialogTrigger asChild>
        <Button size="sm">{t("Novo pedido do titular")}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Novo pedido do titular")}</DialogTitle>
          <DialogDescription>
            {t("O pedido fica à espera de aprovação antes de ser executado.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="tipo-do-pedido">{t("Tipo de pedido")}</Label>
            <Select value={tipo} onValueChange={(v) => setTipo(v as Tipo)}>
              <SelectTrigger id="tipo-do-pedido">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="access">{t("Acesso aos dados")}</SelectItem>
                <SelectItem value="export">{t("Exportação dos dados")}</SelectItem>
                <SelectItem value="erasure">{t("Apagamento (anonimização)")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <SeletorDeContato escolhido={contato} onEscolher={setContato} />
        </div>
        <DialogFooter>
          <Button onClick={abrir} disabled={!contato || enviando}>
            {t("Abrir pedido")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
