import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

/**
 * Migration 9704: a database that still carries the legacy transaction-local
 * key namespace (built from the migration chain before the rename, or left by a
 * partial baseline re-apply) converges to `arcanex.*` in place.
 *
 * The probe is a function written the way the v1.0.2 bodies were: SECURITY
 * DEFINER, a pinned search_path, an explicit grant, and the key set and read in
 * the same body. After the migration the body must use only the new namespace
 * and keep everything else; re-running the migration must change nothing.
 */

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261208000000_9704_arcanex_transaction_keys.sql"),
  "utf8",
);
const PROBE = "public.fn_probe_9704_legacy_key";
const LEGACY_NS = "deskcomm"; // the pre-rename namespace that v1.0.x databases carry

afterAll(() => {
  sql(`drop function if exists ${PROBE}();`);
});

function probeState(): string {
  return sql(`
    select (prosrc ~ '${LEGACY_NS}\\.desfecho_pelo_negocio')::text || '|' ||
           (prosrc ~ 'arcanex\\.desfecho_pelo_negocio')::text || '|' ||
           prosecdef::text || '|' ||
           coalesce(array_to_string(proconfig, ','), '') || '|' ||
           has_function_privilege('service_role', '${PROBE}()', 'execute')::text
      from pg_proc where oid = '${PROBE}()'::regprocedure;`);
}

// Each test starts from the legacy probe, so either one can run alone.
beforeEach(() => {
  sql(`
    create or replace function ${PROBE}() returns text
      language plpgsql security definer set search_path = public as $$
    begin
      perform set_config('${LEGACY_NS}.desfecho_pelo_negocio', 'on', true);
      return coalesce(current_setting('${LEGACY_NS}.desfecho_pelo_negocio', true), '');
    end$$;
    revoke execute on function ${PROBE}() from public;
    grant execute on function ${PROBE}() to service_role;`);
});

describe("migration 9704 — transaction-local keys move to arcanex.*", () => {
  it("rewrites a legacy body in place and keeps definer, search_path and grants", () => {
    expect(probeState()).toBe("true|false|true|search_path=public|true");

    sql(MIGRATION);

    expect(probeState()).toBe("false|true|true|search_path=public|true");
    // Setter and reader moved together: the body still sees its own key.
    expect(sql(`select ${PROBE}();`)).toBe("on");
  });

  it("is idempotent and leaves the baseline functions on the new namespace", () => {
    sql(MIGRATION);
    sql(MIGRATION);
    expect(probeState()).toBe("false|true|true|search_path=public|true");
    const legacy = sql(`
      select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.prosrc ~ '${LEGACY_NS}\\.(cliente_pela_agenda|desfecho_pelo_negocio|meta_capi_birth_lead_id)';`);
    expect(legacy).toBe("0");
  });
});
