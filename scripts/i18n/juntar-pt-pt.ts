/**
 * Merges reviewed European Portuguese translations into the pt-PT variant catalog.
 *
 *   pnpm tsx scripts/i18n/juntar-pt-pt.ts --entrada <dir>
 *
 * `<dir>/lotes/*.json` holds the sources (`id → { br, en }`); `<dir>/feitos/*.json`
 * the translations (`id → text`). Applied in this order, later files winning:
 * `lote-N`, `leitura-N`, `uniformizar`, `uniformizar-N`. A translation identical to the pt-BR source
 * needs no entry, because the variant falls back to it. Any refused entry aborts
 * before writing.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { juntarCatalogo, validarLote } from "./lotes";

const at = process.argv.indexOf("--entrada");
const dir = at >= 0 ? process.argv[at + 1] : undefined;
if (!dir) {
  console.error("falta --entrada");
  process.exit(2);
}
const read = <T>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;
const json = (folder: string) =>
  readdirSync(join(resolve(dir), folder))
    .filter((f) => f.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((f) => ({ name: f, path: join(resolve(dir), folder, f) }));

const source = new Map<string, string>();
for (const { path } of json("lotes")) {
  for (const [id, item] of Object.entries(read<Record<string, { br: string }>>(path))) source.set(id, item.br);
}

const order = ["lote-", "leitura-", "uniformizar.json", "uniformizar-"];
const rank = (name: string) => order.findIndex((prefix) => name.startsWith(prefix));
const done = json("feitos")
  .filter((f) => rank(f.name) >= 0)
  .sort((a, b) => rank(a.name) - rank(b.name));

const merged: Record<string, string> = {};
const refused: string[] = [];
for (const { name, path } of done) {
  const batch: Record<string, string> = {};
  for (const [id, text] of Object.entries(read<Record<string, string>>(path))) {
    const br = source.get(id);
    if (br === undefined) refused.push(`${name}: id ${id} has no source`);
    else batch[br] = text;
  }
  refused.push(...validarLote(batch).map((key) => `${name}: ${JSON.stringify(key)}`));
  Object.assign(merged, batch);
}
if (done.length === 0 || refused.length > 0) {
  console.error(done.length === 0 ? "no translation files" : `refused, nothing written:\n${refused.join("\n")}`);
  process.exit(1);
}

const target = join(__dirname, "..", "..", "lib", "i18n", "traducoes", "pt-PT.json");
const catalog = juntarCatalogo(read<Record<string, string>>(target), [merged]);
for (const [br, text] of Object.entries(merged)) if (br === text) delete catalog[br];
writeFileSync(target, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
console.info(`${done.map((f) => f.name).join(", ")}: ${Object.keys(catalog).length} entries in pt-PT.json`);
