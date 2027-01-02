import { describe, expect, it } from "vitest";

import { normalizeOrderBuyerPhone } from "./phone-variants";

describe("normalizeOrderBuyerPhone", () => {
  it("normalizes explicit E.164 (+) and 00-prefixed international numbers regardless of country", () => {
    expect(normalizeOrderBuyerPhone("+55 11 8765-4321", null)).toBe("+5511987654321");
    expect(normalizeOrderBuyerPhone("+55 (11) 98765-4321", null)).toBe("+5511987654321");
    expect(normalizeOrderBuyerPhone("+55 11 3234-5678", null)).toBe("+551132345678");
    expect(normalizeOrderBuyerPhone("+351 912 345 678", null)).toBe("+351912345678");
    expect(normalizeOrderBuyerPhone("0033 6 39 98 01 23", null)).toBe("+33639980123");
  });

  it("completes national Brazilian numbers only when BR is explicitly passed as a reliable country", () => {
    expect(normalizeOrderBuyerPhone("(11) 98765-4321", "BR")).toBe("+5511987654321");
    expect(normalizeOrderBuyerPhone("(11) 8765-4321", "BR")).toBe("+5511987654321");
    expect(normalizeOrderBuyerPhone("011987654321", "BR")).toBe("+5511987654321");
    expect(normalizeOrderBuyerPhone("551187654321", "BR")).toBe("+5511987654321");
    expect(normalizeOrderBuyerPhone("(11) 3234-5678", "BR")).toBe("+551132345678");
  });

  it("completes national Portuguese numbers only when PT is explicitly passed as a reliable country", () => {
    expect(normalizeOrderBuyerPhone("912 345 678", "PT")).toBe("+351912345678");
    expect(normalizeOrderBuyerPhone("351 912 345 678", "PT")).toBe("+351912345678");
  });

  it("rejects numbers without country code when there is no reliable country or no national format", () => {
    expect(normalizeOrderBuyerPhone("(11) 98765-4321", null)).toBeNull();
    expect(normalizeOrderBuyerPhone("(11) 98765-4321", "")).toBeNull();
    expect(normalizeOrderBuyerPhone("912 345 678", null)).toBeNull();
    expect(normalizeOrderBuyerPhone("612 345 678", "ES")).toBeNull();
    expect(normalizeOrderBuyerPhone("12345", "BR")).toBeNull();
    expect(normalizeOrderBuyerPhone("+0012345678", null)).toBeNull();
    expect(normalizeOrderBuyerPhone("", "BR")).toBeNull();
    expect(normalizeOrderBuyerPhone(null, "BR")).toBeNull();
  });
});
