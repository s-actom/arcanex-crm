import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A atualização confere as regras de isolamento antes de dizer "deu certo".
 *
 * ## O incidente — instalação real, 2026-09-12
 *
 * O baseline aplica cada regra como APAGAR e depois CRIAR: é o único jeito
 * portável, porque o Postgres não tem `create or replace policy`. E o
 * `update.sh` roda SEM parar em erro, de propósito, para um clone bagunçado
 * conseguir se curar.
 *
 * As duas coisas juntas têm um desfecho ruim: se o "criar" falha, o "apagar" já
 * valeu. `crm_leads_select` e `crm_leads_update` sumiram, a atualização
 * reportou **success**, e o funil passou a aparecer VAZIO — para todo mundo.
 *
 * O que torna isso pior que um erro: com a regra de leitura ausente e a
 * segurança por linha ligada, o Postgres nega sem reclamar. A tela mostra uma
 * lista vazia, **indistinguível de "não há nada aqui"**. O dono da instalação
 * descobriu horas depois, pelo funil, e não pela atualização que tinha acabado
 * de dizer "concluída com sucesso".
 *
 * `push_subscriptions_own` tinha sumido junto, e ninguém havia notado: as
 * notificações do navegador simplesmente não funcionavam.
 *
 * ## O que está aqui e o que não está
 *
 * O arquivo entra hoje numa transação só, e uma regra que falte desfaz tudo: isso, e o que
 * a tela diz, mede-se num Postgres de verdade em tests/invariants/kit-database-step.test.ts
 * e kit-update-end-to-end.test.ts. Aqui fica a régua, isto é, quais regras o arquivo promete.
 * É a função do próprio kit que corre: uma cópia em TypeScript seria uma segunda régua.
 */

const RAIZ = process.cwd();
const UPDATE = fs.readFileSync(path.join(RAIZ, "selfhost-kit", "update.sh"), "utf8");

describe("o update.sh e o passo do banco", () => {
  it("guarda o log do banco, que não cabe na cauda que o painel mostra", () => {
    expect(UPDATE).toMatch(/aplicar_banco .*\.arcanex-banco\.log/);
  });

  it("para quem fala com o banco antes de o aplicar", () => {
    const passo = UPDATE.slice(UPDATE.indexOf('step "$(t "Atualizando o banco de dados")"'));
    const pausa = passo.indexOf("pausar_o_que_fala_com_o_banco");
    expect(pausa).toBeGreaterThan(-1);
    expect(passo.indexOf('aplicar_banco "$PROJECT_DIR/supabase/baseline.sql"')).toBeGreaterThan(pausa);
  });
});

describe("a régua: vale a ÚLTIMA operação de cada regra", () => {
  function esperadas(sql: string): string[] {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "regua-"));
    const arq = path.join(dir, "b.sql");
    fs.writeFileSync(arq, sql, "utf8");
    try {
      const out = execFileSync("bash", ["-c", 'source selfhost-kit/_common.sh; politicas_do_baseline "$1"', "_", arq], { cwd: RAIZ, encoding: "utf8" });
      return out.split("\n").map((l) => l.trim()).filter(Boolean).sort();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it("regra criada e não apagada depois: É esperada", () => {
    expect(esperadas(`create policy "x_select" on public.x for select using (true);`)).toEqual([
      "x_select|x",
    ]);
  });

  it("⛔ regra criada e APAGADA depois: NÃO é esperada", () => {
    // O caso que derruba a régua ingênua. O baseline faz isso de propósito —
    // `conversations_agent_write` vira três regras separadas mais adiante no
    // arquivo. Contar toda criação acusaria uma decisão deliberada, e falso
    // positivo derruba a confiança no aviso inteiro: quem vê o alarme tocar sem
    // motivo aprende a ignorá-lo, e aí ele não serve para o dia em que é real.
    expect(
      esperadas(
        `create policy "velha" on public.x for all using (true);\n` +
          `drop policy if exists "velha" on public.x;\n` +
          `create policy "nova" on public.x for select using (true);`,
      ),
    ).toEqual(["nova|x"]);
  });

  it("regra apagada e recriada depois: É esperada — é o padrão do baseline", () => {
    expect(
      esperadas(
        `drop policy if exists "x_select" on public.x;\n` +
          `create policy "x_select" on public.x for select using (true);`,
      ),
    ).toEqual(["x_select|x"]);
  });

  it("aceita com e sem aspas — o baseline usa as duas formas", () => {
    // `crm_leads_select` vem com aspas; `push_subscriptions_own`, sem. Uma
    // régua que só entendesse uma delas ignoraria metade das regras em silêncio
    // — e teria aprovado exatamente a instalação quebrada que originou tudo.
    expect(
      esperadas(
        `create policy "com_aspas" on public.a for select using (true);\n` +
          `create policy sem_aspas on public.b for all using (true);`,
      ),
    ).toEqual(["com_aspas|a", "sem_aspas|b"]);
  });

  it("lê o baseline de verdade: mais de cem regras, e nenhuma pela metade", () => {
    const todas = esperadas(fs.readFileSync(path.join(RAIZ, "supabase", "baseline.sql"), "utf8"));
    expect(todas.length).toBeGreaterThan(100);
    expect(todas.filter((l) => !/^[a-z0-9_]+\|[a-z0-9_]+$/i.test(l))).toEqual([]);
  });

  it("CONTROLE: sem regra nenhuma, devolve vazio", () => {
    expect(esperadas(`select 1;`)).toEqual([]);
  });
});
