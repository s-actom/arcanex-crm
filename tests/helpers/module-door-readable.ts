/**
 * The module door with a database that answers: a refusal stays the refusal. For
 * tests whose minimal doubles have no module tables; the "cannot read" side is
 * pinned in tests/unit/module-door-unreadable.test.ts.
 */
import { notFound } from "next/navigation";

export const moduloIlegivel = async () => false;
export const recusaDeModulo = async <R>(_requestId: string | undefined, refusal: R) => refusal;
export const garantirLeituraDoModulo = async () => {};
export const telaSemModulo = async () => notFound();
