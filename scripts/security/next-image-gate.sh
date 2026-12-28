#!/usr/bin/env bash
# Container gate for the Next.js build-key exposure finding.
#
# The public image necessarily carries Next's build output. This gate proves the
# parts that can be controlled without patching Next.js:
#   1. the image does not bake NEXT_SERVER_ACTIONS_ENCRYPTION_KEY into Config.Env;
#   2. no build-time key is reachable in the browser's .next/static assets;
#   3. no image .env or .env.local file exists;
#   4. the source does not use Next Preview/Draft Mode or bound Server Actions,
#      the two features that would make the embedded build keys exploitable.
#
# The embedded server-only build keys are documented in
# docs/security/nextjs-build-keys.md. The runtime key is generated per
# installation by selfhost-kit and overrides the Server Actions build key.
set -euo pipefail

image="${1:?usage: next-image-gate.sh <image>}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/arcanex-next-gate.XXXXXX")"
cid=""
cleanup() {
  [ -n "$cid" ] && docker rm -f "$cid" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# 1. No runtime key in the image environment.
if docker image inspect "$image" --format '{{json .Config.Env}}' | grep -q 'NEXT_SERVER_ACTIONS_ENCRYPTION_KEY='; then
  echo "::error::NEXT_SERVER_ACTIONS_ENCRYPTION_KEY is baked into the image Config.Env" >&2
  exit 1
fi

# 2. Source must not use the features that make the embedded keys exploitable.
hits="$(
  grep -RInE 'draftMode[[:space:]]*\(|setPreviewData[[:space:]]*\(|__prerender_bypass|previewModeId|action=\{[^}]*\.bind|formAction=\{[^}]*\.bind' \
    "$root/app" "$root/components" "$root/lib" \
    --include='*.ts' --include='*.tsx' \
    --exclude='*.test.*' --exclude='*.spec.*' 2>/dev/null || true
)"
if [ -n "$hits" ]; then
  echo "::error::Preview/Draft Mode or bound Server Action usage found; the embedded Next build keys are no longer safe to publish:" >&2
  printf '%s\n' "$hits" >&2
  exit 1
fi

# 3. No dotenv files in the runtime image.
if docker run --rm --entrypoint sh "$image" -c 'test -e /app/.env || test -e /app/.env.local || test -e /app/.env.production' >/dev/null 2>&1; then
  echo "::error::a dotenv file is present inside the application image" >&2
  exit 1
fi

# 4. Extract the server-only manifests and ensure no key appears in the browser
#    static assets. Keys are never printed, only hashed/counted.
cid="$(docker create "$image")"
docker cp "$cid:/app/.next/server/server-reference-manifest.json" "$tmp/server-reference-manifest.json" >/dev/null 2>&1 || {
  echo "::error::server-reference-manifest.json is missing from the image" >&2; exit 1;
}
docker cp "$cid:/app/.next/server/preview-props.json" "$tmp/preview-props.json" >/dev/null 2>&1 || true
docker cp "$cid:/app/.next/static" "$tmp/static" >/dev/null 2>&1 || {
  echo "::error::.next/static is missing from the image" >&2; exit 1;
}

node - "$tmp" <<'JS'
const fs = require("node:fs");
const path = require("node:path");
const dir = process.argv[2];
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "server-reference-manifest.json"), "utf8"));
const previewPath = path.join(dir, "preview-props.json");
const preview = fs.existsSync(previewPath) ? JSON.parse(fs.readFileSync(previewPath, "utf8")) : {};
const keys = [
  ["serverActions", manifest.encryptionKey],
  ["previewSigning", preview.previewModeSigningKey],
  ["previewEncryption", preview.previewModeEncryptionKey],
  ["previewId", preview.previewModeId],
].filter(([, value]) => typeof value === "string" && value.length >= 16);
const staticDir = path.join(dir, "static");
function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}
const files = walk(staticDir).map((p) => fs.readFileSync(p));
let leaked = 0;
for (const [name, value] of keys) {
  const found = files.some((b) => b.includes(Buffer.from(value)));
  if (found) {
    leaked++;
    console.error(`::error::${name} build key is reachable in .next/static`);
  }
}
if (leaked > 0) process.exit(1);
console.log(`next-image-gate: ${keys.length} server-only build key(s) checked; none reachable in .next/static`);
console.log("next-image-gate: no Preview/Draft Mode or bound Server Action use; runtime key is not baked into the image");
JS

# 5. The exact Next runtime resolver, executed inside the image with two
#    different runtime keys. This proves the installation key is selected and
#    usable for AES-GCM, not merely accepted at startup.
docker run --rm \
  -v "$root/scripts/security/verifica-chave-runtime-next.mjs:/app/security-probe.mjs:ro" \
  "$image" node /app/security-probe.mjs
