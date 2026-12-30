/**
 * An installation on disk for the kit scripts to work on: a clone with the published version
 * (v0.8.0, reconstructed in the disposable clone), this working tree (v0.9.0) and one commit above it (v0.9.1), an .env and a
 * real database. Docker is a double that keeps the state of each service and hands psql to the kit's
 * own client, on the test database; cron, curl, flock, uname and the backup are doubles too. The
 * scripts, git and the database are real.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const OLD = process.env.KIT_PUBLISHED ?? "7779c570fdc75530e01351449d4bca913abc450c";
const container = process.env.TEST_DB_CONTAINER ?? "";

/** The kit brings its own client, 17, whatever the server is. One container with it serves every call of a file. */
export const kitClient = `${container}-client-${randomBytes(4).toString("hex")}`;
let clientIsOn = false;
/** Installations that still use that client: the last one to go turns it off. */
let inUse = 0;
export const startKitClient = () => {
  if (!clientIsOn) execFileSync("docker", ["run", "-d", "--rm", "--name", kitClient, "--network", `container:${container}`, "postgres:17-alpine", "sleep", "7200"]);
  clientIsOn = true;
};
export const stopKitClient = () => {
  spawnSync("docker", ["rm", "-f", kitClient]);
  clientIsOn = false;
};

/**
 * CUT is a pattern over the arguments of docker: the first call that matches (CUT_NTH: that one) kills
 * the script, with nothing else warned. CUT_WHEN says if the call itself happens: `before` (no), `after` (yes) or
 * `alive` (it is under way, and survives the script).
 */
