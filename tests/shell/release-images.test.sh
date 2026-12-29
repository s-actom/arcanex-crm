#!/usr/bin/env bash
# scripts/release-images.sh against a file-backed fake registry and a fake git.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"

cat > "$TMP/bin/docker" <<'SH'
#!/usr/bin/env bash
key() { printf '%s' "$1" | tr '/:@' '___'; }
digest_for() { printf 'sha256:%064d' "$(printf '%s' "$1" | cksum | cut -d' ' -f1)"; }
resolve() {
  case "$1" in
    *@sha256:*) [ -f "$REG/obj/${1##*:}" ] && printf '%s' "${1#*@}" ;;
    *) cat "$REG/ref/$(key "$1")" 2>/dev/null ;;
  esac
}
[ "$1 $2" = "buildx imagetools" ] || exit 99
shift 2
verb="$1"; shift
if [ "$verb" = inspect ]; then
  # BROKEN_AFTER_WRITES: the reference only stops answering after that many writes.
  if [ -n "${BROKEN_AFTER_WRITES:-}" ] && [ "$(cat "$REG/writes" 2>/dev/null | wc -l)" -lt "$BROKEN_AFTER_WRITES" ]; then
    BROKEN_REF=""
  fi
  format=""
  case "$1" in
    --raw) format=raw; shift ;;
    --format) format="$2"; shift 2 ;;
  esac
  ref="$1"
  if [ -n "${BROKEN_REF:-}" ] && [ "$ref" = "$BROKEN_REF" ]; then
    echo "ERROR: ${BROKEN_ERROR:-unexpected status: 503 Service Unavailable}" >&2; exit 1
  fi
  digest="$(resolve "$ref")"
  [ -n "$digest" ] || { echo "ERROR: $ref: not found" >&2; exit 1; }
  obj="$REG/obj/${digest#sha256:}"
  # Like buildx: the template has no .Manifest.Manifests on a plain (non-index) manifest.
  case "$format" in *'.Manifest.Manifests'*) [ -s "$obj" ] || { echo "ERROR: can't evaluate field Manifests" >&2; exit 1; } ;; esac
  case "$format" in
    raw) if [ -s "$obj" ]; then echo '{"schemaVersion":2,"manifests":[]}'; else echo '{"schemaVersion":2,"config":{}}'; fi ;;
    '{{.Manifest.Digest}}') printf '%s\n' "$digest" ;;
    *.Platform.OS*) awk '{print $1}' "$obj" ;;
    *'{{.Digest}}'*) awk '{print $2}' "$obj" ;;
    *) exit 98 ;;
  esac
  exit 0
fi
[ "$verb" = create ] || exit 97
tags=""; sources=""
while [ $# -gt 0 ]; do
  case "$1" in
    --tag|-t) tags="$tags $2"; shift 2 ;;
    --prefer-index=false) shift ;;
    *) sources="$sources $1"; shift ;;
  esac
