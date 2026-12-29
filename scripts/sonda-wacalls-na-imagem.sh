#!/usr/bin/env bash
# Native boot probe of a WaCalls image: its HEALTHCHECK and /healthz through the
# published port. It does not make a call.
set -euo pipefail

sonda_wacalls_imagem() { # <image>
  local image="${1:-}" name="wacalls-smoke-$$" state health
  [ -n "$image" ] || { printf 'usage: sonda-wacalls-na-imagem.sh <image>\n' >&2; return 1; }
  # A RETURN trap outlives the function: it removes itself.
  trap 'docker rm -f "$name" >/dev/null 2>&1 || true; trap - RETURN' RETURN
  # The image checks every 30s; a shorter interval only makes the probe faster.
  docker run -d --name "$name" --health-interval=2s \
    -e WACALLS_ADMIN_USER=admin -e WACALLS_ADMIN_PASSWORD=smoke-password \
    -p 127.0.0.1:18080:8080 "$image" >/dev/null || return 1
  for _ in $(seq 1 30); do
    state="$(docker inspect --format '{{.State.Status}}' "$name" 2>/dev/null)" || state=exited
    health="$(docker inspect --format '{{.State.Health.Status}}' "$name" 2>/dev/null)" || health=""
    [ "$state" = running ] && [ "$health" != unhealthy ] || break
    if [ "$health" = healthy ] && curl -fsS --max-time 2 http://127.0.0.1:18080/healthz >/dev/null; then
      printf 'WaCalls is healthy and answers /healthz\n'
      return 0
    fi
    sleep 2
  done
  printf '::error::WaCalls did not become healthy (state %s, health %s)\n' "${state:-?}" "${health:-none}" >&2
  docker logs "$name" 2>&1 | tail -30 >&2 || true
  return 1
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  sonda_wacalls_imagem "${1:-}"
fi