const DOCKER = `#!/usr/bin/env bash
: "\${KIT_STATE:=@STATE@}" "\${REAL_DOCKER:=@DOCKER@}"   # the kit calls the bundled Supabase with a clean environment
[ -n "\${KIT_PID:-}" ] || . "$KIT_STATE/asked"
S="$KIT_STATE/services"
printf '%s\\n' "$(tr '\\n' ' ' <<<"$*" | cut -c1-400)" >> "$KIT_STATE/calls"
cut_now=""
if [ -n "\${CUT:-}" ] && [[ "$*" == $CUT ]] && echo >> "$KIT_STATE/cut-calls" && [ "$(wc -l < "$KIT_STATE/cut-calls")" -ge "\${CUT_NTH:-1}" ] && mkdir "$KIT_STATE/cut" 2>/dev/null; then cut_now="\${CUT_WHEN:-before}"; fi
[ "$cut_now" != before ] || { kill -9 "$KIT_PID"; exit 137; }
set_state() { printf '%s\\n' "$1" > "$S/$2"; }
# With its hook on and no function in the database, the login service refuses everybody.
locked_out() {
  grep -q 'HOOK_MFA_VERIFICATION_ATTEMPT_ENABLED: "true"' "$KIT_STATE/login" 2>/dev/null || return 0
  [ "$("$REAL_DOCKER" exec "$TEST_DB_CONTAINER" psql -U postgres -d "$DB_NAME" -tAc "select to_regprocedure('public.fn_limite_de_tentativas_do_auth(jsonb)') is null")" != t ] || echo "$1" >> "$KIT_STATE/locked-out"
}
# Compose itself says what the settings of each service are; like the real \`up\`, only a service
# whose settings changed is created again.
supabase() {
  [ "\${1:-}" = up ] || { "$REAL_DOCKER" compose "$@"; return; }
  shift; while [ "\${1#-}" != "\${1:-}" ]; do shift; done
  [ -z "\${LOGIN_STAYS:-}" ] || [ "$*" != auth ] || return 1
  [ $# -gt 0 ] || : > "$KIT_STATE/database-up"
  local s hash
  "$REAL_DOCKER" compose config --hash '*' | while read -r s hash; do
    [ $# -eq 0 ] || [[ " $* " == *" $s "* ]] || continue
    [ "$(cat "$KIT_STATE/supabase/$s" 2>/dev/null)" != "$hash" ] || continue
    printf '%s\n' "$hash" > "$KIT_STATE/supabase/$s"; printf '%s\n' "$s" >> "$KIT_STATE/recreated"
    [ "$s" != auth ] || "$REAL_DOCKER" compose config auth > "$KIT_STATE/login"
    [ "$s" != auth ] || locked_out "auth created"
    [ "$s" != auth ] || sed -n 's/.*HOOK_MFA_VERIFICATION_ATTEMPT_ENABLED: "\\{0,1\\}\\([a-z]*\\).*/\\1/p' "$KIT_STATE/login" >> "$KIT_STATE/brakes"
  done
}
# The voice agent has a profile: Compose names it only when that is on, in the .env or for the call.
services() {
  ls "$S" | grep -v '^supabase-' | { [[ "\${COMPOSE_PROFILES-$(sed -n 's/^COMPOSE_PROFILES=//p' .env)}" == *telefonia* ]] && cat || grep -vx voice-agent; }
}
waha_image() { printf '%s' "\${WAHA_IMAGE:-$(sed -n 's/^WAHA_IMAGE=//p' .env)}" | grep . || grep -o 'devlikeapro/waha:[^}]*' docker-compose.prod.yml | tail -n 1; }
# What makes Compose create a service again: its block of the file, and its image.
hash_of() {
  { if [ "$1" = waha ]; then waha_image; else echo "\${APP_IMAGE:-$(sed -n 's/^APP_IMAGE=//p' .env)}"; fi
    awk -v s="  $1:" '$0 == s { on = 1; next } /^  [a-z]/ { on = 0 } on && !/^ *(#|image:)/' docker-compose.prod.yml; } | cksum | tr -d ' '
}
changed() { ! grep -qs '^running' "$S/$1" || [ "$(cat "$KIT_STATE/hash-$1")" != "$(hash_of "$1")" ]; }
real() {
  case "$PWD/\${1:-}" in */.runtime/supabase/compose) shift; supabase "$@"; return ;; esac
  case "\${1:-}" in
    run)
      shift; local mounts=() args=() file="" stdin="" m
      while [ $# -gt 0 ]; do case "$1" in
        -i) stdin=1; shift ;;
        --rm|-d) shift ;;
        -v) mounts+=("$2"); shift 2 ;;
        --name) [ "$2" != arcanex-manutencao ] || : > "$KIT_STATE/notice"; shift 2 ;;
        --mount) m="$(sed 's/.*source=//; s/,target=.*//' <<<"$2" | tr -d '\\042')"; mounts+=("$m:/data"); shift 2 ;;
        -e|--network|--network-alias|--label|--entrypoint|--log-driver) shift 2 ;;
        *) break ;;
      esac; done
      # A script over a volume (/data) and a folder of files (/in) runs here, in their place.
      if [ "\${2:-}" = sh ] && [ "\${5:-}" != psql ]; then
        [ -z "\${NO_ALPINE:-}" ] || { echo 'docker: Error response from daemon: Get "https://registry-1.docker.io/v2/": dial tcp: i/o timeout' >&2; return 125; }
        local data="" in="" script="$4"
        for m in \${mounts[@]+"\${mounts[@]}"}; do case "$m" in *:/data) data="\${m%:/data}" ;; *:/in:ro) in="\${m%:/in:ro}" ;; esac; done
        [ -n "$data" ] && [ -n "$in" ] || return 0
        case "$data" in /*) ;; *) data="$KIT_STATE/volumes/$data" ;; esac
        mkdir -p "$data"; script="\${script//\\/data/$data}"; script="\${script//\\/in\\//$in/}"
        sh -c "$script" "\${@:5}"; return
      fi
      # The copy of a volume or folder (/data) is a real archive: the kit reads it back before keeping it.
      if [ "\${2:-}" = tar ] && [ "\${#mounts[@]}" -gt 0 ]; then
        m="\${mounts[0]%:ro}"; m="\${m%:/data}"; case "$m" in /*) ;; *) m="$KIT_STATE/volumes/$m"; mkdir -p "$m" ;; esac
        # Compressed apart: the tar of macOS pads its own gzip with zeros, which gunzip there reports as damage.
        ( set -o pipefail; COPYFILE_DISABLE=1 tar cf - -C "$m" . | gzip -c ); return
      fi
      # \`sh -c <script> psql <url> <args>\` is psql too: the script runs as the kit wrote it.
      local tool=()
      if [ "\${2:-}" = sh ] && [ "\${5:-}" = psql ]; then tool=(sh -c "$4" psql); shift 4
      else case "\${2:-}" in psql|pg_dump) tool=("$2"); shift ;; *) return 0 ;; esac; fi
      shift 2
      [ -z "\${DB_SILENT:-}" ] || { [ "$DB_SILENT" = until-up ] && [ -f "$KIT_STATE/database-up" ]; } || { [ "$DB_SILENT" = after-apply ] && [ ! -f "$KIT_STATE/applied" ]; } || { [[ "$DB_SILENT" = \\** ]] && [[ "$*" != $DB_SILENT ]]; } || { echo 'psql: error: connection to server failed' >&2; return 2; }
      if [ -n "\${BEFORE_APPLY:-}" ] && [ "$*" = "-qtA -f -" ]; then
        "$REAL_DOCKER" exec "$TEST_DB_CONTAINER" psql -U postgres -d "$DB_NAME" -qc "$BEFORE_APPLY" >/dev/null
      fi
      while [ $# -gt 0 ]; do
        for m in \${mounts[@]+"\${mounts[@]}"}; do
          if [ "$1" = -f ] && [[ "$m" == *":$2:ro" ]]; then file="\${m%":$2:ro"}"; set -- -f - "\${@:3}"; fi
        done
        args+=("$1"); shift
      done
      if [ -n "$file" ]; then exec < "$file"; elif [ -z "$stdin" ]; then exec < /dev/null; fi
      [ "\${args[*]-}" != "-qtA -f -" ] || trap ': > "$KIT_STATE/applied"' EXIT
      "$REAL_DOCKER" exec -i -e PGOPTIONS ${kitClient} "\${tool[@]}" -h 127.0.0.1 -U "\${DB_USER:-postgres}" -d "$DB_NAME" \${args[@]+"\${args[@]}"} ;;
    compose)
      shift; while [ "\${1:-}" = -f ]; do shift 2; done
      local what="\${1:-}" s image; shift || true
      case "$what" in
        config) if [ "\${1:-}" = --hash ]; then echo "$2 $(hash_of "$2")"; else services; fi ;;
        ps) for s in $(ls "$S" | grep -v '^supabase-'); do echo "$s $(cut -d' ' -f1 "$S/$s")"; done ;;
        images) cut -d' ' -f2 "$S/app" ;;
        stop) for s in "$@"; do [ ! -f "$S/$s" ] || set_state "exited $(cut -d' ' -f2 "$S/$s")" "$s"; done ;;
        pull) [ -z "\${NO_REGISTRY:-}" ] || return 1 ;;
        build) grep -q . .env && echo "$APP_VERSION $* $([ -f selfhost-kit/volta-so-codigo.sql ] || echo old files)" >> "$KIT_STATE/built" ;;
        up)
          s="$*"; while [ "\${1#-}" != "\${1:-}" ]; do shift; done
          image="\${APP_IMAGE:-$(sed -n 's/^APP_IMAGE=//p' .env)}"
          [ "\${image##*:}" != "\${UP_FAILS:-none}" ] || return 1
          case "$s" in *--force-recreate*caddy*) cksum < Caddyfile.single-server > "$KIT_STATE/caddyfile" ;; esac
          [ $# -gt 0 ] || set -- $(services)
          # Like Compose: the app brings what it depends on, unless told not to.
          case " $s " in *" --no-deps "*) ;; *) case " $* " in *" waha "*) ;; *" app "*) [ ! -f "$S/waha" ] || set -- "$@" waha ;; esac ;; esac
          case " $* " in *" app "*) [ ! -f "$KIT_STATE/notice" ] || : > "$KIT_STATE/notice-over-app" ;; esac
          case " $* " in *" app "*) locked_out "app started" ;; esac
          # Like Compose: WAHA is created again only when it changed. Was the app on, and did it stay on?
          case " $* " in *" waha "*) if changed waha; then
            case " $* " in *" app "*) ! changed app || s=off ;; *) s="" ;; esac; grep -q '^running' "$S/app" || s=off
            echo "app $([ "$s" = off ] && echo off || echo on), $([ -f "$KIT_STATE/notice" ] && echo page || echo no page)" >> "$KIT_STATE/waha-created"
            hash_of waha > "$KIT_STATE/hash-waha"; waha_image > "$KIT_STATE/waha-image"; echo "\${NUMBERS_BACK_AFTER:-1}" > "$KIT_STATE/numbers"
          fi ;; esac
          case " $* " in *" app "*) hash_of app > "$KIT_STATE/hash-app" ;; esac
          for s in "$@"; do set_state "running \${image##*:}" "$s"; done ;;
        exec)
          # What the app does with its own settings, done with the Node of here.
          case "$*" in *api/sessions*)
            grep -q '^running' "$S/app" || return 1
            s="$(cat "$KIT_STATE/numbers")"; [ "$s" -gt 0 ] || { echo 1; return; }
            echo $((s - 1)) > "$KIT_STATE/numbers"; [ "$s" = 1 ] || return 1; echo 0; return ;;
          esac
          case "$*" in *aes-256-gcm*)
            grep -q '^running' "$S/app" || return 1
            AI_CRED_AES_KEY="$(grep '^AI_CRED_AES_KEY=' .env | tail -n 1 | cut -d= -f2- | tr -d '"')" node -e "\${@: -1}"; return ;;
          esac
          s="$(cat "$S/app")"
          [ "\${s%% *}" = running ] || return 1
          [ "\${s##* }" != "\${SICK:-none}" ] || return 1
          printf 'healthy\\n{"data":{"status":"healthy","version":"%s","checks":{"supabase":{"status":"ok","latency_ms":1}}}}\\n' "\${s##* }" ;;
      esac ;;
    inspect) case "$*" in *config-hash*) echo "$(cat "$KIT_STATE/hash-waha") image" ;; esac ;;
    ps)
      case "$*" in *service=waha*) ! grep -qs '^running' "$S/waha" || cksum < "$KIT_STATE/hash-waha" | tr -d ' '; return ;; esac
      for s in "$S"/*; do [ "$(cut -d' ' -f1 "$s")" != running ] || basename "$s"; done ;;
    stop|start)
      what="$1"; shift
      for s in "$@"; do [ ! -f "$S/$s" ] || set_state "$([ "$what" = stop ] && echo exited || echo running) -" "$s"; done ;;
    rm) case "$*" in *arcanex-manutencao*) rm -f "$KIT_STATE/notice" ;; esac ;;
    image) case "$*" in *'{{.Id}}'*) echo image; return ;; esac
      [ -z "\${NO_REGISTRY:-}" ] || return 1; [ -z "\${UP_TO_DATE:-}" ] || echo app@sha256:0 ;;
  esac
}
case "$cut_now" in
  after) real "$@"; rc=$?; kill -9 "$KIT_PID"; exit "$rc" ;;
  alive) real "$@" <&0 & sleep "\${CUT_AFTER_S:-3}"; kill -9 "$KIT_PID"; wait; exit 137 ;;
esac
real "$@"
`;

