/**
 * "Hide other sellers' contacts" off, for tests about something else whose doubles have no
 * `fn_contact_scope`. The option itself is tested in `rotas-escondem-contacto.test.ts`.
 * Use: `vi.mock("@/lib/contacts/session-sees", () => import("<path>/helpers/opcao-desligada"))`.
 */
export const callerOf = () => ({ organizationId: "", session: null });
export const isRestricted = async () => false;
export const unseenBySession = async (): Promise<ReadonlySet<string>> => new Set();
export const sessionSees = async () => true;
export const refuseUnseen = async () => null;
