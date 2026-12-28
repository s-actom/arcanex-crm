/**
 * Validação anti-SSRF de URL outbound.
 * ponytail: dois tetos conhecidos —
 *  1) literais IPv6 são bloqueados por INTEIRO (unsafe_url:ipv6_literal), não
 *     só `[::1]`: formas como `[::ffff:127.0.0.1]` (IPv4-mapped) ou `[fc00::1]`
 *     (ULA) contornariam uma regex parcial. Alvo real de webhook (Zapier/n8n/
 *     self-host) usa hostname ou IPv4 público — allowlist de faixas IPv6
 *     públicas só se aparecer demanda real.
 *  2) DNS-rebinding: este guard é TEXTUAL e não resolve nome. Quem faz a
 *     resolução é `assertDestinoResolvidoSeguro` (lib/automation/outbound-ip.ts),
 *     chamado logo depois deste em call-webhook.ts. Os dois juntos: este recusa
 *     o que dá para recusar de graça (esquema, http em produção, literal), o
 *     outro paga o custo do DNS e julga o IP de verdade.
 */
const PRIVATE_HOST_RX =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/i;

/**
 * As portas que o `fetch` recusa sempre (correio, SSH, IRC…, a lista «bad port» da norma):
 * https://fetch.spec.whatwg.org/#port-blocking. O transporte de `outbound-fetch.ts` não passa por ele.
 */
const PORTAS_PROIBIDAS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103,
  104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513,
  514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720,
  1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697,
  10080,
]);

export function portaProibida(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { port } = new URL(url);
  // Porta 0 escrita no endereço: o `node:https` trocava-a em silêncio pela 443. Vazia é a do esquema.
  return port === "0" || PORTAS_PROIBIDAS.has(Number(port));
}

/**
 * Endereço com utilizador ou palavra-passe (`https://a:b@host`). O `fetch` nativo recusa-o e o
 * endereço é guardado e mostrado em claro: segredo tem campo próprio, cifrado.
 */
export function urlComCredencial(url: string): boolean {
  // Mesma regra do CHECK `*_base_url_without_login` (migração 9858): qualquer `@` antes do caminho.
  return /^[\s\x00-\x1f\x7f]*[a-z][a-z0-9+.-]*:[/\\]*[^/\\?#]*@/i.test(url.replace(/[\t\n\r]/g, ""));
}

export function assertSafeOutboundUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("unsafe_url:invalid");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("unsafe_url:scheme");
  }
  if (parsed.protocol === "http:" && process.env.NODE_ENV === "production") {
    throw new Error("unsafe_url:https_required");
  }
  if (parsed.hostname.startsWith("[")) {
    throw new Error("unsafe_url:ipv6_literal");
  }
  if (PRIVATE_HOST_RX.test(parsed.hostname)) {
    throw new Error("unsafe_url:private_host");
  }
}