done
for tag in $tags; do
  echo "$tag" >> "$REG/attempts"
  count=$(($(cat "$REG/writes" 2>/dev/null | wc -l) + 1))
  if [ "${FAIL_WRITE:-0}" = "$count" ]; then echo "ERROR: unexpected status: 500" >&2; exit 1; fi
  set -- $sources
  if [ $# -eq 1 ]; then
    digest="$(resolve "$1")"
  else
    digest="$(digest_for "$sources")"
    : > "$REG/obj/${digest#sha256:}"
    for source in "$@"; do
      child="$(resolve "$source")"; [ -n "$child" ] || exit 1
      if [ -s "$REG/obj/${child#sha256:}" ]; then cat "$REG/obj/${child#sha256:}"; else echo "linux/plain $child"; fi >> "$REG/obj/${digest#sha256:}"
    done
  fi
  [ -n "$digest" ] || exit 1
  if [ "$tag" = "${CORRUPT_TAG:-}" ]; then
    digest="$(digest_for corrupt)"; echo "linux/amd64 $(digest_for other)" > "$REG/obj/${digest#sha256:}"
  fi
  printf '%s' "$digest" > "$REG/ref/$(key "$tag")"
  echo "$tag" >> "$REG/writes"
done
SH
cat > "$TMP/bin/git" <<'SH'
#!/usr/bin/env bash
[ "$1" = ls-remote ] || exit 99
[ "${GIT_BROKEN:-0}" = 0 ] || exit 128
for tag in $GIT_TAGS; do printf '%040d\trefs/tags/%s\n' 0 "$tag"; done
SH
chmod +x "$TMP/bin/docker" "$TMP/bin/git"

export PATH="$TMP/bin:$PATH"
export IMG_NS=registry.test/own
export CHECK_STABLE_WAIT=0
FOUR="arcanexcrm arcanexcrm-worker arcanexcrm-scheduler arcanexcrm-voice-agent"
FIVE="$FOUR arcanexcrm-wacalls"
key() { printf '%s' "$1" | tr '/:@' '___'; }
digest_for() { printf 'sha256:%064d' "$(printf '%s' "$1" | cksum | cut -d' ' -f1)"; }

new_registry() {
  export REG="$TMP/reg.$RANDOM$RANDOM"
  mkdir -p "$REG/ref" "$REG/obj"
  export GIT_TAGS="v1.4.0" FAIL_WRITE=0 BROKEN_REF="" BROKEN_ERROR="" CORRUPT_TAG="" GIT_BROKEN=0
}
put() { # <ref> <digest>
  printf '%s' "$2" > "$REG/ref/$(key "$1")"
}
object() { # <digest> <arch>...
  local digest="$1" arch; shift
  : > "$REG/obj/${digest#sha256:}"
  for arch in "$@"; do echo "linux/$arch $(digest_for "$digest $arch")" >> "$REG/obj/${digest#sha256:}"; done
}
version_tag() { case "$1" in arcanexcrm-wacalls) echo "v$2" ;; *) echo "$2" ;; esac; }
publish() { # <x.y.z> <image>...
  local version="$1" image digest; shift
  for image in "$@"; do
    digest="$(digest_for "$image $version")"
    object "$digest" amd64 arm64
    put "$IMG_NS/$image:$(version_tag "$image" "$version")" "$digest"
  done
}
stable_at() { # <x.y.z> <image>...
  local version="$1" image; shift
  for image in "$@"; do put "$IMG_NS/$image:stable" "$(digest_for "$image $version")"; done
}
stable_of() { cat "$REG/ref/$(key "$IMG_NS/$1:stable")" 2>/dev/null; }
writes() { cat "$REG/writes" 2>/dev/null | wc -l | tr -d ' '; }
attempts() { cat "$REG/attempts" 2>/dev/null | wc -l | tr -d ' '; }

FAILED=0
run() { OUT="$(bash "$ROOT/scripts/release-images.sh" "$@" 2>&1)"; CODE=$?; }
check() { # <description> <command...>
  local description="$1"; shift
  if "$@"; then echo "ok - $description"; else
    echo "not ok - $description (exit $CODE)"; printf '%s\n' "$OUT" | sed 's/^/    /'; FAILED=1
  fi
}
code() { [ "$CODE" = "$1" ]; }
says() { grep -Fq -- "$1" <<<"$OUT"; }
all_stable_at() {
  local image
  for image in $FIVE; do [ "$(stable_of "$image")" = "$(digest_for "$image $1")" ] || return 1; done
}

# --- published ---
new_registry; publish 1.4.0 arcanexcrm
# The workflows capture stdout only.
answer() { OUT="$(bash "$ROOT/scripts/release-images.sh" published "$@" 2>/dev/null)"; CODE=$?; }
answer arcanexcrm 1.4.0; check "published: yes" test "$CODE $OUT" = "0 yes"
answer arcanexcrm 1.5.0; check "published: a confirmed not found is no" test "$CODE $OUT" = "0 no"
for error in "unexpected status: 401 Unauthorized" "403 Forbidden" "429 Too Many Requests" \
  "unexpected status: 503 Service Unavailable" "dial tcp: lookup registry.test: no such host" \
  'error getting credentials: executable file not found in $PATH'; do
  BROKEN_REF="$IMG_NS/arcanexcrm:1.5.0" BROKEN_ERROR="$error" run published arcanexcrm 1.5.0
  check "published: '$error' is never absence" code 2
  BROKEN_REF="$IMG_NS/arcanexcrm:1.5.0" BROKEN_ERROR="$error" answer arcanexcrm 1.5.0
  check "published: '$error' prints nothing on stdout" test "$CODE $OUT" = "2 "
done

