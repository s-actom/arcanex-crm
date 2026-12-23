import { describe, expect, it } from "vitest";

import { backupAlert, backupReportSchema } from "./backup-status";

const NOW = new Date("2026-12-23T12:00:00Z");
const hoursAgo = (h: number) => Math.floor(NOW.getTime() / 1000) - h * 3600;
const report = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ schedule: "daily", failed: false, last_success_at: hoursAgo(9), since: hoursAgo(900), ...over });

describe("backupAlert", () => {
  it("is silent while the daily copy is recent", () => {
    expect(backupAlert(report(), NOW)).toBeNull();
  });

  it("reports a failed scheduled run even with an older good copy", () => {
    expect(backupAlert(report({ failed: true }), NOW)).toBe("failed");
  });

  it("reports a copy that stopped happening: over 48 h daily, over 8 days weekly or by hand", () => {
    expect(backupAlert(report({ last_success_at: hoursAgo(49) }), NOW)).toBe("stale");
    expect(backupAlert(report({ schedule: "weekly", last_success_at: hoursAgo(49) }), NOW)).toBeNull();
    expect(backupAlert(report({ schedule: "weekly", last_success_at: hoursAgo(193) }), NOW)).toBe("stale");
    expect(backupAlert(report({ schedule: "manual", last_success_at: hoursAgo(193) }), NOW)).toBe("stale");
  });

  it("gives a new installation the same window before the first copy", () => {
    expect(backupAlert(report({ last_success_at: 0, since: hoursAgo(2) }), NOW)).toBeNull();
    expect(backupAlert(report({ last_success_at: 0, since: hoursAgo(49) }), NOW)).toBe("stale");
  });

  it("reports at once when nothing is scheduled", () => {
    expect(backupAlert(report({ schedule: "missing" }), NOW)).toBe("stale");
  });

  it("is silent when the operator turned it off", () => {
    expect(backupAlert(report({ schedule: "off", last_success_at: 0, since: 0 }), NOW)).toBeNull();
  });

  it("says nothing about an installation that never reported", () => {
    expect(backupAlert(null, NOW)).toBeNull();
    expect(backupAlert("not json", NOW)).toBeNull();
    expect(backupAlert("{}", NOW)).toBeNull();
  });

  it("does not believe a date ahead of the clock", () => {
    expect(backupAlert(report({ last_success_at: hoursAgo(-24 * 900), since: hoursAgo(900) }), NOW)).toBe("stale");
    expect(backupAlert(report({ last_success_at: 0, since: hoursAgo(-24 * 900) }), NOW)).toBe("stale");
  });

  it("rejects free text in the report", () => {
    expect(backupReportSchema.safeParse({ schedule: "rm -rf", failed: false, last_success_at: 0, since: 0 }).success).toBe(false);
  });
});
