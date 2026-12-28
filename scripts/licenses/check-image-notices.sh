#!/usr/bin/env bash
# Verify that an image built from this tree carries the project and dependency notices.
# Usage: scripts/licenses/check-image-notices.sh <image> <app|worker|scheduler|voice-agent|wacalls>
set -euo pipefail

image="${1:?usage: check-image-notices.sh <image> <app|worker|scheduler|voice-agent|wacalls>}"
variant="${2:?usage: check-image-notices.sh <image> <app|worker|scheduler|voice-agent|wacalls>}"

case "$variant" in
  app|worker|scheduler|voice-agent|wacalls) ;;
  *)
    echo "::error::unknown image variant: $variant" >&2
    exit 2
    ;;
esac

if [ "$variant" = "wacalls" ]; then
  docker run --rm --entrypoint sh "$image" -c '
    set -eu
    for path in \
      /licenses/WaCalls-LICENSE \
      /licenses/mlow/LICENSE \
      /licenses/THIRD_PARTY_NOTICES.md \
      /licenses/MPL-2.0.txt \
      /licenses/go/MODULES.txt \
      /licenses/go/FALLBACKS.txt; do
      if [ ! -s "$path" ]; then
        echo "::error::missing or empty WaCalls licence file in the image: $path" >&2
        exit 1
      fi
    done
    grep -q "jotadev66" /licenses/WaCalls-LICENSE
    grep -q "Permission is hereby granted" /licenses/mlow/LICENSE
    grep -q "whatsmeow" /licenses/THIRD_PARTY_NOTICES.md
    grep -q "https://github.com/tulir/whatsmeow/tree/19d61352436f" /licenses/THIRD_PARTY_NOTICES.md
    grep -q "Mozilla Public License Version 2.0" /licenses/MPL-2.0.txt
    grep -q "whatsmeow" /licenses/go/MODULES.txt
    grep -q "Fallback licence files" /licenses/go/FALLBACKS.txt
    awk -F "\t" "\$0 !~ /^#/ && \$2 == 0 { bad = 1 } END { exit bad }" /licenses/go/MODULES.txt
    find /licenses/go/modules -type f | grep -q .
  ' sh
  echo "licence notices present: $image (wacalls)"
  exit 0
fi

base="/usr/share/licenses/arcanex-crm"
required=(
  "$base/LICENSE"
  "$base/NOTICE"
  "$base/THIRD_PARTY_NOTICES.md"
  "$base/licenses/MPL-2.0.txt"
  "$base/licenses/LGPL-3.0-or-later.txt"
  "$base/licenses/FSL-1.1-Apache-2.0.txt"
  "$base/licenses/npm-resolved/manifest.json"
)
if [ "$variant" != "scheduler" ]; then
  required+=("$base/npm/THIRD_PARTY_LICENSES.txt")
fi
if [ "$variant" = "app" ]; then
  required+=("$base/OFL.txt")
fi

docker run --rm --entrypoint sh \
  -e GATE_BASE="$base" -e GATE_VARIANT="$variant" \
  "$image" -c '
  set -eu
  base="$GATE_BASE"
  variant="$GATE_VARIANT"
  for path in "$@"; do
    if [ ! -s "$path" ]; then
      echo "::error::missing or empty licence file in the image: $path" >&2
      exit 1
    fi
  done
  expected_license_sha256="ccccb8d3a45ca43671bdf40b9659ff38edb03631adb720b68cbd2a3b30f5dd5f"
  [ "$(sha256sum "$base/LICENSE" | awk "{print \$1}")" = "$expected_license_sha256" ]
  grep -q "Copyright (c) 2026 Gonçalo Ferro" "$base/LICENSE"
  grep -q "Permission is hereby granted" "$base/LICENSE"
  grep -q "ARCANEX CRM" "$base/NOTICE"
  grep -q "WaCalls" "$base/THIRD_PARTY_NOTICES.md"
  grep -q "https://github.com/tulir/whatsmeow/tree/19d61352436f" "$base/THIRD_PARTY_NOTICES.md"
  grep -q "https://github.com/lovell/sharp-libvips" "$base/THIRD_PARTY_NOTICES.md"
  grep -q "https://github.com/getsentry/toolkit" "$base/THIRD_PARTY_NOTICES.md"
  if [ "$variant" != "scheduler" ]; then
    grep -q "Declared license" "$base/npm/THIRD_PARTY_LICENSES.txt"
    grep -q "Packages without a shipped license file: 0" "$base/npm/THIRD_PARTY_LICENSES.txt"
  fi
  if [ "$variant" = "app" ]; then
    grep -q "SIL Open Font License" "$base/OFL.txt"
  fi
' sh "${required[@]}"

echo "licence notices present: $image ($variant)"