# --- promote ---
new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.3.0 $FIVE
GIT_TAGS="v1.3.0 v1.4.0"
run promote v1.4.0
check "promote moves the five" all_stable_at 1.4.0
check "promote succeeds" code 0

new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.3.0 $FIVE
object "$(digest_for "arcanexcrm-wacalls 1.4.0")" amd64
run promote v1.4.0
check "promote: WaCalls without arm64 fails" code 1
check "promote: nothing moves when one image is incomplete" test "$(writes)" = 0

new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FOUR; stable_at 1.3.0 $FIVE
run promote v1.4.0
check "promote: a missing version refuses with no write" test "$CODE $(writes)" = "1 0"
check "promote: says which version is missing" says "$IMG_NS/arcanexcrm-wacalls:v1.4.0 does not exist. Nothing was moved."

new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.3.0 $FIVE
GIT_TAGS="v1.3.0 v1.4.0"
FAIL_WRITE=3 run promote v1.4.0
check "promote: third write fails" code 1
check "promote: stops after the failed write" test "$(attempts) $(writes)" = "3 2"
check "promote: reports the image that moved" says "arcanexcrm-worker: v1.4.0"
check "promote: reports the image left behind" says "arcanexcrm-scheduler: v1.3.0"
check "promote: says how to repeat" says "Re-run failed jobs"
FAIL_WRITE=0 run promote v1.4.0
check "promote: repeating converges" all_stable_at 1.4.0
check "promote: repeating writes only the three left" test "$CODE $(writes)" = "0 5"

new_registry; publish 1.9.0 $FIVE; publish 1.10.0 $FIVE; stable_at 1.10.0 $FIVE
GIT_TAGS="v1.9.0 v1.10.0"
run promote v1.9.0
check "promote: 1.10.0 is newer than 1.9.0, no write" test "$CODE $(writes)" = "1 0"
check "promote: the older one promoted after it leaves stable on the newer" all_stable_at 1.10.0
stable_at 1.9.0 $FOUR
run promote v1.9.0
check "promote: a single newer stable refuses, no write" test "$CODE $(writes)" = "1 0"

new_registry; publish 1.4.0 $FIVE; stable_at 0.0.1 $FIVE; GIT_TAGS="v1.4.0 v1.5.0"
run promote v1.4.0
check "promote: an unidentified stable with a newer tag refuses" test "$CODE $(writes)" = "1 0"

new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.4.0 $FOUR; stable_at 1.3.0 arcanexcrm-wacalls
GIT_TAGS="v1.3.0 v1.4.0 v1.5.0 v2.0.0-rc1 nightly"
run promote v1.4.0
check "promote: a newer tag with no images does not block the repair" all_stable_at 1.4.0

for bad in v1.4.0-rc1 1.4.0 main v1.4 ""; do
  new_registry; publish 1.4.0 $FIVE
  run promote "$bad"
  check "promote: '$bad' is refused with no write" test "$CODE $(writes)" = "1 0"
done

new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.3.0 $FIVE
BROKEN_REF="$IMG_NS/arcanexcrm-wacalls:v1.4.0" run promote v1.4.0
check "promote: registry error, no write" test "$CODE $(writes)" = "2 0"
BROKEN_REF="$IMG_NS/arcanexcrm-wacalls:stable" GIT_TAGS="v1.3.0 v1.5.0" run promote v1.4.0
check "promote: registry error on stable, no write" test "$CODE $(writes)" = "2 0"
GIT_BROKEN=1 run promote v1.4.0
check "promote: unreadable git tags, no write" test "$CODE $(writes)" = "2 0"

new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.3.0 $FIVE; GIT_TAGS="v1.3.0 v1.4.0"
BROKEN_AFTER_WRITES=4 BROKEN_REF="$IMG_NS/arcanexcrm-wacalls:stable" run promote v1.4.0
check "promote: a read error half-way is exit 2 after four writes" test "$CODE $(writes)" = "2 4"
check "promote: a read error half-way still lists what moved" says "arcanexcrm-voice-agent: v1.4.0"
check "promote: a read error half-way says it stopped" says "stopped before finishing"
check "promote: a read error half-way says how to repeat" says "Re-run failed jobs"

