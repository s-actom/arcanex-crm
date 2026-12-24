/**
 * What the baseline must hold for the migration of an optional module: its text, word for word, with
 * one difference. The migration calls the module's function straight; the baseline, which runs again in
 * every update, wraps that call so that a broken module is suspended and never stops the update.
 */
export function moduleBlockInBaseline(migration: string, module: string): string {
  const call = `    perform public.fn_${module}_provisionar();\n`;
  const parts = migration.split("\n").slice(1).join("\n").split(call);
  if (parts.length !== 2) throw new Error(`expected one reapply call in the migration of ${module}, found ${parts.length - 1}`);
  return parts.join(`    begin
      perform public.fn_${module}_provisionar();
    exception -- a broken module is suspended with its reason at the end of the file, and never stops an update
      when deadlock_detected or serialization_failure or lock_not_available or insufficient_resources or io_error then raise;
      when others then null;
    end;
`);
}