/** `git checkout` cut before it starts, after some files are written (as a kill leaves them) or at the end. */
const GIT = `#!/usr/bin/env bash
if [ -n "\${CUT_GIT:-}" ] && [ "\${1:-}" = checkout ] && [ "\${*: -1}" = "\${CUT_GIT_TO:-}" ] && mkdir "$KIT_STATE/cut" 2>/dev/null; then
  case "$CUT_GIT" in
    half)
      "$REAL_GIT" diff --name-only --diff-filter=D HEAD "$CUT_GIT_TO" -- selfhost-kit | xargs rm -f
      "$REAL_GIT" show "$CUT_GIT_TO:selfhost-kit/_common.sh" > selfhost-kit/_common.sh
      "$REAL_GIT" show "$CUT_GIT_TO:selfhost-kit/restore.sh" | head -c 3000 > selfhost-kit/restore.sh
      : > .git/index.lock ;;
    after) "$REAL_GIT" "$@" ;;
  esac
  kill -9 "$KIT_PID"; exit 137
fi
exec "$REAL_GIT" "$@"
`;

/** The login service of Supabase as measured with GoTrue v2.196.0: what it refuses, and how. */
const LOGIN = `
let body = "";
process.stdin.on("data", (d) => (body += d)).on("end", () => {
  const say = (code, answer) => process.stdout.write(JSON.stringify(answer) + (process.argv[2] ? "\\n" + code : ""));
  let sent;
  try { sent = JSON.parse(body); } catch { return say(400, { code: 400, error_code: "bad_json", msg: "Could not parse request body as JSON" }); }
  if (Buffer.byteLength(sent.password) > 72) return say(500, { code: 500, error_code: "unexpected_failure", msg: "Unexpected failure, please check server logs for more information" });
  if (sent.password === process.env.LOGIN_REFUSES) return say(422, { code: 422, error_code: "weak_password", msg: "Password is known to be weak and easy to guess, please choose a different one." });
  require("fs").writeFileSync(process.env.KIT_STATE + "/account", body);
  say(200, { id: "x" });
});`;
/** The release page, and a Supabase that answers. */
const CURL = `#!/usr/bin/env bash
w=""; [[ "$*" != *http_code* ]] || w=1
case "$*" in
  # The panel: PANEL_ASKS is the version somebody asked for on the screen.
  */api/v1/system/agent*)
    printf '%s\\n' "$*" | grep -o '"status":"[a-z_]*"' >> "$KIT_STATE/told"
    [ -z "\${PANEL_ASKS:-}" ] || printf '{"data":{"update_requested":true,"run_id":"r1","to_version":"%s"}}\\n' "$PANEL_ASKS"; printf 200 ;;
  */auth/v1/verify*) printf '{"msg":"Verify requires a verification type"}\\n400' ;;
  *"/auth/v1/admin/users?"*) printf 200 ;;
  */auth/v1/admin/users*)
    rm -f "$KIT_STATE/account"; node "$KIT_STATE/login.cjs" $w
    [ ! -f "$KIT_STATE/account" ] || "$REAL_DOCKER" exec "$TEST_DB_CONTAINER" psql -U postgres -d "$DB_NAME" -qc \\
      "insert into auth.users (id, email) values (gen_random_uuid(), 'owner@example.com') on conflict do nothing" ;;
  *http_code*) printf 200 ;;
  *) printf '{"tag_name":"v0.9.0"}\\n' ;;
esac
`;

