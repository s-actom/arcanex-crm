# Self-host kit — Arcanex CRM

This directory installs and operates Arcanex CRM on a Linux server with Docker.
The kit works on AMD64 and ARM64 and is not tied to a hosting provider.

> Prerequisites: a Linux server (Ubuntu 22.04/24.04 recommended), Docker with the
> Compose plugin, git, curl, openssl, a public domain, and either a Supabase
> project or a same-server Supabase deployment. Minimum 2 vCPU / 4 GB RAM;
> 8 GB RAM and 40+ GB disk are recommended for production.

## First install

From the repository root on the server:

```bash
bash selfhost-kit/install.sh
```

A new installation runs one published release. Before creating anything, the
installer reads the latest `vX.Y.Z` tag, checks its five images
(app, worker, scheduler, voice agent, and WaCalls, whose tag carries the `v`) and moves a clean
clone of the main branch to that tag. If the registry confirms that one of those
images does not exist yet, it installs the newest older release that has all five and
says so (update later with `update.sh`). Any other registry error stops it, and a
version you chose is never swapped. To choose a version, check its tag out first;
to run unpublished code, set `ARCANEX_BUILD_LOCAL=1` (images are built here). Other
branches, local changes or local commits are never touched: the installer stops and
says why. An existing installation never changes version here; use `update.sh`.

The installer asks where you will use the CRM:

1. **On this computer.** No domain and no Supabase account. The CRM answers only
   on `http://crm.localhost:3090`. `bash selfhost-kit/install.sh --local` goes
   straight here, and `CRM_LOCAL_PORT` changes the port.
2. **On a server with your domain.** Supabase runs on the same server and Caddy
   obtains the HTTPS certificate.
3. **With an existing Supabase project** and a domain.

