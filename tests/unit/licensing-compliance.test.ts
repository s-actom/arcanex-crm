import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string): string => readFileSync(path.join(ROOT, file), "utf8");
const exists = (file: string): boolean => existsSync(path.join(ROOT, file));
const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

describe("licensing compliance and release notices", () => {
  it("preserves the inherited copyright and the MIT permission notice in LICENSE", () => {
    const license = read("LICENSE");
    expect(sha256(license)).toBe("2ea7dbd3977f3faf47654fe34074fddf6c08b9c3e1a32b0e360716e50c25c324");
    expect(license).toContain("Copyright (c) 2026 Gonçalo Ferro");
    expect(license).toContain("Permission is hereby granted, free of charge");
    expect(license).toContain("The above copyright notice and this permission notice");
  });

  it("records the DeskcommCRM provenance without denying the upstream", () => {
    const upstream = read("UPSTREAM.md");
    const notice = read("NOTICE");
    expect(upstream).not.toContain("no upstream project");
    for (const text of [upstream, notice]) {
      expect(text).toContain("DeskcommCRM");
      expect(text).toContain("v1.138.0");
      expect(text).toContain("0e2c123efc4792c0a8fa60e623e185cef40f3928");
    }
    expect(notice).toContain("Gonçalo Ferro");
    expect(notice).not.toContain("Dependency licenses are recorded in the generated SBOM for each release.");
  });

  it("links the licence, provenance and third-party notices from the README", () => {
    const readme = read("README.md");
    expect(readme).toContain("maintained and developed by ARCANEX");
    expect(readme).toContain("[MIT licensed](LICENSE)");
    expect(readme).toContain("[UPSTREAM.md](UPSTREAM.md)");
    expect(readme).toContain("[NOTICE](NOTICE)");
    expect(readme).toContain("[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)");
  });

  it("declares the project licence and repository in package.json", () => {
    const pkg = JSON.parse(read("package.json")) as {
      author?: unknown;
      description?: unknown;
      license?: unknown;
      repository?: string | { url?: string };
    };
    expect(pkg.license).toBe("MIT");
    expect(pkg.author).toBe("Gonçalo Ferro");
    const repository = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
    expect(repository).toContain("github.com/s-actom/arcanex-crm");
    expect(pkg.description).toMatch(/^ARCANEX CRM is /);
  });

  it("ships a comprehensive third-party notice and the texts for non-MIT licences", () => {
    expect(exists("THIRD_PARTY_NOTICES.md")).toBe(true);
    const notices = read("THIRD_PARTY_NOTICES.md");
    expect(notices).toContain("DeskcommCRM");
    expect(notices).toContain("WaCalls");
    expect(notices).toContain("whatsmeow");
    expect(notices).toContain("MPL-2.0");
    expect(notices).toContain("SIL Open Font License 1.1");
    expect(notices).toContain("THIRD_PARTY_LICENSES.txt");
    expect(notices).toContain("sbom-node-source-");
    expect(notices).toContain("docs/sbom.md");

    const licences: Array<[string, string]> = [
      ["licenses/MPL-2.0.txt", "Mozilla Public License Version 2.0"],
      ["licenses/LGPL-3.0-or-later.txt", "GNU LESSER GENERAL PUBLIC LICENSE"],
      ["licenses/FSL-1.1-Apache-2.0.txt", "Functional Source License"],
    ];
    for (const [file, header] of licences) {
      expect(exists(file), `${file} must exist`).toBe(true);
      expect(read(file)).toContain(header);
    }
  });

  it("copies the project notices, generated dependency notices and OFL into the application image", () => {
    const dockerfile = read("Dockerfile");
    for (const required of [
      "LICENSE",
      "NOTICE",
      "THIRD_PARTY_NOTICES.md",
      "OFL.txt",
      "THIRD_PARTY_LICENSES.txt",
      "scripts/licenses/inventory.mjs",
      "/usr/share/licenses/arcanex-crm/",
    ]) {
      expect(dockerfile).toContain(required);
    }
  });

  it("copies the project notices and generated dependency notices into worker and voice-agent images", () => {
    for (const file of ["Dockerfile.worker", "Dockerfile.voice-agent"]) {
      const dockerfile = read(file);
      for (const required of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "THIRD_PARTY_LICENSES.txt", "scripts/licenses/inventory.mjs"]) {
        expect(dockerfile, file).toContain(required);
      }
    }
  });

  it("copies the project notices into the scheduler image", () => {
    const dockerfile = read("Dockerfile.scheduler");
    for (const required of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) {
      expect(dockerfile).toContain(required);
    }
  });

  it("gates the application image and the background images on their notices", () => {
    expect(exists("scripts/licenses/check-image-notices.sh")).toBe(true);
    const workflow = read(".github/workflows/publish-image.yml");
    expect(workflow).toContain("scripts/licenses/check-image-notices.sh");
    expect(workflow).toContain("imagem-do-app-sobe");
    expect(workflow).toContain("imagens-de-fundo-sobem");
  });

  it("ships the WaCalls Go dependency notices and gates the WaCalls image", () => {
    const dockerfile = read("docker/wacalls/Dockerfile");
    for (const required of [
      "collect-go-licenses.sh",
      "THIRD_PARTY_NOTICES.md",
      "MPL-2.0.txt",
      "mlow/LICENSE",
      "/licenses/go",
    ]) {
      expect(dockerfile).toContain(required);
    }
    const notices = read("docker/wacalls/THIRD_PARTY_NOTICES.md");
    expect(notices).toContain("whatsmeow");
    expect(notices).toContain("MPL-2.0");
    expect(notices).toContain("https://github.com/tulir/whatsmeow/tree/19d61352436f");
    const workflow = read(".github/workflows/publish-wacalls.yml");
    expect(workflow).toContain("scripts/licenses/check-image-notices.sh");
    expect(workflow).toContain("wacalls");
    expect(read("scripts/licenses/check-image-notices.sh")).toContain("wacalls");
  });

  it("generates and uploads complete image SBOMs and dependency notices in the release workflow", () => {
    const workflow = read(".github/workflows/release.yml");
    expect(workflow).toContain("scripts/licenses/inventory.mjs");
    expect(workflow).toContain("sbom-node-source-${VERSAO}.cdx.json");
    expect(workflow).toContain("THIRD_PARTY_LICENSES.txt");
    expect(workflow).toContain("scripts/licenses/validate-sbom.mjs");
    expect(workflow).toContain("trivy image");
    expect(workflow).toMatch(/gh release create "v\$\{VERSAO\}"[\s\S]*?\/tmp\/sboms\/sbom-\*\.cdx\.json/);
  });
});
