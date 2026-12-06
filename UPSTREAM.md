# Upstream provenance — Arcanex CRM

Arcanex CRM is an independent open-source project hosted at `https://github.com/s-actom/arcanex-crm`.

## Imported baseline

| Field | Value |
|---|---|
| Upstream repository | `https://github.com/melgarafael/DeskcommCRM` |
| Upstream license | MIT, Copyright (c) 2026 Rafael Melgaço |
| Imported commit | `0e2c123efc4792c0a8fa60e623e185cef40f3928` |
| Upstream release | `v1.138.0` |
| Import date | 2026-12-06 |
| Import method | Full clone for provenance, then a clean independent initial commit from the validated tree (no GitHub fork relationship) |
| Public history | One independent initial commit; the inherited 22,500-commit history is archived offline |
| Original tags | Preserved only in the offline recovery archive; the public repository starts at `v1.0.0` |

## What is independent

- Product identity, repository, documentation and release process.
- Container registry, image names and CI workflows.
- Installer and update defaults.
- Telemetry: no default DSN and no maintainer-controlled telemetry.
- Optional WaCalls image built from public MIT source under the Arcanex registry.
- Security, internationalization and GDPR workstreams.

## What is preserved for compatibility and legal compliance

- The MIT license and original copyright notice.
- Historical Git authorship and tags, preserved in the offline recovery archive rather than in the public history.
- Third-party licenses and notices.
- Database and API contracts where renaming would break installed data or integrations.
- The documented baseline-based database installation path.

## Relationship to Arcanex Voice

Arcanex Voice is a separate project. The two projects share a visual identity family but are technically independent: no shared database, no shared deployment, no runtime dependency. Integration, where it exists now or later, is through documented APIs and MCP contracts only.

## Verification

The full-history bundle used for the import is stored outside the public repository and can be verified with `git bundle verify`. The published repository is checked with the GitHub API for `fork: false` after creation.
