/**
 * The default experience of a fresh installation: English from the first login
 * through the end of onboarding. This is deliberately separate from the
 * Portuguese source-language suite; a green Portuguese spec is not evidence
 * that the English default works.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { test, expect } from "./helpers/test";

test.use({ locale: "en-US" });

const svc = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } },
);

const stamp = Date.now();
const EMAIL = `english-fresh-${stamp}@arcanex.test`;
const PASSWORD = "English!Fresh2026";
const ORG_NAME = "Northstar Studio";
const EVIDENCE = path.join(process.cwd(), "evidence/english-onboarding");

async function snap(page: import("@playwright/test").Page, name: string) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE, `${name}.png`), fullPage: true });
}

test.describe.configure({ mode: "serial", timeout: 180_000 });

test.beforeAll(async () => {
  const { data: auth, error: authErr } = await svc.auth.admin.createUser({
    email: EMAIL,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: "English Owner", locale: "en" },
  });
  if (authErr || !auth.user) throw new Error(`create English user: ${authErr?.message}`);

  const { data: org, error: orgErr } = await svc
    .from("organizations")
    .insert({
      slug: `english-fresh-${stamp}`,
      display_name: ORG_NAME,
      legal_name: ORG_NAME,
      locale: "en",
      timezone: "UTC",
      onboarded_at: null,
    } as never)
    .select("id")
    .single();
  if (orgErr || !org) throw new Error(`create English org: ${orgErr?.message}`);

  const { error: memberErr } = await svc.from("user_organizations").insert({
    user_id: auth.user.id,
    organization_id: (org as { id: string }).id,
    role: "admin",
    accepted_at: new Date().toISOString(),
  } as never);
  if (memberErr) throw new Error(`English membership: ${memberErr.message}`);

  // Keep the account known to the test so a later step can assert state.
  fs.writeFileSync(
    path.join(process.cwd(), ".e2e-english-owner.json"),
    JSON.stringify({ email: EMAIL, password: PASSWORD, org_id: (org as { id: string }).id }),
  );
});

async function login(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: /log in|entrar/i })).toBeVisible({ timeout: 20_000 });
  await page.locator("#email").fill(EMAIL);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: /^(log in|sign in|entrar)$/i }).click();
  await page.waitForURL(/\/onboarding/, { timeout: 30_000 });
}

test("English login and welcome are the default for a fresh organization", async ({ page }) => {
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await snap(page, "00-login");
  await login(page);
  await expect(page).toHaveURL(/\/onboarding\/welcome/);
  await expect(page.getByRole("heading", { name: /welcome to/i })).toBeVisible();
  await expect(page.getByText(/what do you do|what does your business do/i)).toBeVisible();
  await snap(page, "01-welcome");

  await page.locator("#display_name").fill(ORG_NAME);
  await page.locator("#o_que_faz").fill("Brand and product design for B2B teams.");
  await page.locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^(continue|continuar)$/i }).click();
  await page.waitForURL(/\/onboarding\/connect-whatsapp/, { timeout: 30_000 });
  await snap(page, "02-whatsapp");
});

test("English onboarding completes without Portuguese persistence", async ({ page }) => {
  await login(page);
  await page.waitForURL(/\/onboarding/, { timeout: 30_000 });
  if (!page.url().includes("/connect-whatsapp")) {
    await page.goto("/onboarding/connect-whatsapp");
  }
  await page.getByRole("button", { name: /skip for now|pular por enquanto/i }).click();
  await page.waitForURL(/\/onboarding\/setup-ai/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: /train your employee/i })).toBeVisible();
  const textoDoAgente = await page.locator("body").innerText();
  expect(textoDoAgente).not.toMatch(/Ver se o horário|Corrigir os dados|Rascunhar proposta|Preparar a proposta/);
  await snap(page, "03-agent");

  // A fresh installation has no AI key; the action offers the draft path.
  await page.getByRole("button", { name: /create and continue|criar e continuar/i }).click();
  await page.waitForTimeout(1_500);
  if (page.url().includes("/setup-ai")) {
    const draft = page.getByRole("button", { name: /continue without publishing|continuar sem publicar/i }).first();
    if (await draft.isVisible().catch(() => false)) await draft.click();
  }
  await page.waitForURL(/\/onboarding\/(testar|funil|invite-team|done)/, { timeout: 30_000 });

  if (page.url().includes("/testar")) {
    await page.getByRole("button", { name: /^(skip|pular)$/i }).click();
    await page.waitForURL(/\/onboarding\/(funil|invite-team|done)/, { timeout: 30_000 });
  }
  if (!page.url().includes("/funil")) {
    await page.goto("/onboarding/funil");
  }
  await page.waitForURL(/\/onboarding\/funil/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: /where it organizes/i })).toBeVisible();
  const textoDoQuadro = await page.locator("body").innerText();
  expect(textoDoQuadro).not.toMatch(/Pedidos|Novo contato|Aguardando pagamento|Não comprou/);
  await snap(page, "04-pipeline");
  await page.getByRole("button", { name: /use this board|usar este quadro/i }).click();
  await page.waitForURL(/\/onboarding\/(testar|invite-team|done)/, { timeout: 30_000 });

  if (page.url().includes("/testar")) {
    await page.getByRole("button", { name: /^(skip|pular)$/i }).click();
    await page.waitForURL(/\/onboarding\/(invite-team|done)/, { timeout: 30_000 });
  }
  if (page.url().includes("/invite-team")) {
    await page.getByRole("button", { name: /skip for now|pular por enquanto/i }).click();
  }
  await page.waitForURL(/\/onboarding\/done/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: /almost there|quase lá/i })).toBeVisible();
  await snap(page, "05-done");
  await page.getByRole("button", { name: /start using|começar a usar/i }).click();
  await page.waitForURL(/\/app\//, { timeout: 30_000 });
  await snap(page, "06-app");

  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(/Boas-vindas|Treine seu funcionário|Onde ele organiza|Pular por enquanto/);
});
