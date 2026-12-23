/**
 * The name the installers write must be the product's own brand, byte for byte:
 * `marcaEhADoProduto` compares it exactly, and another spelling is treated as a
 * reseller brand without a logo.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { DEFAULT_APP_NAME } from "@/lib/branding";

const DEFAULTS: Array<[string, RegExp]> = [
  ["selfhost-kit/install.sh", /"APP_NAME\|[^|]*\|([^|]*)\|/],
  ["selfhost-kit/install.sh", /\$\{APP_NAME:-([^}]*)\}/],
  ["selfhost-kit/install-single-server.sh", /set_env_var "\$app_env" APP_NAME "([^"]*)"/],
  ["selfhost-kit/_common.sh", /\$\{nome:-\$\{APP_NAME:-([^}]*)\}\}/],
];

describe("installers", () => {
  it.each(DEFAULTS)("%s writes the product brand (%s)", (file, pattern) => {
    expect(readFileSync(file, "utf8").match(pattern)?.[1]).toBe(DEFAULT_APP_NAME);
  });
});