# GitHub does not guarantee the order of the queue: any order must end on the newest.
for order in "1.4.0 1.9.0 1.10.0" "1.4.0 1.10.0 1.9.0" "1.9.0 1.4.0 1.10.0" \
  "1.9.0 1.10.0 1.4.0" "1.10.0 1.4.0 1.9.0" "1.10.0 1.9.0 1.4.0"; do
  new_registry; publish 1.3.0 $FIVE; stable_at 1.3.0 $FIVE
  for version in $order; do publish "$version" $FIVE; done
  GIT_TAGS="v1.3.0 v1.4.0 v1.9.0 v1.10.0"; newest=""; wrong=""
  for version in $order; do
    before="$(writes)"; run promote "v$version"
    # Each one either moves the five or, when a newer one went first, refuses and writes nothing.
    if [ -z "$newest" ] || [ "$(printf '%s\n' "$newest" "$version" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" = "$version" ]; then
      newest="$version"; [ "$CODE" = 0 ] || wrong="$wrong $version"
    else
      [ "$CODE $(writes)" = "1 $before" ] || wrong="$wrong $version"
    fi
    all_stable_at "$newest" || wrong="$wrong $version"
  done
  check "promote: arriving as $order ends on 1.10.0" all_stable_at 1.10.0
  check "promote: arriving as $order never goes back" test -z "$wrong"
done

# The newest release, and one stable that cannot be read from the start: nothing moves.
for image in arcanexcrm arcanexcrm-scheduler arcanexcrm-wacalls; do
  new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.3.0 $FIVE; GIT_TAGS="v1.3.0 v1.4.0"
  BROKEN_REF="$IMG_NS/$image:stable" run promote v1.4.0
  check "promote: unreadable $image:stable, no write" test "$CODE $(writes)" = "2 0"
  check "promote: unreadable $image:stable says nothing moved" says "Nothing was moved."
done

new_registry; publish 1.4.0 $FIVE; GIT_TAGS=""
run promote v1.4.0
check "promote: an empty tag list is an error, no write" test "$CODE $(writes)" = "2 0"
GIT_TAGS="v1.3.0"
run promote v1.4.0
check "promote: a tag list without this version is an error, no write" test "$CODE $(writes)" = "2 0"

# --- check-stable ---
new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.4.0 $FIVE; GIT_TAGS="v1.3.0 v1.4.0"
run check-stable; check "check-stable: the five agree" code 0
run check-stable v1.4.0; check "check-stable v: the five are that version" code 0
run check-stable v1.3.0; check "check-stable v: another version fails" code 1
stable_at 1.3.0 arcanexcrm-wacalls
run check-stable; check "check-stable: a mix fails" code 1
check "check-stable: names the odd one" says "arcanexcrm-wacalls: v1.3.0"
CHECK_STABLE_ATTEMPTS=3 run check-stable v1.4.0
check "check-stable: retries, then fails" test "$CODE $(grep -c '^attempt ' <<<"$OUT")" = "1 3"
BROKEN_REF="$IMG_NS/arcanexcrm:stable" run check-stable
check "check-stable: registry error is not a mix" code 2

new_registry; publish 1.4.0 $FIVE
run check-stable; check "check-stable: five missing stable tags fail" code 1
for image in $FIVE; do put "$IMG_NS/$image:stable" "$(digest_for "nobody $image")"; done
run check-stable; check "check-stable: five unknown stable tags fail" code 1

# --- CHECK_STABLE_ATTEMPTS ---
new_registry; publish 1.4.0 $FIVE; stable_at 1.4.0 $FIVE
for bad in 0 00 "" -1 many 1.5 99999999999999999999; do
  CHECK_STABLE_ATTEMPTS="$bad" run check-stable v1.4.0
  check "attempts '$bad' is refused" test "$CODE" != 0
  check "attempts '$bad' says which setting is wrong" says "::error::CHECK_STABLE_ATTEMPTS"
  check "attempts '$bad' never reads or passes" test "$(grep -Ec '^attempt |one release|unbound|syntax error|value too great' <<<"$OUT")" = 0
done
stable_at 0.0.1 arcanexcrm; GIT_TAGS="v1.4.0"
CHECK_STABLE_ATTEMPTS=08 run check-stable v1.4.0
check "attempts 08 is eight" test "$CODE $(grep -c '^attempt ' <<<"$OUT")" = "1 8"
for bad in 0 many; do
  new_registry; publish 1.3.0 $FIVE; publish 1.4.0 $FIVE; stable_at 1.3.0 $FIVE; GIT_TAGS="v1.3.0 v1.4.0"
  CHECK_STABLE_ATTEMPTS="$bad" run promote v1.4.0
  check "promote with attempts '$bad' writes nothing" test "$CODE $(writes)" = "1 0"
