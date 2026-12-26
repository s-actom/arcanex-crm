/**
 * The inbox routes and the push use the service-role client, so the database
 * policies on LGPD and money notices do not act there: the code has to filter by role.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "org-1";
type Linha = Record<string, unknown>;
const estado = vi.hoisted(() => ({ papel: "agent", plataforma: false, escopo: "full", linhas: [] as Record<string, unknown>[] }));

function termo(l: Linha, t: string): boolean {
  const [col = "", ...resto] = t.split(".");
  const cond = resto.join(".");
  if (cond === "is.null") return l[col] == null;
  if (cond.startsWith("eq.")) return l[col] === cond.slice(3);
  const fora = /^not\.in\.\((.*)\)$/.exec(cond);
  if (fora) return l[col] != null && !fora[1]!.split(",").includes(String(l[col]));
  const outro = /^neq\.(.*)$/.exec(cond); // the opt-out filter of resolve-all
  if (outro) return l[col] != null && String(l[col]) !== outro[1];
  throw new Error(`filtro nao suportado: ${t}`);
}
/** Splits on the commas that are not inside `in.(...)`. */
const termos = (e: string) => e.split(/,(?![^(]*\))/);

function cliente() {
  return {
    from: () => {
      const filtros: ((l: Linha) => boolean)[] = [];
      let patch: Linha | null = null;
      const executar = () => {
        const casadas = estado.linhas.filter((l) => filtros.every((f) => f(l)));
        if (patch) for (const l of casadas) Object.assign(l, patch);
        return { data: casadas.map((l) => ({ ...l })), error: null, count: casadas.length };
      };
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        range: () => q,
        in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), q),
        update: (p: Linha) => ((patch = p), q),
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q),
        or: (e: string) => (filtros.push((l) => termos(e).some((t) => termo(l, t))), q),
        maybeSingle: async () => ({ data: executar().data[0] ?? null, error: null }),
        then: (r: (v: unknown) => unknown) => Promise.resolve(executar()).then(r),
      };
      return q;
    },
  };
}

vi.mock("@/lib/contacts/session-sees", () => import("./helpers/opcao-desligada"));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => cliente() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => cliente() }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "u1", idioma: "pt-BR", is_platform_admin: estado.plataforma, platform_admin_scope: estado.plataforma ? estado.escopo : undefined },
    org: { orgId: "org-1", role: estado.papel },
  }),
}));
vi.mock("@/lib/ai/inbox-negocio", () => ({
  resolverNegocioDosAvisos: async (_c: unknown, _o: string, i: unknown) => i,
}));
vi.mock("@/lib/cobranca/central", () => ({
  anexarLinkDePagamento: async (_c: unknown, _o: string, _r: string, i: unknown) => i,
}));
vi.mock("@/lib/ai/inbox-destino", async (original) => ({
  ...(await original<typeof import("@/lib/ai/inbox-destino")>()),
  resolverDestinosDosAvisos: async (_c: unknown, _o: string, _r: string, i: unknown) => i,
}));

import { PATCH } from "@/app/api/v1/ai/inbox/[id]/route";
import { POST as resolverTodos } from "@/app/api/v1/ai/inbox/resolve-all/route";
import { GET } from "@/app/api/v1/ai/inbox/route";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const aviso = (n: number, ref_kind: string | null): Linha => ({
  id: id(n), organization_id: ORG, status: "open", severity: "warn", para_user_id: null, ref_kind,
});

beforeEach(() => {
  estado.papel = "agent";
  estado.plataforma = false;
  estado.escopo = "full";
  estado.linhas = [aviso(1, "lgpd_request"), aviso(2, "lgpd_apagamento"), aviso(3, "conversation"), aviso(4, null)];
});

async function lista() {
  const res = await GET(new Request("http://x.invalid/api/v1/ai/inbox") as never);
  const { data } = (await res.json()) as { data: { items: { id: string }[]; open_count: number } };
  return { ids: data.items.map((i) => i.id).sort(), abertos: data.open_count };
}
const fechar = (n: number) =>
  PATCH(
    new Request("http://x.invalid", { method: "PATCH", body: JSON.stringify({ status: "resolved" }) }) as never,
    { params: Promise.resolve({ id: id(n) }) },
  );

describe("LGPD notices are for whoever administers the company", () => {
  it.each(["lgpd_request", "lgpd_apagamento", "money_repair"])("an agent neither lists, counts nor closes a %s notice", async (tipo) => {
    estado.linhas = [aviso(1, tipo)];
    expect(await lista()).toEqual({ ids: [], abertos: 0 });
    expect((await fechar(1)).status).toBe(404);
    await resolverTodos();
    expect(estado.linhas[0]!.status).toBe("open");
    estado.papel = "admin";
    expect((await lista()).abertos).toBe(1);
  });

  it("an agent neither lists nor counts them", async () => {
    expect(await lista()).toEqual({ ids: [id(3), id(4)], abertos: 2 });
  });

  it("an agent cannot close one by id", async () => {
    expect((await fechar(1)).status).toBe(404);
    expect((await fechar(2)).status).toBe(404);
    expect((await fechar(3)).status).toBe(200);
    expect(estado.linhas[0]!.status).toBe("open");
  });

  it("resolve-all by an agent leaves them open", async () => {
    await resolverTodos();
    expect(estado.linhas.map((l) => l.status)).toEqual(["open", "open", "resolved", "resolved"]);
  });

  it.each([["admin", false], ["agent", true]])("role %s, platform admin %s: sees and closes them", async (papel, plataforma) => {
    estado.papel = papel;
    estado.plataforma = plataforma;
    expect((await lista()).abertos).toBe(4);
    expect((await fechar(1)).status).toBe(200);
  });

  it("read-only platform support sees them and closes none, by id or in bulk", async () => {
    estado.plataforma = true;
    estado.escopo = "support_readonly";
    expect((await lista()).abertos).toBe(4);
    expect((await fechar(1)).status).toBe(404);
    await resolverTodos();
    expect(estado.linhas.map((l) => l.status)).toEqual(["open", "open", "resolved", "resolved"]);
  });

  it("read-only platform support who administers the company closes them by that role", async () => {
    Object.assign(estado, { papel: "admin", plataforma: true, escopo: "support_readonly" });
    expect((await fechar(1)).status).toBe(200);
  });
});
