import { readFileSync } from "node:fs";
import type pg from "pg";
import { describe, expect, it } from "vitest";

import { AGENT_TOOL_DEFS } from "@/lib/agent-engine/agent/inbound-turn";
import { loadPlaybook } from "@/lib/agent-engine/agent/playbook";
import { IDIOMAS, type Idioma } from "@/lib/i18n/idiomas";

/**
 * What the platform layer tells the model to do when the customer asks for a person.
 *
 * It used to say that the system transfers and the model only confirms. The system transfers
 * only the requests its rules recognise, so a model that obeyed promised a transfer that nobody
 * made. Installations already running keep the old layer in their database, and the
 * seed never replaces it: the sentence is corrected when the layer is read.
 */
const SHIPPED = readFileSync("lib/agent-engine/playbooks/platform.md", "utf8");
const OLD = `- Se a pessoa pedir para falar com um humano, acolha o pedido de imediato — a
  transferência é feita pelo sistema, você apenas confirma que vai acontecer.`;
const RULE = /^- Se a pessoa pedir para falar com um humano[\s\S]*?(?=\n\n)/m;
const STORED = SHIPPED.replace(RULE, () => OLD);

const read = async (platform: string, idioma?: Idioma) =>
  (
    await loadPlaybook(
      { query: async () => ({ rows: [{ layer: "platform", version_id: "v1", content: platform }] }) } as unknown as pg.Pool,
      "org",
      { agentLayer: "Vendemos planos.", ...(idioma ? { idioma } : {}) },
    )
  ).prompt;

it("the text in the database of an installation is the one the test compares with", () => {
  expect(STORED).toContain(OLD);
  expect(STORED).not.toBe(SHIPPED);
});

describe.each([...IDIOMAS, undefined])("the platform layer read for %s", (idioma) => {
  it.each([
    ["shipped now", SHIPPED],
    ["stored before the update", STORED],
  ])("%s: asks for the tool that really hands over, in the same turn", async (_name, platform) => {
    const prompt = await read(platform, idioma);
    const rule = prompt.match(/^- Se a pessoa pedir para falar com um humano[\s\S]*?(?=\n\n)/m)?.[0];
    expect(rule).toContain("`request_human_handoff`");
    expect(rule).toMatch(/neste mesmo turno/);
    expect(rule).toMatch(/Nunca diga que vai transferir/);
    expect(prompt).not.toMatch(/feita pelo sistema/);
  });

  it("an installation reads the same with the old and the new text", async () => {
    expect(await read(STORED, idioma)).toBe(await read(SHIPPED, idioma));
  });

  it("a layer the owner rewrote is left alone", async () => {
    const own = "# Regras\nSe a pessoa pedir para falar com um humano, peça o telefone.";
    expect(await read(own, idioma)).toContain(own);
  });
});

it("names a tool the agent has", () => {
  expect(Object.keys(AGENT_TOOL_DEFS)).toContain("request_human_handoff");
});
