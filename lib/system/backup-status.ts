/**
 * What the host says about its scheduled backup (selfhost-kit/_backup-schedule.sh
 * sends it in the agent heartbeat) and when the operator is warned.
 *
 * The age is judged HERE, on read, so a backup that simply stops running (or an
 * agent that stops reporting) turns into a warning without anyone sending one.
 */
import { z } from "zod";

export const BACKUP_STATUS_KEY = "BACKUP_STATUS";

export const backupReportSchema = z.object({
  schedule: z.enum(["daily", "weekly", "off", "manual", "missing"]),
  failed: z.boolean(),
  last_success_at: z.number().int().min(0),
  since: z.number().int().min(0),
});

export type BackupAlert = "failed" | "stale" | null;

const DAILY_LIMIT_S = 48 * 3600;
/** Weekly, and a line the operator wrote (frequency unknown). */
const WEEKLY_LIMIT_S = 8 * 24 * 3600;

export function backupAlert(stored: string | null | undefined, now: Date): BackupAlert {
  let json: unknown;
  try {
    json = JSON.parse(stored ?? "");
  } catch {
    return null;
  }
  const parsed = backupReportSchema.safeParse(json);
  if (!parsed.success) return null;
  const { schedule, failed, last_success_at, since } = parsed.data;
  if (schedule === "off") return null;
  if (failed) return "failed";
  if (schedule === "missing") return "stale";
  const limit = schedule === "daily" ? DAILY_LIMIT_S : WEEKLY_LIMIT_S;
  // A date ahead of the clock (the host's was wrong) says nothing about the age.
  const nowS = now.getTime() / 1000;
  const known = (at: number) => (at > nowS + 3600 ? 0 : at);
  return nowS - Math.max(known(last_success_at), known(since)) > limit ? "stale" : null;
}
