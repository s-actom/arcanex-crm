# syntax=docker/dockerfile:1
#
# Arcanex CRM's build of WaCalls, the optional WhatsApp voice-call bridge.
#
# Upstream: https://github.com/JotaDev66/WaCalls (MIT, Copyright (c) 2026 jotadev66)
# Built from the public maintained fork:
#   https://github.com/DeskLabs-OpenSource/WaCalls
# Pinned commit: a6f66b912b6eb3e6970dae8b6460d54370426714
#
# The commit is pinned and the source is fetched from the public repository at
# build time. The resulting image is published by Arcanex CI under the Arcanex
# registry; it is not a republication of another vendor's image. The upstream
# MIT license is copied into the image.

ARG WACALLS_REPO=https://github.com/DeskLabs-OpenSource/WaCalls.git
ARG WACALLS_COMMIT=a6f66b912b6eb3e6970dae8b6460d54370426714

FROM node:22-alpine AS web
ARG WACALLS_REPO
ARG WACALLS_COMMIT
RUN apk add --no-cache git \
    && git clone --filter=blob:none "${WACALLS_REPO}" /src \
    && cd /src && git checkout "${WACALLS_COMMIT}"
WORKDIR /src/client
RUN npm ci
RUN npm run build

FROM golang:1.26-alpine AS build
ARG WACALLS_REPO
ARG WACALLS_COMMIT
RUN apk add --no-cache git
COPY collect-go-licenses.sh /usr/local/bin/collect-go-licenses.sh
COPY go-license-fallbacks /usr/local/share/wacalls/go-license-fallbacks
RUN git clone --filter=blob:none "${WACALLS_REPO}" /src \
    && cd /src && git checkout "${WACALLS_COMMIT}"
WORKDIR /src
# Keep a licence + source inventory for the pinned Go module graph in the image.
# The committed fallback texts cover modules whose source tree yields no licence
# file; they are read from the build context, never fetched from the network.
RUN go mod download all \
    && sh /usr/local/bin/collect-go-licenses.sh /out/go-licenses /usr/local/share/wacalls/go-license-fallbacks
COPY --from=web /src/client/dist ./internal/app/webui/dist
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /out/wacalls ./cmd/server

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S app && adduser -S -G app -h /app app \
    && mkdir -p /data /licenses && chown -R app:app /data /app
WORKDIR /app
COPY --from=build /out/wacalls /usr/local/bin/wacalls
COPY --from=build /src/LICENSE /licenses/WaCalls-LICENSE
COPY --from=build /src/internal/voip/codec/mlow/LICENSE /licenses/mlow/LICENSE
COPY --from=build /out/go-licenses /licenses/go
COPY THIRD_PARTY_NOTICES.md /licenses/THIRD_PARTY_NOTICES.md
COPY MPL-2.0.txt /licenses/MPL-2.0.txt
USER app
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1 || exit 1
ENTRYPOINT ["wacalls"]
CMD ["-addr=:8080", "-db=/data/wacalls.db"]
