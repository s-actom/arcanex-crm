# Showcase assets

- `showcase/*.webp` — synthetic product views. Desktop captures are trimmed to the
  content area so pre-release build-status labels and the application sidebar are
  not part of the current product presentation. The pre-release video, GIF and
  earlier captures are kept under `../history/showcase/` or in the repository history.
- `screenshots/login.png` — the English default login, captured on a fresh E2E
  installation.
- `screenshots/onboarding-welcome.png`, `agent-training.png`,
  `pipeline-builder.png`, `onboarding-complete.png`, `app-dashboard.png` — real
  English screens from `tests/e2e/english-fresh-onboarding.spec.ts` in GitHub
  Actions, against a fresh PostgreSQL/Supabase stack. The organization and
  people are synthetic test fixtures.
- `../brand/og-social-preview.png` — rendered from
  `../brand/og-card.html` with the official X monogram and burgundy/gold palette.
- `../architecture/overview.svg` — editable architecture map.

No customer data is present. Images are distributed under the project's MIT
license; product names and logos remain subject to `../../TRADEMARKS.md`.
