# Software bill of materials (SBOM)

ARCANEX CRM publishes complete CycloneDX image SBOMs with each future release. They describe the
packages actually present in the distributed container images, per image and per architecture.

## Scope

Every distributed image is covered for both published architectures (`linux/amd64` and
`linux/arm64`):

| Image | Architecture-specific SBOM asset |
|---|---|
| `arcanexcrm` | `sbom-arcanexcrm-<version>-linux-<arch>.cdx.json` |
| `arcanexcrm-worker` | `sbom-arcanexcrm-worker-<version>-linux-<arch>.cdx.json` |
| `arcanexcrm-scheduler` | `sbom-arcanexcrm-scheduler-<version>-linux-<arch>.cdx.json` |
| `arcanexcrm-voice-agent` | `sbom-arcanexcrm-voice-agent-<version>-linux-<arch>.cdx.json` |
| `arcanexcrm-wacalls` | `sbom-arcanexcrm-wacalls-<version>-linux-<arch>.cdx.json` |

That is ten complete SBOM files per release (five images times two architectures). The SBOMs list
OS packages and the language packages that Trivy discovers in each image: Node.js/npm packages in
the CRM images, Go modules in the WaCalls image, and any other ecosystem the image contains (for
example Rust crates found inside a Node.js dependency). The scheduler image has no Node.js runtime;
its SBOM covers the OS packages it contains.

These are artifact SBOMs, not source manifests. They are generated from the exact images published
for the release, so the package set reflects the final filesystem, including bundled dependencies
and base-image OS packages.

## Generation and provenance

The release workflow (`.github/workflows/release.yml`) creates the tag and then waits for the
images published by `publish-image.yml` to become available in GHCR (WaCalls is named last, by its
`promover-stable` job).
Only after all five version tags exist does it:

1. install the pinned official Trivy release (`0.70.0`) with SHA-256 verification;
2. scan each image and architecture using `trivy image --image-src remote --format cyclonedx`;
3. validate every file with `scripts/licenses/validate-sbom.mjs`, including the expected package
   ecosystems (`pkg:npm/`, `pkg:golang/`, and OS packages);
4. verify that all ten expected files and the notice assets exist, then create the GitHub release
   with deterministic asset names.

A missing image, failed scan, missing SBOM or invalid SBOM fails the release job before the GitHub
release is created. Image build and publication jobs are unaffected.

The asset names are deterministic for a given version and architecture. CycloneDX scan metadata,
including the timestamp, can vary between runs; the package inventory is generated from the exact
published image. The SBOM files are attached to the GitHub release for that version; existing
releases and tags are not rewritten by this workflow.

## Supplementary Node.js assets

The release also carries two Node.js-source-scoped assets:

- `sbom-node-source-<version>.cdx.json` — the CycloneDX source inventory produced by
  `scripts/licenses/inventory.mjs` on the release runner;
- `THIRD_PARTY_LICENSES.txt` — the human-readable Node.js dependency notice bundle.

They are supplementary. The Node.js source inventory is single-platform, is generated from the
dependency tree rather than from each distributed image, and does not cover the scheduler or
WaCalls. Use the complete per-image SBOMs as the primary artifact SBOMs. Licence texts and
attribution remain in [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) and inside the images.

## Validation

The validation script checks the CycloneDX structure (required fields, `metadata.component`,
component types, PURL shape, dependencies shape) and optional ecosystem requirements. It uses only
Node.js built-ins, so the same check runs in CI and locally:

```bash
node scripts/licenses/validate-sbom.mjs --require-purl pkg:npm/ --require-os \
  sbom-arcanexcrm-1.0.2-linux-amd64.cdx.json
```

Use `--require-purl pkg:golang/ --require-os` for `arcanexcrm-wacalls`, and `--require-os` alone for
`arcanexcrm-scheduler`.

## Limits

Trivy inventories packages whose metadata is discoverable in the image. A binary with no embedded
package metadata may be listed as an application component rather than expanded into its
libraries. The SBOM is a package inventory, not a vulnerability verdict and not a substitute for
the licence and notice files. CI generation is the authority; local scans with the same Trivy
version are useful for checking the pipeline shape, not for replacing a release artifact.
