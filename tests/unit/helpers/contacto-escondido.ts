/**
 * Doubles for "Hide other sellers' contacts": a service client that sees every row and a session
 * that sees only what the test lists. Both record what was asked of them.
 */
export const ORG = "11111111-1111-4111-8111-111111111111";
export const VENDEDOR = "22222222-2222-4222-8222-222222222222";
export const ID = "33333333-3333-4333-8333-333333333333";

type Row = Record<string, unknown>;
export interface Call {
  client: "admin" | "session";
  table: string;
  op: "select" | "insert" | "update" | "delete" | "upsert" | "rpc";
  filters: Array<[string, string, unknown]>;
}

export const mundo = {
  restricted: true,
  calls: [] as Call[],
  /** What each client reads, per table. */
  admin: {} as Record<string, Row[]>,
  session: {} as Record<string, Row[]>,
  /** Error the session returns on a write. */
  writeError: null as null | { code: string; message: string },
  reset() {
    this.restricted = true;
    this.calls = [];
    this.admin = {};
    this.session = {};
    this.writeError = null;
  },
  adminCalls() {
    return this.calls.filter((c) => c.client === "admin");
  },
};

function builder(client: "admin" | "session", table: string) {
  const call: Call = { client, table, op: "select", filters: [] };
  mundo.calls.push(call);
  const rows = () => {
    let out = mundo[client][table] ?? [];
    for (const [kind, column, value] of call.filters) {
      if (kind === "eq" && column === "id") out = out.filter((r) => r.id === value);
      if (kind === "in" && column === "id") out = out.filter((r) => (value as unknown[]).includes(r.id));
    }
    return out;
  };
  const answer = (one: boolean) => {
    if (client === "session" && call.op !== "select" && mundo.writeError) return { data: null, error: mundo.writeError };
    const data = rows();
    return { data: one ? (data[0] ?? null) : data, error: null, count: data.length };
  };
  const query: Record<string, unknown> = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === "then") return (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(answer(false)).then(ok, ko);
        if (prop === "maybeSingle" || prop === "single") return async () => answer(true);
        return (...args: unknown[]) => {
          if (["insert", "update", "delete", "upsert"].includes(prop)) call.op = prop as Call["op"];
          else if (typeof args[0] === "string") call.filters.push([prop, args[0], args[1]]);
          return query;
        };
      },
    },
  );
  return query;
}

function client(kind: "admin" | "session") {
  const storage = {
    from: () => new Proxy({}, { get: () => async () => ({ data: null, error: { message: "no storage in this double" } }) }),
  };
  return {
    from: (table: string) => builder(kind, table),
    rpc: async (name: string) => {
      mundo.calls.push({ client: kind, table: name, op: "rpc", filters: [] });
      return name === "fn_contact_scope"
        ? { data: [{ organization_id: ORG, org_wide_read: !mundo.restricted }], error: null }
        : { data: null, error: null };
    },
    storage,
    auth: { getUser: async () => ({ data: { user: { id: VENDEDOR } }, error: null }) },
  };
}

export const adminFalso = () => client("admin");
export const sessaoFalsa = () => client("session");
