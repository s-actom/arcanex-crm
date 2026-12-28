/**
 * LIGAR A VERIFICAÇÃO EM DUAS ETAPAS NÃO PODE PARAR EM "GERANDO QR CODE".
 *
 * Sem resposta de `enrollMfa`, o passo do QR ficava em "Gerando QR code..."
 * sem nenhum botão: a pessoa não tinha como sair. Estourado o teto, o modal
 * volta ao passo inicial, como no ramo `!res.ok`, e diz o que aconteceu.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MfaEnrollModal } from "./MfaEnrollModal";
import { TETO_DA_ESPERA_MS } from "./teto-da-espera";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/auth/enrollMfa", () => ({ enrollMfa: vi.fn() }));
vi.mock("@/app/actions/auth/confirmMfaEnroll", () => ({ confirmMfaEnroll: vi.fn() }));

const { enrollMfa } = await import("@/app/actions/auth/enrollMfa");
const { confirmMfaEnroll } = await import("@/app/actions/auth/confirmMfaEnroll");

describe("MfaEnrollModal — a espera tem teto", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(enrollMfa).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("volta ao passo inicial e explica, quando o início da configuração não responde", async () => {
    vi.mocked(enrollMfa).mockImplementation(() => new Promise(() => {}));

    render(<MfaEnrollModal motivo="escolha" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Iniciar configuração" }));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText("Gerando QR code...")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(TETO_DA_ESPERA_MS + 500);
    });

    expect(screen.queryByText("Gerando QR code...")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não recebemos a resposta do servidor. Recarregue a página para tentar de novo.",
    );
    expect(screen.getByRole("button", { name: "Iniciar configuração" })).toBeEnabled();
  });

  it("a lock while confirming promises no deadline", async () => {
    vi.mocked(enrollMfa).mockResolvedValue({
      ok: true, factor_id: "f1", qr_data_url: "data:image/svg+xml,x", uri: "otpauth://x", secret: "TEST",
    } as never);
    vi.mocked(confirmMfaEnroll).mockResolvedValue({ ok: false, error: "mfa_locked" } as never);
    render(<MfaEnrollModal motivo="escolha" />);
    fireEvent.click(screen.getByRole("button", { name: "Iniciar configuração" }));
    await screen.findByLabelText("Dígito 1");
    for (let i = 1; i <= 6; i++) fireEvent.change(screen.getByLabelText(`Dígito ${i}`), { target: { value: "0" } });

    const alert = await screen.findByText(/^Muitas tentativas/);
    expect(alert).toHaveTextContent("o bloqueio pode durar até a meia-noite (UTC)");
    expect(alert.textContent).not.toMatch(/\d/);
  });
});
