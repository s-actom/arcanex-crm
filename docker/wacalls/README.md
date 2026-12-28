# WaCalls image

This directory builds the optional WhatsApp voice-call bridge from the public
MIT-licensed WaCalls source at a pinned commit.

- Upstream: https://github.com/JotaDev66/WaCalls
- Maintained public source: https://github.com/DeskLabs-OpenSource/WaCalls
- Pinned commit: `a6f66b912b6eb3e6970dae8b6460d54370426714`
- Image: `ghcr.io/s-actom/arcanexcrm-wacalls:<version>`
- License: MIT; the upstream license is copied into the image.
- Dependency notices: the image also carries the MLow codec licence, the MPL-2.0 text for `whatsmeow`, `THIRD_PARTY_NOTICES.md`, and a generated Go module licence inventory under `/licenses/`.
- Go module inventory: `/licenses/go/MODULES.txt` records every non-main module with the number of licence files copied and whether they came from the module source (`module`), the committed fallback manifest (`fallback`), or neither (`none`). The copied texts are under `/licenses/go/modules/`, and `/licenses/go/FALLBACKS.txt` records the provenance of any fallback files used.
- Licence fallbacks: `go-license-fallbacks/` contains verified upstream licence texts and a manifest for Go modules whose licence files were missing from an earlier image inventory. The collector copies a fallback for every exact `module@version` match (replacing the same relative path when the module source supplied one), then records the upstream path, source URL and revision, module archive URL, retrieval date and SHA-256. The committed entries are `github.com/agnivade/levenshtein@v1.2.1` (`License.txt`), `github.com/kr/pretty@v0.3.1` (`License`) and `github.com/kr/text@v0.2.0` (`License`), all MIT. The build reads only the committed files; it does not fetch fallback text from the network.
- `whatsmeow` is MPL-2.0. Its exact upstream source is https://github.com/tulir/whatsmeow/tree/19d61352436f and the MPL-2.0 text is at `/licenses/MPL-2.0.txt`.

The image is opt-in (`profiles: ["voz"]`). It is not published upstream and is
not required for the core CRM.
