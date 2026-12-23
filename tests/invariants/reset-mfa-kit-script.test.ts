/**
 * selfhost-kit/reset-mfa.sh against the real schema: an e-mail typed in another
 * case still removes the factor, the old sign-in sessions and the trusted
 * devices; an unknown account is an error, never "removed".
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GOV_ADMIN, seedGov, sql } from "./gov-helpers";

function reset(email: string): { code: number; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "reset-mfa-"));
  try {
    copyFileSync("selfhost-kit/reset-mfa.sh", join(dir, "reset-mfa.sh"));
    copyFileSync("selfhost-kit/_i18n.sh", join(dir, "_i18n.sh"));
    // Only the transport is replaced: same psql flags, against the test database.
    writeFileSync(
      join(dir, "_common.sh"),
      `set -euo pipefail
source "$(dirname "\${BASH_SOURCE[0]}")/_i18n.sh"
enter_project(){ :; }; die(){ echo "ERR: $*"; exit 1; }; c_ylw(){ echo "$*"; }; c_grn(){ echo "$*"; }; step(){ echo "== $*"; }
resposta_sim(){ [ "$1" = s ]; }
psql_run(){ docker exec -i "$TEST_DB_CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
`,
    );
    try {
      const output = execFileSync("bash", [join(dir, "reset-mfa.sh"), email], { input: "s\n", encoding: "utf8" });
      return { code: 0, output };
    } catch (e) {
      const failed = e as { status: number; stdout: string };
      return { code: failed.status, output: String(failed.stdout) };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const left = () =>
  sql(`select (select count(*) from auth.mfa_factors where user_id='${GOV_ADMIN}') || '|' ||
              (select count(*) from auth.sessions where user_id='${GOV_ADMIN}') || '|' ||
              (select count(*) from public.mfa_trusted_devices where user_id='${GOV_ADMIN}');`);

describe("reset-mfa.sh", () => {
  it("removes factor, sessions and trusted devices, whatever case the e-mail is typed in", () => {
    seedGov();
    const email = sql(`select email from auth.users where id='${GOV_ADMIN}';`);
    sql(`delete from public.mfa_trusted_devices where user_id='${GOV_ADMIN}';
         delete from auth.mfa_factors where user_id='${GOV_ADMIN}';
         delete from auth.sessions where user_id='${GOV_ADMIN}';
         insert into auth.mfa_factors (id,user_id,factor_type,status)
           values ('77777777-0000-4000-8000-000000000001','${GOV_ADMIN}','totp','verified');
         insert into auth.sessions (id,user_id) values ('77777777-0000-4000-8000-000000000002','${GOV_ADMIN}');`);
    expect(left()).toBe("1|1|0");

    const result = reset(email.toUpperCase());

    expect(result.code, result.output).toBe(0);
    expect(left()).toBe("0|0|0");
  }, 120000);

  it("ends the access already issued and promises it only when this run recorded it", () => {
    // The accounts package brings the function; the same shape stands in until then.
    sql(`create table if not exists public.mfa_session_cutoffs (
           user_id uuid primary key references auth.users(id) on delete cascade, ended_at timestamptz not null default now());
         do $$ begin
           if to_regprocedure('public.fn_end_user_sessions(uuid)') is null then
             create function public.fn_end_user_sessions(p_user uuid) returns integer language plpgsql as $f$ begin
               insert into public.mfa_session_cutoffs (user_id) values (p_user)
                 on conflict (user_id) do update set ended_at = now();
               delete from auth.sessions where user_id = p_user; return 1; end $f$;
           end if;
         end $$;
         delete from public.mfa_session_cutoffs where user_id='${GOV_ADMIN}';
         insert into public.mfa_session_cutoffs values ('${GOV_ADMIN}', now() - interval '1 day');`);
    const email = sql(`select email from auth.users where id='${GOV_ADMIN}';`);

    const result = reset(email);

    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("também termina já");
    expect(sql(`select ended_at > now() - interval '5 minutes' from public.mfa_session_cutoffs where user_id='${GOV_ADMIN}';`)).toBe("t");
  }, 120000);

  it("fails for an account that does not exist", () => {
    const result = reset("nobody@invariant.test");
    expect(result.code).not.toBe(0);
    expect(result.output).not.toContain("✓");
  }, 120000);
});
