/**
 * Static reading behind the "hidden contacts" fence: which routes, pages and server actions reach a
 * table that hangs from a contact with the service key, without asking the session first.
 *
 * It follows calls from each entry point and tracks which client each argument carries (service,
 * session). An unknown receiver counts as service when the chain creates a service client.
 * Limits: `rpc` calls, dynamic table names and clients kept in class fields are not followed.
 */
import ts from "typescript";

export type Files = ReadonlyMap<string, string>;
type Kind = "admin" | "session" | undefined;
type Env = Map<string, Kind>;

const GATES = new Set(["refuseUnseen", "sessionSees", "unseenBySession", "isRestricted"]);
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const RANK: Record<string, number> = { viewer: 0, agent: 1, manager: 2, admin: 3 };
/** Outside the option: scheduled jobs, provider webhooks and platform administration. */
const OUTSIDE = /^app\/(api\/(v1\/)?)?(cron|internal|webhooks|admin)\/|\/webhooks?\/.*route\.ts$/;
/** Doors that mean "a signed-in person calls this". */
const SESSION_DOORS = /\b(requireRole|requirePageRole|resolveAuthDual|loadAuthUser|requireUser|requireAuth|getUser)\b/;
/** Append-only queues and ledgers: writing one does not show or change a contact. */
const APPEND_ONLY = new Set(["event_log", "llm_calls", "ai_agent_runs", "api_audit_log", "agent_inbox_items"]);
/**
 * Helpers the reading does not enter: they use the service key on installation health (channels, AI
 * account, budget, telephony) and hand the caller nothing about a contact. Adding one needs that to be true.
 */
const SYSTEM_HELPERS = new Set([
  "lib/telefonia/em-uso.ts#telefoniaEmUso", // yes/no: does this company use telephony
  "lib/channels/health.ts#sincronizarSaudeDaConexao", // connection health notice
  "lib/channels/health.ts#resolverSaudeDaConexaoRemovida",
  "lib/channels/central-de-pausa.ts#sincronizarAvisoDePausa", // channel paused notice
  "lib/channels/modelos-de-outra-conta.ts#limparModelosDeOutraConta", // template notices
  "lib/channels/zernio/avisos.ts#registrarAviso",
  "lib/ai/credenciais/aviso-da-assinatura.ts#sincronizarAvisoDaAssinatura", // AI account notice
  "lib/ai/budget/check.ts#getBudgetStatus", // spend against the limit
]);
/** Storage buckets that hold contact files. */
const CONTACT_BUCKETS = new Set(["whatsapp-media", "lead-attachments", "propostas", "lgpd-exports"]);

/** The tables that hang from a contact, from the generated schema types (a superset of what 9845 covers). */
export function hangingTables(databaseTypes: string): Set<string> {
  const source = ts.createSourceFile("db.ts", databaseTypes, ts.ScriptTarget.Latest, true);
  const tables = new Map<string, { columns: Map<string, string>; fks: Array<[string, string, string]> }>();
  const member = (node: ts.TypeNode | undefined, name: string): ts.TypeNode | undefined =>
    node && ts.isTypeLiteralNode(node)
      ? node.members.filter(ts.isPropertySignature).find((m) => m.name.getText(source) === name)?.type
      : undefined;
  const literal = (node: ts.TypeNode | undefined, name: string): string => {
    const value = member(node, name);
    const text = value && ts.isTupleTypeNode(value) ? value.elements[0]?.getText(source) : value?.getText(source);
    return text?.replace(/"/g, "") ?? "";
  };
  const database = source.statements.find(
    (s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === "Database",
  );
  const list = member(member(database?.type, "public"), "Tables");
  if (!list || !ts.isTypeLiteralNode(list)) throw new Error("public tables not found in the database types");
  for (const table of list.members.filter(ts.isPropertySignature)) {
    const row = member(table.type, "Row");
    const relations = member(table.type, "Relationships");
    const columns = new Map<string, string>();
    if (row && ts.isTypeLiteralNode(row)) {
      for (const c of row.members.filter(ts.isPropertySignature)) columns.set(c.name.getText(source), c.type!.getText(source));
    }
    const fks: Array<[string, string, string]> =
      relations && ts.isTupleTypeNode(relations)
        ? relations.elements.map((r) => [literal(r, "columns"), literal(r, "referencedRelation"), literal(r, "referencedColumns")])
        : [];
    tables.set(table.name.getText(source), { columns, fks });
  }
  const pointers = ["contact_id", "lead_id", "crm_lead_id", "conversation_id", "ref_id", "target_id", "entity_id"];
  const roots = new Set(["contacts", "crm_leads", "conversations"]);
  // people and company_people carry a contact's name, e-mail and role (9849).
  const hung = new Set<string>(["contacts", "people", "company_people"]);
  for (const [name, t] of tables) {
    const points = pointers.some((p) => t.columns.get(p)?.startsWith("string"));
    const refers = t.fks.some(([, to, column]) => column === "id" && to !== name && roots.has(to));
    if (name !== "contacts" && (points || refers)) hung.add(name);
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, t] of tables) {
      if (!hung.has(name) && t.fks.some(([, to]) => to !== name && to !== "contacts" && hung.has(to))) {
        hung.add(name);
        grew = true;
      }
    }
  }
  return hung;
}

