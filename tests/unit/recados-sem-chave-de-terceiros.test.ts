import { describe, expect, it } from "vitest";

import { CHAVES_EMBUTIDAS } from "@/lib/recados/chaves";

/**
 * Whoever holds an embedded key can put notices, partner offers included, on the screen of
 * every installation. The origin will ship its own keys in a later release, and git merges
 * that line without a conflict: this file belongs to ARCANEX, so the merge cannot change it.
 */
describe("notice channel", () => {
  it("embeds no key: only ARCANEX, in a reviewed change of its own, may add one", () => {
    expect(CHAVES_EMBUTIDAS).toEqual([]);
  });
});