function sh(cmd: string, args: string[], cwd: string): string {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}
export function psql(database: string, script: string): string {
  return execFileSync("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-qAt", "-v", "ON_ERROR_STOP=1"], {
    input: script,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

export type Run = { status: number | null; signal: NodeJS.Signals | null; out: string };

export class Installation {
  readonly work = mkdtempSync(join(tmpdir(), "kit-bench-"));
  readonly repo = join(this.work, "arcanex-crm");
  private readonly bin = join(this.work, "bin");
  readonly state = join(this.work, "state");
  private readonly source = process.cwd();

  constructor(readonly db: string) {
    startKitClient();
    inUse += 1;
    mkdirSync(this.bin);
    mkdirSync(join(this.state, "services"), { recursive: true });
    const doubles: Record<string, string> = {
      docker: DOCKER.replace("@STATE@", this.state).replace("@DOCKER@", sh("bash", ["-c", "command -v docker"], this.work)),
      git: GIT,
      crontab: '#!/bin/sh\n[ "$1" = "-" ] && cat >/dev/null\nexit 0\n',
      flock: "#!/bin/sh\nexit 0\n",
      awk: `#!/bin/sh\ncase "$*" in */proc/meminfo) echo 8000000 ;; *) exec '${sh("bash", ["-c", "command -v awk"], this.work).replaceAll("'", "'\\''")}' "$@" ;; esac\n`,
      curl: CURL,
      uname: '#!/bin/sh\n[ "$*" = "-m" ] && { echo x86_64; exit 0; }\nexec /usr/bin/uname "$@"\n',
    };
    writeFileSync(join(this.state, "login.cjs"), LOGIN);
    for (const [name, body] of Object.entries(doubles)) {
      writeFileSync(join(this.bin, name), body);
      chmodSync(join(this.bin, name), 0o755);
    }
    sh("git", ["clone", "--quiet", "--shared", "--no-checkout", this.source, this.repo], this.work);
    this.git("remote", "set-url", "origin", this.repo);
    const backup = () => writeFileSync(join(this.repo, "selfhost-kit/backup.sh"), "#!/usr/bin/env bash\nexit 0\n");
    const commit = (tag: string, message: string) => {
      this.git("commit", "--quiet", "--no-verify", "--allow-empty", "-m", message);
      this.git("tag", "-f", tag);
    };
    this.git("checkout", "--quiet", "--detach", OLD);
    if (process.env.KIT_PUBLISHED === undefined) {
      // Test-only delta from v1.3.3 to 07209adc89, the version before the rollback: the whole
      // selfhost-kit, its production Compose files, Caddyfile and .gitignore, and the schema. Whole,
      // because a file left at v1.3.3 is one that going back does not change. Only the repository and
      // image names are the current ones. Inspect with gzip -dc.
      execFileSync("git", ["apply", "--index", "-"], {
        cwd: this.repo,
        input: gunzipSync(readFileSync(join(this.source, "tests/fixtures/kit-legacy.patch.gz"))),
      });
    }
    backup();
    this.git("add", "selfhost-kit/backup.sh");
    commit("v0.8.0", "the published version");
    this.git("read-tree", "--reset", "-u", sh("git", ["rev-parse", "HEAD"], this.source));
    cpSync(join(this.source, process.env.KIT_UNDER_TEST ?? "selfhost-kit"), join(this.repo, "selfhost-kit"), { recursive: true });
    for (const f of ["supabase/baseline.sql", "docker-compose.prod.yml"]) cpSync(join(this.source, f), join(this.repo, f));
    backup();
    // What a version changes for the bundled Supabase: a setting of the login service, and the proxy.
    const settings = join(this.repo, "selfhost-kit/supabase-single-server.override.yml");
    writeFileSync(settings, readFileSync(settings, "utf8").replace("      GOTRUE_DISABLE_SIGNUP:", "      GOTRUE_BENCH: new\n      GOTRUE_DISABLE_SIGNUP:"));
    writeFileSync(join(this.repo, "Caddyfile.single-server"), `${readFileSync(join(this.source, "Caddyfile.single-server"), "utf8")}# this kit\n`);
    this.git("add", "-A", "selfhost-kit", "supabase/baseline.sql", "docker-compose.prod.yml", "Caddyfile.single-server");
    commit("v0.9.0", "this kit");
    for (const f of ["selfhost-kit/_common.sh", "selfhost-kit/restore.sh", "selfhost-kit/update.sh"]) {
      const text = readFileSync(join(this.repo, f), "utf8");
      writeFileSync(join(this.repo, f), text.replace("\n", "\n# the next version\n"));
    }
    this.git("add", "selfhost-kit");
    commit("v0.9.1", "the next one");
  }

  git(...args: string[]): string {
    return sh("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], this.repo);
  }

  /** The disk, the .env and the services as an installation of `tag` leaves them. */
  installed(tag: string, services: Record<string, string> = {}) {
    rmSync(join(this.repo, ".git/index.lock"), { force: true });
    this.git("checkout", "--quiet", "-f", tag);
    for (const f of readdirSync(this.repo)) if (/^\.arcanex-(em-curso|env-antes|acesso)|^\.update/.test(f)) rmSync(join(this.repo, f), { force: true });
    const version = tag.slice(1);
    // The installer writes the image of WAHA of its version in the .env.
    const wahaImage = this.file("selfhost-kit/_common.sh").match(/'(devlikeapro\/waha:latest-[\d.]+)'/)![1];
    writeFileSync(
      join(this.repo, ".env"),
      [
        ...["APP", "WORKER", "SCHEDULER", "VOICE_AGENT"].map((k) => `${k}_IMAGE=x/${k.toLowerCase()}:${version}`),
        `WAHA_IMAGE=${wahaImage}`,
        "SUPABASE_DB_URL=postgresql://x/y",
        "NEXT_PUBLIC_APP_URL=https://crm.example.com",
        "INTERNAL_SECRET=test",
        "NUVEMSHOP_OAUTH_ENCRYPTION_KEY=test",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    for (const f of ["services", "notice", "notice-over-app", "login", "locked-out", "applied", "built", "waha-created", "waha-image", "told"]) rmSync(join(this.state, f), { recursive: true, force: true });
    mkdirSync(join(this.state, "services"));
    const all = { app: "running", worker: "running", scheduler: "running", caddy: "running", waha: "running", "supabase-rest": "running", ...services };
    for (const [name, state] of Object.entries(all)) writeFileSync(join(this.state, "services", name), `${state} ${version}\n`);
    writeFileSync(join(this.state, "numbers"), "0\n");
    for (const name of ["app", "waha"]) {
      const hash = execFileSync(join(this.bin, "docker"), ["compose", "config", "--hash", name], { cwd: this.repo, encoding: "utf8", env: { ...process.env, KIT_PID: "0", KIT_STATE: this.state } });
      writeFileSync(join(this.state, `hash-${name}`), `${hash.trim().split(" ")[1]}\n`);
    }
  }

  /** The same installation with its own Supabase, as install-single-server.sh leaves it. */
  withBundledSupabase(tag: string) {
    const dir = join(this.repo, ".runtime/supabase");
    rmSync(dir, { recursive: true, force: true });
    for (const d of [dir, join(this.state, "supabase")]) mkdirSync(d, { recursive: true });
    const names = ["studio", "api-gw", "auth", "rest", "realtime", "storage", "imgproxy", "meta", "functions", "db", "supavisor"];
    writeFileSync(join(dir, "docker-compose.yml"), `services:\n${names.map((n) => `  ${n}: { image: "x/${n}:1", container_name: supabase-${n} }\n`).join("")}`);
    writeFileSync(join(dir, "docker-compose.arcanex.yml"), this.git("show", `${tag}:selfhost-kit/supabase-single-server.override.yml`) + "\n");
    writeFileSync(join(dir, ".env"), "COMPOSE_PROJECT_NAME=arcanex-crm-supabase\nCOMPOSE_FILE=docker-compose.yml:docker-compose.arcanex.yml\nSITE_URL=https://crm.example.com\nDISABLE_SIGNUP=false\nANON_KEY=sb_publishable_x\nSERVICE_ROLE_KEY=sb_secret_x\nPOSTGRES_PASSWORD=word\n");
    const ref = this.git("show", `${tag}:selfhost-kit/_common.sh`).match(/^SUPABASE_REF="?([^"\n]+)/m)![1];
    writeFileSync(join(dir, ".supabase-version"), `ref=${ref}\n`);
    writeFileSync(join(this.repo, ".env"), `${readFileSync(join(this.repo, ".env"), "utf8")}SINGLE_SERVER=1\n`);
    rmSync(join(this.state, "supabase"), { recursive: true });
    mkdirSync(join(this.state, "supabase"));
    writeFileSync(join(this.state, "asked"), `KIT_PID=0 DB_NAME=${this.db} TEST_DB_CONTAINER=${container}\n`);
    sh(join(this.bin, "docker"), ["compose", "up", "-d"], dir);
    this.recreated();
  }
  private copies = () => (existsSync(join(this.repo, "backups")) ? readdirSync(join(this.repo, "backups")).filter((f) => f.startsWith("db-")) : []);
  /** Runs the backup.sh of the working tree on this installation, and gives the file back. */
  async copy(): Promise<string> {
    const before = this.copies();
    const run = await this.run([join(this.source, "selfhost-kit/backup.sh")]);
    const made = this.copies().filter((f) => !before.includes(f));
    if (run.status !== 0 || made.length !== 1) throw new Error(run.out);
    return join(this.repo, "backups", made[0]!);
  }
  /** The services of the bundled Supabase that were created again since the last question. */
  recreated(): string[] {
    const file = join(this.state, "recreated");
    const names = existsSync(file) ? [...new Set(readFileSync(file, "utf8").trim().split("\n"))] : [];
    rmSync(file, { force: true });
    return names;
  }
  /** What the installer sent to create the first account. */
  account = () => readFileSync(join(this.state, "account"), "utf8");
  /** Adds answers to the .env, as an earlier run or the operator leaves them. */
  answers(values: Record<string, string>) {
    const quoted = Object.entries(values).map(([k, v]) => `${k}="${v.replace(/[\\"$`]/g, "\\$&")}"\n`);
    writeFileSync(join(this.repo, ".env"), this.file(".env") + quoted.join(""));
  }
  /** What the running login service was created with. */
  loginSettings = () => readFileSync(join(this.state, "login"), "utf8");
  /** When the hook of the second factor was on and the database had no function for it. */
  lockedOut = () => (existsSync(join(this.state, "locked-out")) ? readFileSync(join(this.state, "locked-out"), "utf8") : "");
  /** What each login service created since `brakeWas` had in that hook. */
  brakes = () => (existsSync(join(this.state, "brakes")) ? readFileSync(join(this.state, "brakes"), "utf8").trim().split("\n") : []);
  /** Changes a line of the .env, as an operator does. */
  setEnv(key: string, value: string) {
    writeFileSync(join(this.repo, ".env"), this.file(".env").replace(new RegExp(`^${key}=.*$`, "m"), `${key}=${value}`));
  }
  brake = () => this.loginSettings().match(/HOOK_MFA_VERIFICATION_ATTEMPT_ENABLED: "?(\w+)/)?.[1] ?? "none";
  /** The setting of the bundled Supabase, as an earlier run left it. */
  brakeWas(value: string) {
    const env = join(this.repo, ".runtime/supabase/.env");
    writeFileSync(env, `${readFileSync(env, "utf8")}LIMITE_DE_TENTATIVAS_NO_AUTH=${value}\n`);
    sh(join(this.bin, "docker"), ["compose", "up", "-d"], join(this.repo, ".runtime/supabase"));
    this.recreated();
    for (const f of ["locked-out", "brakes"]) rmSync(join(this.state, f), { force: true });
  }
  proxyHas = (tag: string) =>
    existsSync(join(this.state, "caddyfile")) &&
    readFileSync(join(this.state, "caddyfile"), "utf8") === execFileSync("cksum", { input: execFileSync("git", ["show", `${tag}:Caddyfile.single-server`], { cwd: this.repo }), encoding: "utf8" });

  /** What an operator types, with the script as the process that a cut kills. A path goes in the list form: it may have spaces. */
  run(command: string | string[], env: Record<string, string> = {}, input = ""): Promise<Run> {
    rmSync(join(this.state, "cut"), { recursive: true, force: true });
    for (const f of ["calls", "cut-calls", "database-up"]) rmSync(join(this.state, f), { force: true });
    const words = typeof command === "string" ? command.split(" ").filter(Boolean) : command;
    return new Promise((resolve) => {
      const child = spawn("bash", ["-c", 'export KIT_PID=$$; declare -p KIT_PID CUT CUT_NTH CUT_WHEN LOGIN_STAYS DB_NAME TEST_DB_CONTAINER > "$KIT_STATE/asked" 2>/dev/null; exec bash "$@"', "kit", ...words], {
        cwd: this.repo,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          PATH: `${this.bin}:${process.env.PATH}`,
          REAL_DOCKER: sh("bash", ["-c", "command -v docker"], this.work),
          REAL_GIT: sh("bash", ["-c", "command -v git"], this.work),
          KIT_STATE: this.state,
          DB_NAME: this.db,
          BANCO_PAUSA_S: "0.3",
          WAHA_PAUSA_S: "0.2",
          WAHA_ENTREGA_S: "0",
          TMPDIR: this.work,
          ...env,
        },
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.stdin.on("error", () => {});
      child.stdin.end(input);
      child.on("close", (status, signal) => resolve({ status, signal, out }));
    });
  }
  update(args = "", env: Record<string, string> = {}): Promise<Run> {
    return this.run(`selfhost-kit/update.sh ${args}`, env);
  }

  version = () => this.git("describe", "--tags", "--exact-match", "HEAD");
  dirty = () => this.git("status", "--porcelain", "--untracked-files=no");
  env = (key: string) => readFileSync(join(this.repo, ".env"), "utf8").match(new RegExp(`^${key}=(.*)$`, "m"))?.[1] ?? "";
  file = (name: string) => readFileSync(join(this.repo, name), "utf8");
  record = () => (existsSync(join(this.repo, ".arcanex-em-curso")) ? readFileSync(join(this.repo, ".arcanex-em-curso"), "utf8") : "");
  /** Each time WAHA was created again: whether the app was running, and whether the maintenance page was up. */
  wahaCreated = () => (existsSync(join(this.state, "waha-created")) ? readFileSync(join(this.state, "waha-created"), "utf8").trim().split("\n") : []);
  /** The agent of the host, when somebody asked for `version` on the screen. Without its look at the images, which the double does not have. */
  panel(version: string, env: Record<string, string> = {}): Promise<Run> {
    writeFileSync(join(this.repo, "selfhost-kit/agent-panel.sh"), this.file("selfhost-kit/agent.sh").replaceAll("_runtime.sh", "_none.sh"));
    return this.run("selfhost-kit/agent-panel.sh", { ...env, PANEL_ASKS: version });
  }
  /** How each update asked for on the screen ended, as the agent told the panel. */
  told = () => (existsSync(join(this.state, "told")) ? readFileSync(join(this.state, "told"), "utf8").trim().split("\n") : []);
  /** The image WAHA was last created with. */
  wahaImage = () => readFileSync(join(this.state, "waha-image"), "utf8").trim();
  calls = () => readFileSync(join(this.state, "calls"), "utf8");
  /** What was built on this server: version, services and, of the older version, whose files. */
  built = () => (existsSync(join(this.state, "built")) ? readFileSync(join(this.state, "built"), "utf8").trim() : "");
  wasCut = () => existsSync(join(this.state, "cut"));
  /** The services that are running, each with the version of its image: "app 0.8.0"; and the maintenance page, if it ever took requests from an app that was back. */
  running = () =>
    readdirSync(join(this.state, "services"))
      .map((name) => [name, ...readFileSync(join(this.state, "services", name), "utf8").trim().split(" ")])
      .filter(([, state]) => state === "running")
      .map(([name, , image]) => (name === "supabase-rest" ? name : `${name} ${image}`))
      .concat(existsSync(join(this.state, "notice-over-app")) ? ["maintenance page over the app"] : [])
      .sort();

  remove() {
    inUse -= 1;
    if (inUse === 0) stopKitClient();
    rmSync(this.work, { recursive: true, force: true });
  }
}

/** What `scripts/test-db.sh` gives a database before the baseline. */
export const prelude = () =>
  readFileSync("scripts/test-db.sh", "utf8")
    .split(/echo "==> prelude:.*\n/)[1]!
    .split(/psql_install <<'SQL'\n/)[1]!
    .split(/\nSQL\n/)[0]! +
  // The role of the login service, which every Supabase has.
  "\ndo $$ begin create role supabase_auth_admin nologin; exception when duplicate_object or unique_violation then null; end $$;\n";
/** A template with the schema of the published version, once per run of the suite. */
export function oldSchema(name: string, kit: Installation) {
  psql("postgres", `drop database if exists ${name} with (force);`);
  psql("postgres", `create database ${name};`);
  psql(name, prelude());
  psql(name, kit.git("show", "v0.8.0:supabase/baseline.sql"));
}
export function database(name: string, template: string) {
  psql("postgres", `drop database if exists ${name} with (force);`);
  psql("postgres", `create database ${name} template ${template};`);
}
/** The optional modules this database knows, by the function that sets each one up. */
export const modules = (db: string) =>
  psql(db, "select substring(proname from '^fn_(.*)_provisionar$') from pg_proc where pronamespace = 'public'::regnamespace and proname ~ '^fn_.*_provisionar$' order by 1").split("\n");
export const installModules = (db: string) =>
  void psql(db, modules(db).map((m) => `select public.fn_${m}_provisionar(); insert into public.modulos_instalados (modulo, estado) values ('${m}', 'ativo') on conflict (modulo) do update set estado = 'ativo';`).join("\n"));
/** The tables of the modules, as a list for `in`. */
export const moduleTables = (db: string) =>
  psql(db, "select string_agg(distinct quote_literal(t[1]), ', ') from pg_proc, regexp_matches(prosrc, 'create table (?:if not exists )?(?:public[.])?([a-z0-9_]+)', 'gi') t where pronamespace = 'public'::regnamespace and proname ~ '^fn_.*_provisionar$' and to_regclass('public.' || t[1]) is not null");
/** Gives every column of those tables, the keys aside, a name the product does not know, or puts it back over what an update made meanwhile. */
export const renameColumns = (db: string, tables: string, broken: boolean) =>
  void psql(db, `do $$ declare r record; begin
    for r in select c.oid::regclass as t, a.attname as n from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where c.relnamespace = 'public'::regnamespace and c.relname in (${tables}) and (a.attname like 'zz\\_%') <> ${broken}
        and not exists (select 1 from pg_index i where i.indrelid = c.oid and i.indisprimary and a.attnum = any(i.indkey))
    loop ${broken ? "" : "execute format('alter table %s drop column if exists %I', r.t, substr(r.n, 4)); "}execute format('alter table %s rename column %I to %I', r.t, r.n, ${broken ? "'zz_' || r.n" : "substr(r.n, 4)"}); end loop; end $$;`);
/**
 * Tables, columns, policies, functions, privileges and the door: everything the kit could change.
 * Without MAINTAIN, which backup.sh leaves out because a server older than 17 does not know it.
 */
export const listing = (db: string): string[] =>
  psql(
    db,
    `select replace(x, chr(10), ' ') from (
      select 'table ' || c.relname || ' ' || coalesce((select string_agg(replace(a::text, 'm/', '/'), ',' order by a::text) from unnest(c.relacl) a), '') || ' ' || c.relrowsecurity::text || ' ' || c.relowner::regrole from pg_class c where c.relnamespace = 'public'::regnamespace
      union all select 'column ' || attrelid::regclass || '.' || attname || ' ' || atttypid::regtype || ' ' || coalesce(attacl::text, '') from pg_attribute a join pg_class c on c.oid = attrelid where c.relnamespace = 'public'::regnamespace and not attisdropped
      union all select 'policy ' || polrelid::regclass || ' ' || polname || ' ' || coalesce(pg_get_expr(polqual, polrelid), '') || coalesce(pg_get_expr(polwithcheck, polrelid), '') from pg_policy
      union all select 'function ' || p.oid::regprocedure || ' ' || md5(prosrc) || ' ' || coalesce((select string_agg(replace(a::text, 'm/', '/'), ',' order by a::text) from unnest(p.proacl) a), '') from pg_proc p where pronamespace = 'public'::regnamespace
      union all select 'schema ' || a::text from pg_namespace n, unnest(n.nspacl) a where nspname = 'public') t(x) order by 1;`,
  ).split("\n");
export const picture = (db: string) => createHash("md5").update(listing(db).join("\n")).digest("hex");
/** What only one of the two has, for a message that somebody can read. */
export const difference = (a: string, b: string): string[] => {
  const [x, y] = [new Set(listing(a)), new Set(listing(b))];
  return [...[...x].filter((l) => !y.has(l)).map((l) => `${a}: ${l}`), ...[...y].filter((l) => !x.has(l)).map((l) => `${b}: ${l}`)].sort((p, q) => p.slice(p.indexOf(":")).localeCompare(q.slice(q.indexOf(":")))).slice(0, 40);
};
