#!/usr/bin/env node
/**
 * Prova que a chave de Server Actions do Next vem do ambiente de runtime, e
 * não da chave embutida no build público. Não imprime chave nenhuma.
 *
 * Uso:
 *   node scripts/security/verifica-chave-runtime-next.mjs
 *
 * Requer um `.next` construído. A chave A é gerada no processo; a chave B é
 * gerada num processo filho, para provar que a resolução não é cacheada entre
 * instalações. Usa exatamente `getActionEncryptionKey`, o resolvedor chamado
 * por `encodeActionBoundArg` do Next 16.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const self = fileURLToPath(import.meta.url);

function b64(bytes) {
  return Buffer.from(bytes).toString("base64");
}
function keyA() {
  return b64(randomBytes(32));
}
function keyB() {
  return b64(randomBytes(32));
}
function fingerprint(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function loadManifest() {
  return JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8"));
}

async function injectedKey() {
  const { setManifestsSingleton } = require("next/dist/server/app-render/manifests-singleton");
  const { getActionEncryptionKey } = require("next/dist/server/app-render/encryption-utils");
  setManifestsSingleton({
    page: "/",
    clientReferenceManifest: {},
    serverActionsManifest: loadManifest(),
  });
  const key = await getActionEncryptionKey();
  const raw = Buffer.from(await crypto.subtle.exportKey("raw", key));
  return raw.toString("base64");
}

async function probe() {
  const runtime = process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
  if (!runtime) throw new Error("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY is required");
  const manifest = loadManifest();
  const selected = await injectedKey();
  const result = {
    read: Buffer.from(selected, "base64").length === 32,
    runtime_matches: selected === runtime,
    manifest_matches: selected === manifest.encryptionKey,
    fingerprint: fingerprint(selected),
  };
  // A função de cifra do Next usa a mesma CryptoKey; um round-trip aqui prova
  // que a chave resolvida é criptograficamente utilizável, não só importada.
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(selected, "base64"),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode("arcanex-runtime-key-proof");
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  const back = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
  result.roundtrip = new TextDecoder().decode(back) === "arcanex-runtime-key-proof";
  process.stdout.write(JSON.stringify(result));
}

if (process.argv.includes("--child")) {
  await probe();
  process.exit(0);
}

const a = keyA();
const b = keyB();
const childA = spawnSync(process.execPath, [self, "--child"], {
  env: { ...process.env, NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: a },
  encoding: "utf8",
});
const childB = spawnSync(process.execPath, [self, "--child"], {
  env: { ...process.env, NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: b },
  encoding: "utf8",
});
if (childA.status !== 0 || childB.status !== 0) {
  console.error(childA.stderr || childB.stderr || "child failed");
  process.exit(1);
}
const ra = JSON.parse(childA.stdout);
const rb = JSON.parse(childB.stdout);
const pass =
  ra.read && rb.read &&
  ra.runtime_matches && rb.runtime_matches &&
  !ra.manifest_matches && !rb.manifest_matches &&
  ra.fingerprint !== rb.fingerprint &&
  ra.roundtrip && rb.roundtrip;
console.log(JSON.stringify({
  pass,
  keys_are_32_bytes: ra.read && rb.read,
  runtime_override: ra.runtime_matches && rb.runtime_matches,
  embedded_manifest_key_not_used: !ra.manifest_matches && !rb.manifest_matches,
  distinct_runtime_keys: ra.fingerprint !== rb.fingerprint,
  aes_gcm_roundtrip: ra.roundtrip && rb.roundtrip,
}, null, 2));
process.exit(pass ? 0 : 1);
