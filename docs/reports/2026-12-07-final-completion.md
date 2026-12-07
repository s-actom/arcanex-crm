# Arcanex CRM — final completion, English default and official identity

**Date:** 2026-12-07  
**Release:** `v1.0.2` (`912c1fb`)  
**Repository:** https://github.com/s-actom/arcanex-crm  
**Scope:** independent public Arcanex CRM; no production deployment was performed.

## 1. Outcome

- English is the default for a fresh installation: installer, bootstrap owner,
  default organization, database vocabulary, default pipeline/stages, default
  agent name and instructions, funnel fallback packages, agent capability labels
  and operator-visible onboarding copy.
- Portuguese and Spanish remain available; the existing Portuguese source
  corpus and the Spanish UI proof still run.
- The official supplied Arcanex X monogram, in burgundy and gold, replaces the
  inherited Deskcomm mark in login, onboarding, sidebar, favicon, generated app
  icons, brand documentation, social banner and GitHub showcase.
- The public history is independent; the inherited 22,500-commit history remains
  only in the verified offline recovery archive.

## 2. English-default proof

A dedicated browser test, `tests/e2e/english-fresh-onboarding.spec.ts`, creates a
fresh organization with `locale = en`, logs in with an English browser, completes
the entire onboarding and asserts that Portuguese onboarding/pipeline/capability
copy did not reappear. It captures real screenshots in CI.

- Green E2E run: `47748743516` (commit `ae2dbe79`), every part green.
- The English part (`e2e-parte (4)`) passed with the Portuguese fresh-onboarding
  proof in the same environment; the screenshots are in
  [`docs/assets/screenshots`](../assets/screenshots):
  `login.png`, `onboarding-welcome.png`, `agent-training.png`,
  `pipeline-builder.png`, `onboarding-complete.png`, `app-dashboard.png`.
- The welcome screen shows the English default pipeline `Orders`; the agent step
  shows `AI Assistant` and English capability labels; the completion screen is
  English.
- The Portuguese fresh-onboarding proof and the Spanish `i18n-espanhol-na-tela`
  proof passed in the same final suite.

## 3. Quality gates

| Gate | Result | Evidence |
|---|---|---|
| TypeScript strict | pass | `pnpm typecheck` |
| Full unit suite (local, Node 22.22.1) | 4,401 files passed, 1 skipped; 51,320 tests passed, 1 expected failure, 17 skipped; **0 failed** | `evidence/raw/53-unit-final-after-fixes.log` |
| CI verify shards | 10/10 green | CI run `47748743544` (and final `912c1fb` run) |
| Database invariants | CI `invariants-alcance` and both PostgreSQL major jobs green | final CI run |
| E2E | 8/8 parts green, including English fresh onboarding | E2E run `47748743516`; final release run |
| Docker app image gate | passed | `publish-image.yml` run `47748743615` |
| English screenshots | real, from CI | `docs/assets/screenshots/` |

## 4. Security release evidence retained

- The v1.0.1 finding remains documented in
  [`docs/security/nextjs-build-keys.md`](../security/nextjs-build-keys.md).
- The published-image verification workflow proves, against the published app
  image, that `getActionEncryptionKey()` selects the **installation runtime key**
  over the manifest key, with two distinct keys and an AES-GCM round trip:
  `verify-published-images` run `47716404278`, job
  “Published app resolves its own runtime key” — success.
- The same verification workflow boots the published WaCalls image on **amd64 and
  arm64** and checks `/healthz`:
  `verify-published-images` run `47716404278`, both smoke jobs — success.
- Image manifests for the app, worker, scheduler, voice agent and WaCalls include
  both amd64 and arm64 (`manifests` job, success).

## 5. Branding

- Source reference: `docs/brand/arcanex-official-monogram.png`.
- Transparent, light and dark variants; light wordmark; dark wordmark; square
  icon; social banner. The X geometry is the supplied artwork, not a redraw.
- The product mark is embedded as a data URI in the product components, so a
  reseller installation does not serve the Arcanex mark from `public/`.
- The official burgundy accent is applied to the public/login and onboarding
  surfaces; the calibrated semantic accessibility ramp remains intact elsewhere.
- Attribution and provenance remain in `LICENSE`, `NOTICE`, `UPSTREAM.md` and
  `TRADEMARKS.md`.

## 6. Distribution and installation

- `v1.0.2` is tagged and released; the app and WaCalls multi-arch images publish
  as `1.0.2` / `v1.0.2` and `stable`.
- `selfhost-kit/install.sh` installs from the release images; `update.sh` keeps
  the previous images for rollback and preserves the installation-specific
  Server Actions key.
- Back up with `selfhost-kit/backup.sh`; restore with
  `selfhost-kit/restore.sh <backup>`.
- The Next.js build-key assessment and residual risk are unchanged from v1.0.1.

## 7. Repository history and recovery

- Public history starts at the independent initial commit; no inherited branches
  or tags remain (only `v1.0.0`, `v1.0.1`, `v1.0.2`).
- Recovery archive: `backups/pre-independent-history-20261206/`, including the
  pre-rewrite bundle, public mirror bundle, bare mirror, checksums and README.
- No inherited tag was moved; `v1.0.0` and `v1.0.1` are immutable.

## 8. Known limits / not claimed

- No production instance was deployed; the evidence is local and CI.
- GDPR compliance is not claimed; the gap analysis remains open.
- Voice profiles still have partial production evidence; no Meta WhatsApp
  calling API integration and no per-tool human approval.
- The database update performed by `update.sh` is not atomic; a verified backup
  is required.
- Turkish and Chinese remain in construction.

## 9. Deferred/closed checks

The final pass intentionally did not weaken assertions to obtain green. Where a
legacy Portuguese-only selector met the English-by-default product, the test was
made language-aware or its fixture was pinned to the language it is meant to
exercise; the English default has its own dedicated proof.
