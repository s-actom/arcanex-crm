# Operations

- [Self-host kit](../../selfhost-kit/README.md) — install, update, backup, restore, diagnostics.
- [Updating from the origin](upstream-update.md) — reviewed update, exit codes (maintainers).
- [Internationalization](internationalization.md) — language, currency, time zone and regional gaps.
- [GDPR gap analysis](../security/gdpr-gap-analysis.md) — technical controls and remaining organizational work.
- [Deployment runbooks](../runbooks/) — deployment and recovery procedures (translation in progress).

## Core rules

- Installations use published, versioned images. Do not build on the operator's
  server as the normal path.
- Back up before touching the database. The database update is not atomic; the
  post-check verifies isolation policies and the image is rolled back on health
  failure, but a failed database update requires restoring the backup.
- Verify `https://<domain>/app` returns 307 after a deploy. A 200 on `/` alone is
  not proof that the application is routed correctly.
- Telemetry is disabled unless the operator configures their own Sentry DSN.
- Operators are responsible for host hardening, DNS, TLS, backups, retention and
  their legal obligations as data controllers.
