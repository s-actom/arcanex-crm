import { describe, expect, it } from "vitest";

import { nomeDaRede } from "@/lib/prospecting/sinais-da-empresa";

describe("nomeDaRede: o rótulo que vai para o prompt da primeira mensagem", () => {
  it.each([
    ["https://instagram.com/a", "Instagram"],
    ["https://www.instagram.com/a", "Instagram"],
    ["https://m.facebook.com/a", "Facebook"],
    ["https://fb.com/a", "Facebook"],
    ["https://br.linkedin.com/in/a", "LinkedIn"],
    ["https://www.tiktok.com/@a", "TikTok"],
    ["https://youtube.com/@a", "YouTube"],
    ["https://youtu.be/a", "YouTube"],
  ])("%s é %s", (url, nome) => expect(nomeDaRede(url)).toBe(nome));

  it.each([
    "https://notinstagram.com/a",
    "https://fakefacebook.com/a",
    "https://nfb.com/a",
    "https://notlinkedin.com/a",
    "https://nottiktok.com/a",
    "https://notyoutube.com/a",
    "https://notyoutu.be/a",
    "https://instagram.com.exemplo.br/a",
    "https://exemplo.com/instagram.com",
    "instagram.com/a",
  ])("%s não ganha nome de rede", (url) => expect(nomeDaRede(url)).toBeNull());
});