done

# --- name-wacalls ---
W="$IMG_NS/arcanexcrm-wacalls"
new_registry; P="$(digest_for plain-amd64)"; Q="$(digest_for plain-arm64)"; object "$P"; object "$Q"
run name-wacalls v1.4.0 "$P" "$Q"
check "name-wacalls: plain manifests are confirmed too" test "$CODE $(writes)" = "0 3"
A="$(digest_for tested-amd64)"; B="$(digest_for tested-arm64)"
fresh_digests() { new_registry; object "$A" amd64; object "$B" arm64; }

fresh_digests
run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls succeeds" code 0
check "name-wacalls: the version is named last" test "$(tr '\n' ' ' < "$REG/writes")" = "$W:v1.4.0-amd64 $W:v1.4.0-arm64 $W:v1.4.0 "
check "name-wacalls: amd64 name is the tested digest" test "$(cat "$REG/ref/$(key "$W:v1.4.0-amd64")")" = "$A"
check "name-wacalls: arm64 name is the tested digest" test "$(cat "$REG/ref/$(key "$W:v1.4.0-arm64")")" = "$B"
run name-wacalls v1.4.0 "" ""
check "name-wacalls: a published version is left alone" test "$CODE $(writes)" = "0 3"
run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls: repeating after success confirms and writes nothing" test "$CODE $(writes)" = "0 3"
object "$(digest_for other-build)" amd64; put "$W:v1.4.0" "$(digest_for other-build)"
run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls: repeating after a bad confirmation still fails" test "$CODE $(writes)" = "1 3"

# No digests (re-run of all jobs): the version is checked against its own -arch names.
fresh_digests; run name-wacalls v1.4.0 "$A" "$B"
object "$(digest_for other-build)" amd64; put "$W:v1.4.0" "$(digest_for other-build)"
run name-wacalls v1.4.0 "" ""
check "name-wacalls: no digests, a version with another image fails" test "$CODE $(writes)" = "1 3"
M="$(digest_for half-wrong)"
{ cat "$REG/obj/${A#sha256:}"; echo "linux/arm64 $(digest_for wrong-arm64)"; } > "$REG/obj/${M#sha256:}"
put "$W:v1.4.0" "$M"
run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls: only the arm64 half wrong fails" test "$CODE $(writes)" = "1 3"
for arch in amd64 arm64; do
  fresh_digests; run name-wacalls v1.4.0 "$A" "$B"; rm "$REG/ref/$(key "$W:v1.4.0-$arch")"
  run name-wacalls v1.4.0 "" ""
  check "name-wacalls: no digests and no -$arch name fails" test "$CODE $(writes)" = "1 3"
  check "name-wacalls: says -$arch is missing" says "$W:v1.4.0-$arch does not exist"
done

fresh_digests; put "$W:v1.4.0-amd64" "$(digest_for older-build)"
run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls: recovers when only -amd64 exists" test "$CODE $(cat "$REG/ref/$(key "$W:v1.4.0-amd64")")" = "0 $A"

fresh_digests
run name-wacalls v1.4.0 "$A" ""
check "name-wacalls: empty digest refused, no write" test "$CODE $(writes)" = "1 0"
check "name-wacalls: an empty digest says how to recover" says "Re-run all jobs"
run name-wacalls v1.4.0-rc1 "$A" "$B"
check "name-wacalls: -rc1 refused, no write" test "$CODE $(writes)" = "1 0"
BROKEN_REF="$W:v1.4.0" run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls: registry error, no write" test "$CODE $(writes)" = "2 0"
CORRUPT_TAG="$W:v1.4.0-amd64" run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls: a name on another digest fails before the version" test "$CODE $(writes)" = "1 1"
fresh_digests
CORRUPT_TAG="$W:v1.4.0" run name-wacalls v1.4.0 "$A" "$B"
check "name-wacalls: a version that lacks the tested images fails" code 1

[ "$FAILED" = 0 ] && echo "release-images: all cases passed"
exit "$FAILED"
