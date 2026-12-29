import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string): string => readFileSync(path.join(ROOT, file), "utf8");

const publish = read(".github/workflows/publish-image.yml");
const releaseImages = read("scripts/release-images.sh");
const release = read(".github/workflows/release.yml");

function job(yml: string, name: string): string {
  const lines = yml.split("\n");
  const jobsAt = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsAt === -1) return "";
  const start = lines.findIndex((line, index) => index > jobsAt && line === `  ${name}:`);
  if (start === -1) return "";
  const end = lines.findIndex((line, index) => index > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

function matrixImages(): string[] {
  const body = job(publish, "build-and-push");
  const block = /matrix:\s*\n\s+include:\s*\n([\s\S]*?)(?=\n {4}steps:)/.exec(body)?.[1] ?? "";
  return [...block.matchAll(/^\s*-\s+name:\s*([A-Za-z0-9._-]+)\s*$/gm)]
    .map((match) => match[1]!)
    .sort();
}

function matrixArches(): string[] {
  const body = job(publish, "build-and-push");
  const match = /^\s+arch:\s*\[([^\]]+)\]\s*$/m.exec(body);
  return (match?.[1] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .sort();
}

describe("complete SBOM coverage for every release image and architecture", () => {
  it("derives every distributed image from the matrices, including WaCalls", () => {
    expect(matrixImages().length).toBeGreaterThanOrEqual(4);
    expect(matrixArches()).toEqual(["amd64", "arm64"]);
    expect(job(publish, "wacalls-por-digest")).toContain("/arcanexcrm-wacalls,push-by-digest=true");
    // The release scans `vX.Y.Z-<arch>`: these are the names the promotion gives.
    expect(releaseImages).toContain('name_digest "$base:$version-amd64"');
    expect(releaseImages).toContain('name_digest "$base:$version-arm64"');
    expect(read("docs/sbom.md")).toContain("sbom-arcanexcrm-<version>-linux-<arch>.cdx.json");
  });

  it("pins Trivy and generates one CycloneDX SBOM per image and architecture", () => {
    const installAt = release.indexOf("Install pinned Trivy release");
    const scanAt = release.indexOf("Generate and validate complete CycloneDX SBOMs");
    const publishAt = release.indexOf("Publicar a release no GitHub");
    expect(installAt).toBeGreaterThan(-1);
    expect(scanAt).toBeGreaterThan(installAt);
    expect(publishAt).toBeGreaterThan(scanAt);

    const install = release.slice(installAt, scanAt);
    expect(install).toMatch(/TRIVY_VERSION:\s*"0\.70\.0"/);
    expect(install).toMatch(/TRIVY_SHA256_LINUX_X64:\s*[0-9a-f]{64}/);
    expect(install).toContain("trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz");
    expect(install).toContain("sha256sum --check --strict");

    const scan = release.slice(scanAt, publishAt);
    const expectedImages = [...matrixImages(), "arcanexcrm-wacalls"].sort();
    const imagesLine = /images=\(([^)]*)\)/.exec(scan)?.[1] ?? "";
    expect(imagesLine.trim().split(/\s+/).sort()).toEqual(expectedImages);
    const archesLine = /for arch in ([^;]+); do/.exec(scan)?.[1] ?? "";
    expect(archesLine.trim().split(/\s+/).sort()).toEqual(matrixArches());
    expect(scan).toContain('out="/tmp/sboms/sbom-${image}-${VERSAO}-linux-${arch}.cdx.json"');
    expect(scan).toContain("trivy image --image-src remote --skip-version-check");
    // The -arm64 tags are single-platform indexes; without this Trivy looks for linux/amd64.
    const archLoop = scan.slice(scan.indexOf("for arch in "));
    const command = /trivy image(?:[^\n]*\\\n)*[^\n]*/.exec(archLoop)?.[0] ?? "";
    expect(command).toContain('--platform "linux/${arch}"');
    expect(scan).toContain("--format cyclonedx");
    expect(scan).toContain("--require-purl pkg:npm/");
    expect(scan).toContain("--require-purl pkg:golang/");
    expect(scan).toContain("--require-os");
    expect(scan).toContain("scripts/licenses/validate-sbom.mjs");
    expect(release).toContain('ghcr_digest arcanexcrm-wacalls "v${VERSAO}"');
  });

  it("requires every SBOM before creating the release and attaches deterministic asset names", () => {
    const publishAt = release.indexOf("Publicar a release no GitHub");
    const publishStep = release.slice(publishAt);
    const scanStep = release.slice(
      release.indexOf("Generate and validate complete CycloneDX SBOMs"),
      publishAt,
    );
    expect(scanStep).toContain("scripts/licenses/validate-sbom.mjs");
    expect(publishStep).toContain('"/tmp/sbom-node-source-${VERSAO}.cdx.json"');
    expect(publishStep).toContain("/tmp/THIRD_PARTY_LICENSES.txt");
    expect(publishStep).toContain("/tmp/sboms/sbom-*.cdx.json");
    expect(publishStep).not.toContain("/tmp/sbom.cdx.json");

    const count = /if \[ "\$\{count\}" -ne (\d+) \]/.exec(publishStep)?.[1] ?? "";
    expect(Number(count)).toBe((matrixImages().length + 1) * matrixArches().length);
    expect(publishStep).toMatch(/gh release create "v\$\{VERSAO\}"[\s\S]*?\/tmp\/sboms\/sbom-\*\.cdx\.json/);
  });
});
