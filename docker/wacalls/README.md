# WaCalls image

This directory builds the optional WhatsApp voice-call bridge from the public
MIT-licensed WaCalls source at a pinned commit.

- Upstream: https://github.com/JotaDev66/WaCalls
- Maintained public source: https://github.com/DeskLabs-OpenSource/WaCalls
- Pinned commit: `a6f66b912b6eb3e6970dae8b6460d54370426714`
- Image: `ghcr.io/s-actom/arcanex-wacalls:<version>`
- License: MIT; the upstream license is copied into the image.

The image is opt-in (`profiles: ["voz"]`). It is not published upstream and is
not required for the core CRM.