It then asks only for values it cannot discover, generates secrets, writes
`.env`, starts the stack, and verifies health. On macOS and Windows use
`mac.sh` and `windows.ps1` in this directory: [On your own
computer](../README.md#on-your-own-computer).

Docker Hub limits anonymous downloads to 100 per hour for each internet
connection. If the installer reports that limit, wait an hour or run
`docker login` with a free account, then run the same command again.

### Dutch installation and updates

Version 1.4.0 supports Nederlands for Belgium and the Netherlands. Use Bash 4.4
or later for Dutch terminal messages. To install locally with Dutch as the
initial CRM language and the language of the installer, run the following.

```bash
ARCANEX_IDIOMA_CLI=nl APP_LOCALE=nl bash selfhost-kit/install.sh --local
```

On an existing v1.3.3 installation, run `bash selfhost-kit/update.sh` from the
installation directory. The updater applies the database changes. Select
Nederlands in your profile or organization settings. The update preserves
existing pipelines, currency, country and time zone.

### Non-interactive install

```bash
cp .env.selfhost.example .env
# edit .env
bash selfhost-kit/install.sh --yes
```

Never commit `.env`, dumps, credentials or customer data.

### Omit the host-side clone

An already installed server can pull the published images directly. Use a
versioned tag, not a floating tag, and check out the same tag (`git checkout vX.Y.Z`)
before copying `.env`, with that number in every `*_IMAGE` (`VOICE_AGENT_IMAGE` included;
`WACALLS_IMAGE` tags carry the `v`, as in `:vX.Y.Z`):

```bash
docker compose -f docker-compose.prod.yml --env-file .env pull
docker compose -f docker-compose.prod.yml --env-file .env up -d
```

## Server that already has a reverse proxy

If the server already uses ports 80/443 (Hostinger, Coolify, Dokploy, CapRover,
Traefik, nginx-proxy-manager), pass the matching overlay together with the base
compose file:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.traefik.yml --env-file .env up -d app
```

Omitting the overlay recreates the container without routing labels; the host
proxy then returns 404 even though the container is healthy. Check that
`https://<domain>/` returns 200 and `https://<domain>/app` returns 307.

For a server behind NAT, use the Cloudflare tunnel overlay instead:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.cloudflared.yml --env-file .env up -d
```

## Supabase

Two supported paths:

1. **Hosted Supabase project** — create a project, enable the required
   extensions (`vector`, `citext`, `pg_trgm`, `pgcrypto`, `uuid-ossp`) and use
   the session pooler connection string. The installer validates the connection.
2. **Supabase on the same server** — `selfhost-kit/install-single-server.sh`
   provisions the database and the application stack. This path needs more RAM
   and disk and is intended for new installations only.

Apply `supabase/baseline.sql`, not the historical migration chain. The baseline
is the supported fresh-install artifact.

## Operations

| Script | Purpose |
|---|---|
| `install.sh` | Install or reconfigure the stack |
| `update.sh` | Back up, pull a versioned release, re-apply the baseline, verify health, roll back on failure |
| `backup.sh` | Database dump, WhatsApp session snapshot and attachments |
| `restore.sh` | Restore a backup into an empty database |
| `healthcheck.sh` | Diagnose the running stack |
| `diagnostico.sh` | Collect diagnostics for support |
| `agent.sh` | Host-side update/heartbeat agent used by the update screen |
| `change-email.sh` | Change the owner's login e-mail |
| `reset-mfa.sh` | Reset MFA for the owner account |
| `reset-password.sh` | Set a new password and end the open sessions |
| `start.sh` | Interactive pre-install guidance |
| `uninstall-docker.sh` | Remove only this Compose project's containers, volumes and networks |

When someone loses their authenticator, run `reset-mfa.sh`; do not delete the factor in the
Supabase dashboard. The dashboard removes the factor only: password-only sessions stay alive,
start reading and writing everything, and keep renewing. The script also ends the sessions and the
access already issued.

Updates require a published image for the target architecture. The update path
backs up the database before touching it, checks that policy/isolation objects
survived, and restores the previous image if health checks fail. A failed
database update is **not** automatically rolled back; restore from the backup if
the post-check fails.

## Disk, retention and images

Backups are kept per destination by count (`BACKUP_KEEP`, default 14). The
update script prunes old images but never removes volumes or unrelated Docker
resources. Run `df -h` before an update on a small disk.

## Scheduled backup

`install.sh` puts a nightly `scheduled-backup.sh` line in the host crontab, and an
installation that only updates gets it from the update agent. A failed or missing
copy is shown to the installation owner in the app (sidebar footer and the update
screen) and by `healthcheck.sh`.

```bash
bash selfhost-kit/scheduled-backup.sh            # run now, as the schedule does
bash selfhost-kit/scheduled-backup.sh --weekly   # Sundays (lighter on a paid egress quota)
bash selfhost-kit/scheduled-backup.sh --off      # turn the schedule off (--daily turns it back on)
```

A `backup.sh` line you added to the crontab yourself is left as it is, and no
second one is added.

## Security notes

- Backups are written with owner-only permissions but are **not encrypted** by
  default. Protect the host and copy backups to storage you control.
- Telemetry is disabled unless the operator configures their own Sentry DSN.
- Keep `INTERNAL_SECRET`, Supabase service credentials and AI keys out of
  shell history, issues and logs.
- Verify that `https://<domain>/app` returns 307 after every deploy; a 200 for `/`
  alone does not prove the application is behind the proxy.

## Support

Use GitHub Discussions for installation questions and the issue tracker for
reproducible defects. Report security issues privately through GitHub Security
Advisories; see [`../SECURITY.md`](../SECURITY.md).


## Custom Caddy sites

The Caddy container imports every file in `caddy-sites/`. To add a site without
editing a versioned file:

```bash
cat > caddy-sites/example.caddy <<'CADDY'
example.com {
  reverse_proxy app:3000
}
CADDY
docker compose -f docker-compose.prod.yml exec caddy caddy validate --config /etc/caddy/Caddyfile
docker compose -f docker-compose.prod.yml exec caddy caddy reload --config /etc/caddy/Caddyfile
```

Attach the extra service to the Compose network named
`<nome-do-projeto>_caddy-sites` so the Caddy container can resolve it. Do not
attach it to the CRM's internal network and do not publish a second port for the
application: the Caddy proxy is the only public HTTP entry point.

## Supabase TLS certificate

If your Supabase project presents a private or self-signed CA, set
`SUPABASE_SSL_ROOT_CERT` in `.env` to the path of the CA file on the host
(for example `/root/certs/prod-ca-2021.crt`). The installer and update scripts
pass that file to PostgreSQL and to the Supabase clients; without it, the
database probe fails with a certificate-verification error instead of a
password error. Keep the CA outside the checkout and make it readable by the
operator only.

## Reverse proxy on a single server

`install-single-server.sh` does not detect the host proxy. It writes
`REVERSE_PROXY=caddy` to `.env` unless the variable is already in the environment, so
the kit's Caddy would compete with a hosting panel's Traefik for ports 80 and 443.
Declare it on the command line; editing `.env` is not enough, because the script rewrites it:

- `REVERSE_PROXY=traefik`: the hosting panel's Traefik publishes the site;
- `TRAEFIK_NETWORK=<proxy network>`: the Docker network where Traefik reaches the database
  APIs (Coolify, Dokploy). Leave it out when Traefik runs with `--network host`.

`REVERSE_PROXY=cloudflared` is refused here: the Supabase APIs depend on Caddy, and the
tunnel only works with a hosted Supabase project.

## Restoring a backup

`restore.sh` only restores into an **empty** database. The app, the worker, the scheduler,
the voice agent (when it was running) and the database API stay stopped while it runs. After
loading the data it re-applies `baseline.sql`, checks the database access rules and starts the
system only when they match.

**Into another Supabase project.** Point `.env` at the new, empty project before running
`restore.sh`. Four lines change: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_DB_URL`. If `SUPABASE_DB_ADMIN_URL` or
`SUPABASE_SERVER_URL` is filled in, it has to lead to the new project as well. Keep every other
line, above all `AI_CRED_AES_KEY` and `INTERNAL_SECRET`.

**Back into the same project**, when only the CRM's tables were lost. The accounts that are
still there stay as they are now: password, second factor and ways to sign in. The ones deleted
after the copy come back as they were in it, and the screen names them. When a new account has the
e-mail of one in the copy, nothing is loaded until you delete the new one. Nothing else of
the login service comes from the copy: a session that was ended since, or a link that was used,
does not work again. Whoever you removed on
purpose after the copy has to be removed again. `backup.sh` makes no copy of a database without the
CRM's tables, and deletes none of the older ones.

**Restore only files you trust.** A backup is SQL that runs with database-owner power.
`restore.sh` loads it in psql's restricted mode, which refuses psql commands (`\!`, `\i`,
`\copy`), but the SQL itself still runs. At the end it lists the policies and the anonymous or
signed-in permissions that the product does not declare: check that each one is yours.

A backup closes the door on itself: its first statements remove `USAGE` on the `public`
schema, and the source's `GRANT`/`REVOKE` lines come back at the very end, so a load that
stops halfway stays closed. `restore.sh` runs that fence on its own first and loads nothing
if anonymous or signed-in users can still use the schema. A file that does not reach its
end mark is refused (for a backup without that mark, the final line pg_dump writes is
required instead). `baseline.sql` is re-applied in every case, without its own `GRANT USAGE`
to anonymous and signed-in users; the schema opens only after the access checks pass.

A copy that `update.sh` takes while the access is closed is marked, and restoring it does not
open anything by itself: run `update.sh --force` to finish.

Backups and restores exclude each other (same lock as between two backups): a
scheduled copy waits for a running restore, `backup.sh` exits non-zero if it cannot copy,
and a restore waits for a running copy
(`RESTORE_ESPERA_BACKUP` seconds, default 600) or stops before touching anything. After a
restore that did not finish, `backup.sh` refuses to copy and nothing old is pruned until
`update.sh --force` completes it.

The WhatsApp sessions and the attachments come back after the database and before the system is
turned on. If the restore stops there, repeat the same command (or run `update.sh`): it does only
what is missing. If one of those files is lost for good, `ARCANEX_SEM_ARQUIVOS=1 bash
selfhost-kit/update.sh` finishes without it. When the copy has WhatsApp sessions, WAHA is off during
the whole restore, together with the CRM: what arrives waits in WhatsApp. If a number asks for the
QR code again, read it in Channels.

**What a copy does not carry.** `.env`: keep it outside the server, because `AI_CRED_AES_KEY` and
`INTERNAL_SECRET` exist only there. Without them, on another server, these have to be filled in again
in the CRM: the AI keys, the external database, MCP and telephony passwords, the Resend account, the
installation's `RESEND_API_KEY` and `SMTP_PASS`, and the recovery codes of two-step verification.
Or copy those two keys from the old `.env`. `restore.sh` checks this at the end and says what to do;
the recovery codes cannot be checked, so it always mentions them.
With a hosted Supabase project, the attachments: they stay in that project's Storage.

**Encryption keys.** The keys that open the CPFs and the tokens of channels and shops travel in the
database copy (`private.app_secrets`). The key in the database always stays: `install.sh` and
`update.sh` make `.env` follow it and keep the one `.env` had as `<NAME>_ANTES_<date>`. If an older
version of the kit replaced the right key, write that key in `.env` and run
`ARCANEX_CHAVE_DO_ENV=1 bash selfhost-kit/update.sh --force`: it goes into the database, and the
one that was there is kept in the same table under another name. The update says whether it replaced
the key, and that name.

**Backups taken before this** carry no permissions. `restore.sh` detects them, closes the
door with `_fecho-do-restauro-antigo.sql` and, after the baseline, removes anonymous and
signed-in access from the tables, views, sequences and functions in `public` that the product does
not declare. The screen names each one: grant again only what it needs, and turn row level
security on first, because without it a table opens every row to anybody signed in. Always prefer
`restore.sh`. If you must load an old backup by hand, run these from the project folder, in this
order, against an empty database:

```bash
psql "$DB_URL" -v ON_ERROR_STOP=1 -f selfhost-kit/_fecho-do-restauro-antigo.sql   # mandatory, BEFORE the data
gunzip -c backups/db-<date>.sql.gz | psql "$DB_URL"
# mandatory: the baseline WITHOUT the two lines that would open the schema early
grep -vE '^GRANT USAGE ON SCHEMA "public" TO "(anon|authenticated)";' supabase/baseline.sql | psql "$DB_URL"
# must return no rows:
psql "$DB_URL" -tAc "select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace and prosecdef and has_function_privilege('anon', oid, 'execute')"
# only when the query above returned nothing, open the schema:
psql "$DB_URL" -c 'grant usage on schema public to public, anon, authenticated'
```

By hand, objects you created yourself in `public` stay open to signed-in users: review them.
