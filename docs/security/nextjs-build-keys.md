# Next.js build keys in the public image — security assessment

Status: assessed for v1.0.1. No Next.js source patch or unsupported runtime
bypass is used.

## Finding

The published application image contains Next.js build output with four
build-time values:

- the Server Actions encryption key;
- the Preview Mode signing key;
- the Preview Mode encryption key;
- the Preview Mode id.

The private audit verified these values in the `1.0.0` and `stable` images for
both architectures. The exact values are intentionally not reproduced here.
The v1.0.1 image gate re-checked the built image on amd64 and arm64: all four
server-only values were still confined to the server manifests, none appeared in
browser static assets, and no runtime key was baked into image configuration.

## How Next.js uses them

- **Server Actions key.** The build generates a 32-byte AES-GCM key. Next uses
  it to encrypt Server Function closure/bound arguments before sending them to
  the browser. The runtime reads
  `process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` first and only falls back to
  the build-embedded manifest key. This override is explicitly supported by
  Next.js for self-hosting and multi-instance deployments.
- **Preview Mode keys.** The build generates a bypass-cookie id plus signing and
  encryption keys. They are used by `draftMode()`/`setPreviewData()` in Pages
  Router and by the Draft Mode cookie. The Node.js runtime loads them from
  `.next/server/preview-props.json`; there is no supported runtime environment
  override for the Node server.

The keys are **not authentication or authorization secrets**. Authorization
must be enforced by every Server Action and every data access path regardless of
any encryption key.

## Actual application surface

Measured on the v1.0.0 tree:

- 142 Server Action ids exist in the build manifest.
- No Server Action is bound with `.bind(...)` or an inline server closure, so
  there are no encrypted closure arguments to decrypt or forge.
- The app has no `draftMode()`, `setPreviewData()`, Preview Mode route, Draft
  Mode route, or `__prerender_bypass` consumer.
- The app has no ISR `revalidate` export that an on-demand revalidation request
  could target.
- None of the four keys appears in `.next/static`; they are server-only build
  artifacts.
- Authentication, role checks and tenant isolation are independent of these
  keys. Existing unit/invariant suites and the RLS baseline remain the proof.

## Assessment

- **Current exploitability: none found.** With no bound Server Actions and no
  Preview/Draft Mode consumer, the leaked keys do not give an attacker an
  authentication bypass, cross-tenant read, or code path that renders preview
  content. A forged preview cookie would not be consumed.
- **Latent risk: real.** The image is public. If a future change introduces a
  bound Server Action containing sensitive closure data, or enables Preview/Draft
  Mode, the embedded build key becomes exploitable. That is why v1.0.1 adds
  both a runtime key and fail-closed gates rather than relying on the current
  absence of consumers.
- **Preview Mode cannot be made installation-specific through a supported
  Next.js Node option.** v1.0.1 therefore keeps the unused build values, documents
  them, and fails the release gate if Preview/Draft Mode or bound actions appear.
  Removing them would require an unsupported build-output patch or a per-install
  build, both rejected here.

## Remediation in v1.0.1

1. `selfhost-kit` generates `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` once per
   installation (`openssl rand -base64 32`), stores it in the mode-600 `.env`,
   preserves it on update, and the app container receives it through `env_file`.
2. `scripts/security/next-image-gate.sh` runs on the built image and fails if:
   - the runtime key is baked into the image environment;
   - a build key is reachable in browser static assets;
   - a dotenv file is inside the image;
   - the source starts using Preview/Draft Mode or bound Server Actions.
3. `tests/unit/next-build-keys-nao-sao-autenticacao.test.ts` and the installer
   shell tests keep the contract.
4. The installer key is included in the `.env` that backup/restore preserves.

## Previously published images

`1.0.0` and the `stable` channel before v1.0.1 contain the build keys. No
exploitable consumer was found in this application. Operators should upgrade to
v1.0.1 for the runtime key and gates. The immutable `1.0.0` tag is not deleted or
silently overwritten; `stable` is a channel and moves only through the documented
release workflow.

## Residual risk and follow-up

- Preview Mode keys remain in the image until Next.js provides a supported
  installation-specific Node option, or the project stops publishing prebuilt
  images. The release gate prevents silently turning them into a live feature.
- A future bound Server Action that relies on a build-time key or a prerendered
  encrypted closure needs a separate design review. The runtime key covers
  request-time closures, but not build-time-prerendered ones.
- This assessment is application-specific. A generic Next.js image cannot claim
  the same absence of consumers.

## Verification commands

```bash
pnpm vitest run tests/unit/next-build-keys-nao-sao-autenticacao.test.ts
bash selfhost-kit/test-validators.sh
bash scripts/security/next-image-gate.sh <image>
```