interface Module {
  source: ts.SourceFile;
  imports: Map<string, [string, string]>;
  functions: Map<string, ts.FunctionLikeDeclaration>;
  reexports: Array<[string, Map<string, string> | null]>;
  constants: Map<string, string>;
}

export interface Finding {
  /** "path METHOD", "path page" or "path actionName". */
  entry: string;
  tables: string[];
}

export function unprovenEntries(files: Files, hung: ReadonlySet<string>): Finding[] {
  const modules = new Map<string, Module>();

  const resolve = (from: string, specifier: string): string | null => {
    let base: string;
    if (specifier.startsWith("@/")) base = specifier.slice(2);
    else if (specifier.startsWith(".")) {
      const parts = from.split("/").slice(0, -1);
      for (const p of specifier.split("/")) {
        if (p === "..") parts.pop();
        else if (p !== ".") parts.push(p);
      }
      base = parts.join("/");
    } else return null;
    return [".ts", ".tsx", "/index.ts", "/index.tsx"].map((s) => base + s).find((f) => files.has(f)) ?? null;
  };

  const load = (file: string): Module => {
    const cached = modules.get(file);
    if (cached) return cached;
    const source = ts.createSourceFile(file, files.get(file)!, ts.ScriptTarget.Latest, true);
    const m: Module = { source, imports: new Map(), functions: new Map(), reexports: [], constants: new Map() };
    modules.set(file, m);
    for (const s of source.statements) {
      if (ts.isImportDeclaration(s)) {
        const target = resolve(file, (s.moduleSpecifier as ts.StringLiteral).text);
        const bindings = s.importClause?.namedBindings;
        if (target && bindings && ts.isNamedImports(bindings)) {
          for (const e of bindings.elements) m.imports.set(e.name.text, [target, (e.propertyName ?? e.name).text]);
        }
        if (target && s.importClause?.name) m.imports.set(s.importClause.name.text, [target, "default"]);
      } else if (ts.isExportDeclaration(s) && s.moduleSpecifier) {
        const target = resolve(file, (s.moduleSpecifier as ts.StringLiteral).text);
        const named =
          s.exportClause && ts.isNamedExports(s.exportClause)
            ? new Map(s.exportClause.elements.map((e) => [e.name.text, (e.propertyName ?? e.name).text]))
            : null;
        if (target) m.reexports.push([target, named]);
      } else if (ts.isFunctionDeclaration(s)) {
        if (s.name) m.functions.set(s.name.text, s);
        if (s.modifiers?.some((x) => x.kind === ts.SyntaxKind.DefaultKeyword)) m.functions.set("default", s);
      } else if (ts.isVariableStatement(s)) {
        for (const d of s.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer) continue;
          if (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) m.functions.set(d.name.text, d.initializer);
          else if (ts.isStringLiteralLike(d.initializer)) m.constants.set(d.name.text, d.initializer.text);
        }
      }
    }
    return m;
  };

  const lookup = (file: string, name: string, seen = new Set<string>()): [string, string] | null => {
    if (seen.has(`${file}#${name}`)) return null;
    seen.add(`${file}#${name}`);
    const m = load(file);
    if (m.functions.has(name)) return [file, name];
    const imported = m.imports.get(name);
    if (imported) return lookup(imported[0], imported[1], seen);
    for (const [target, named] of m.reexports) {
      if (named && !named.has(name)) continue;
      const found = lookup(target, named?.get(name) ?? name, seen);
      if (found) return found;
    }
    return null;
  };

  const findings: Finding[] = [];

  const examine = (file: string, label: string, name: string): void => {
    const touched = new Set<string>();
    const maybe = new Set<string>();
    const roles: string[] = [];
    let gated = false;
    let createsService = false;
    let door = false;
    const visited = new Set<string>();

    const walk = (at: string, fn: string, params: Env): void => {
      const key = `${at}#${fn}#${[...params].filter(([, k]) => k).sort().join()}`;
      if (visited.has(key)) return;
      visited.add(key);
      const m = load(at);
      const node = m.functions.get(fn)!;
      const env: Env = new Map(params);
      const text = node.getText(m.source);
      if (SESSION_DOORS.test(text)) door = true;

      const kind = (e: ts.Expression | undefined): Kind => {
        if (!e) return undefined;
        if (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return kind(e.expression);
        if (ts.isConditionalExpression(e)) {
          const both = [kind(e.whenTrue), kind(e.whenFalse)];
          return both.includes("admin") ? "admin" : both.find(Boolean);
        }
        if (ts.isBinaryExpression(e)) return kind(e.left) ?? kind(e.right);
        if (ts.isCallExpression(e)) {
          const callee = e.expression.getText(m.source);
          if (callee === "createAdminClient") return "admin";
          if (callee === "createClient" || callee === "createServerClient") return "session";
          if (ts.isPropertyAccessExpression(e.expression)) return kind(e.expression.expression);
          return undefined;
        }
        if (ts.isIdentifier(e)) return env.get(e.text);
        if (ts.isPropertyAccessExpression(e)) {
          const full = e.getText(m.source);
          if (/^(authz|auth)\.supabase$/.test(full)) return "session";
          return env.get(full) ?? (e.name.text === "storage" ? kind(e.expression) : undefined);
        }
        return undefined;
      };

      /** Binds `name` (or a binding pattern) to what `value` carries, including `x.prop` entries. */
      const bind = (into: Env, target: ts.BindingName, value: ts.Expression): void => {
        if (ts.isIdentifier(target)) {
          if (ts.isObjectLiteralExpression(value)) {
            for (const p of value.properties) {
              if (ts.isPropertyAssignment(p)) into.set(`${target.text}.${p.name.getText(m.source)}`, kind(p.initializer));
              else if (ts.isShorthandPropertyAssignment(p)) into.set(`${target.text}.${p.name.text}`, env.get(p.name.text));
              else if (ts.isSpreadAssignment(p)) copy(into, target.text, p.expression.getText(m.source));
            }
          } else {
            into.set(target.text, kind(value));
            copy(into, target.text, value.getText(m.source));
          }
        } else if (ts.isObjectBindingPattern(target)) {
          for (const el of target.elements) {
            const property = (el.propertyName ?? el.name).getText(m.source);
            let carried: Kind;
            if (ts.isObjectLiteralExpression(value)) {
              for (const p of value.properties) {
                if (ts.isPropertyAssignment(p) && p.name.getText(m.source) === property) carried = kind(p.initializer);
                if (ts.isShorthandPropertyAssignment(p) && p.name.text === property) carried = env.get(property);
              }
            } else {
              const source = value.getText(m.source);
              carried = /^(authz|auth)$/.test(source) && property === "supabase" ? "session" : env.get(`${source}.${property}`);
            }
            if (ts.isIdentifier(el.name)) into.set(el.name.text, carried);
          }
        }
      };
      const copy = (into: Env, to: string, from: string): void => {
        for (const [k, v] of env) if (k.startsWith(`${from}.`)) into.set(to + k.slice(from.length), v);
      };

      const call = (name: string, args: ts.NodeArray<ts.Expression>): void => {
        const found = lookup(at, name);
        if (!found || SYSTEM_HELPERS.has(found.join("#"))) return;
        const callee = load(found[0]).functions.get(found[1])!;
        const passed: Env = new Map();
        callee.parameters.forEach((p, i) => {
          if (args[i]) bind(passed, p.name, args[i]);
        });
        walk(found[0], found[1], passed);
      };

      const visit = (x: ts.Node): void => {
        if (ts.isVariableDeclaration(x) && x.initializer) bind(env, x.name, x.initializer);
        // The route's own doors only: `role:` in a payload further down is not a door.
        if (at.startsWith("app/") && ts.isCallExpression(x) && x.expression.getText(m.source) === "resolveAuthDual") {
          const options = x.arguments[1];
          if (options && ts.isObjectLiteralExpression(options)) {
            for (const p of options.properties) {
              if (!ts.isPropertyAssignment(p) || p.name.getText(m.source) !== "role") continue;
              const value = p.initializer;
              roles.push(ts.isStringLiteralLike(value) ? value.text : (m.constants.get(value.getText(m.source)) ?? "?"));
            }
          }
        }
        if (ts.isCallExpression(x)) {
          const callee = x.expression;
          if (ts.isIdentifier(callee)) {
            if (GATES.has(callee.text)) gated = true;
            if (callee.text === "createAdminClient") createsService = true;
            if (at.startsWith("app/") && (callee.text === "requireRole" || callee.text === "requirePageRole")) {
              const a = x.arguments[0];
              if (a && ts.isStringLiteralLike(a)) roles.push(a.text);
              else if (a) roles.push(m.constants.get(a.getText(m.source)) ?? "?");
            }
            if (!GATES.has(callee.text)) call(callee.text, x.arguments);
          } else if (ts.isPropertyAccessExpression(callee) && callee.name.text === "from") {
            const arg = x.arguments[0];
            const receiver = callee.expression.getText(m.source);
            const table = arg && ts.isStringLiteralLike(arg) ? arg.text : arg ? m.constants.get(arg.getText(m.source)) : undefined;
            const storage = /storage$/.test(receiver);
            let operation = "select";
            for (let p: ts.Node = x.parent; ts.isPropertyAccessExpression(p) && ts.isCallExpression(p.parent); p = p.parent.parent) {
              if (/^(insert|update|delete|upsert)$/.test(p.name.text)) operation = p.name.text;
            }
            const relevant =
              table !== undefined &&
              (storage ? CONTACT_BUCKETS.has(table) : hung.has(table) && !(APPEND_ONLY.has(table) && operation === "insert"));
            if (relevant && !/^(Array|Buffer|Uint8Array)$/.test(receiver)) {
              const carried = kind(callee.expression);
              const label = storage ? `storage:${table}` : table!;
              if (carried === "admin") touched.add(label);
              else if (carried !== "session") maybe.add(label);
            }
          }
        }
        // A function handed over as a value (callback).
        if (ts.isIdentifier(x) && ts.isCallExpression(x.parent) && x.parent.arguments.includes(x) && m.imports.has(x.text)) {
          call(x.text, ts.factory.createNodeArray<ts.Expression>());
        }
        ts.forEachChild(x, visit);
      };
      visit(node);
    };

    walk(file, name, new Map());
    if (createsService) for (const t of maybe) touched.add(t);
    const floor = Math.min(...roles.filter((r) => r in RANK).map((r) => RANK[r]!));
    const staffOnly = Number.isFinite(floor) && floor >= RANK.manager!;
    if (door && !gated && !staffOnly && touched.size > 0) findings.push({ entry: `${file} ${label}`, tables: [...touched].sort() });
  };

  for (const file of files.keys()) {
    if (!file.startsWith("app/") || OUTSIDE.test(file)) continue;
    const m = load(file);
    const first = m.source.statements[0];
    if (file.endsWith("/route.ts")) {
      for (const method of METHODS) {
        const found = lookup(file, method);
        if (found && found[0] === file) examine(file, method, method);
      }
    } else if (first?.getText(m.source).startsWith('"use server"')) {
      for (const [name, node] of m.functions) {
        const exported = ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Export;
        if (exported && name !== "default") examine(file, name, name);
      }
    } else if (/\/(page|layout)\.tsx$/.test(file) && m.functions.has("default")) {
      examine(file, "page", "default");
    }
  }
  return findings.sort((a, b) => a.entry.localeCompare(b.entry));
}
