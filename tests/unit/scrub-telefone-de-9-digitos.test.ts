// @vitest-environment node
/** F16 / E05: a 9-digit number is the same value with or without its country code. */
import { describe, expect, it } from "vitest";

import { scrubMessage } from "@/lib/sentry/scrub";

describe("9-digit phone already in the conversation", () => {
  it.each([
    ["ligue +351912345678", "912345678"],
    ["ligue 912345678", "+351 912 345 678"],
    ["ligue +34612345678", "612345678"],
  ])("%s is kept when the value being checked is %s", (texto, valor) => {
    expect(scrubMessage(texto, { poupar: [valor] })).toBe(texto);
  });

  it("another number stays masked", () => {
    expect(scrubMessage("ligue +351912345678", { poupar: ["912345679"] })).not.toContain("912345678");
  });
});
