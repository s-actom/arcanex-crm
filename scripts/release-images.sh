#!/usr/bin/env bash
# Names and promotes the released images.
#
#   release-images.sh published <image> <tag>          prints yes or no
#   release-images.sh name-wacalls <vX.Y.Z> <amd64 digest> <arm64 digest>
#   release-images.sh promote <vX.Y.Z>                 moves `stable` on the five images
#   release-images.sh check-stable [vX.Y.Z]
#
# Exit: 0 done, 1 refused or mixed, 2 the registry or git could not answer.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/selfhost-kit/_manifestos.sh"

CRM_IMAGES="arcanexcrm arcanexcrm-worker arcanexcrm-scheduler arcanexcrm-voice-agent"
ALL_IMAGES="$CRM_IMAGES arcanexcrm-wacalls"
IMG_NS="${IMG_NS:-ghcr.io/$(printf '%s' "${GITHUB_REPOSITORY_OWNER:?set IMG_NS or GITHUB_REPOSITORY_OWNER}" | tr '[:upper:]' '[:lower:]')}"

fail() { echo "::error::$1" >&2; exit "${2:-1}"; }

exact_version() {
  [[ "$1" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "'$1' is not an exact vX.Y.Z version"
}

# WaCalls keeps the leading v in its tag; the other four do not.
version_tag() {
  if [ "$1" = arcanexcrm-wacalls ]; then printf '%s\n' "$2"; else printf '%s\n' "${2#v}"; fi
}

# Prints the digest of a reference. 1 = the registry confirmed it does not exist,
# 2 = no answer. Only buildx's exact "not found" line counts as absence.
digest_of() {
  local out errors
  errors="$(mktemp)"
  if out="$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$1" 2>"$errors")"; then
    rm -f "$errors"
    case "$out" in sha256:*) printf '%s\n' "$out"; return 0 ;; esac
  elif grep -Fxq "ERROR: $1: not found" "$errors"; then
    rm -f "$errors"
    return 1
  else
    cat "$errors" >&2
    rm -f "$errors"
  fi
  echo "::error::the registry did not answer for $1" >&2
  return 2
}

# Like digest_of, but absence is an empty answer.
digest_or_empty() {
  local status=0
  digest_of "$1" || status=$?
  [ "$status" -ne 2 ] || return 2
}

# Exact vX.Y.Z git tags of the repository, newest first.
release_tags() {
  local refs
  refs="$(git ls-remote --tags --refs origin)" || { echo "::error::could not list git tags" >&2; return 2; }
  printf '%s\n' "$refs" | sed -nE 's#^.*refs/tags/v([0-9]+\.[0-9]+\.[0-9]+)$#\1#p' \
    | sort -t. -k1,1nr -k2,2nr -k3,3nr | sed 's/^/v/'
}

# Which release a digest of an image belongs to; empty when none does.
version_of() { # <image> <digest> <tags, newest first>
  local tag found
  for tag in $3; do
    found="$(digest_or_empty "$IMG_NS/$1:$(version_tag "$1" "$tag")")" || return 2
    if [ "$found" = "$2" ]; then printf '%s\n' "$tag"; return 0; fi
  done
}

cmd_published() {
  local status=0
  digest_of "$IMG_NS/$1:$2" >/dev/null || status=$?
  case "$status" in
    0) echo yes ;;
    1) echo no ;;
    *) exit 2 ;;
  esac
}

# The platform manifests behind a digest, or the digest itself when it is one.
manifests_of() {
  local raw children
  # buildx errors on .Manifest.Manifests for a plain manifest, so look first.
  raw="$(docker buildx imagetools inspect --raw "$1@$2")" || return 2
  if ! grep -Fq '"manifests"' <<<"$raw"; then printf '%s\n' "$2"; return 0; fi
  children="$(docker buildx imagetools inspect --format '{{range .Manifest.Manifests}}{{.Digest}}{{println}}{{end}}' "$1@$2")" || return 2
  printf '%s\n' "$children"
}

# Names exactly one digest: --prefer-index=false stops buildx from wrapping it.
name_digest() { # <name> <repository> <digest>
  local named
  docker buildx imagetools create --prefer-index=false --tag "$1" "$2@$3"
  named="$(digest_of "$1")" || fail "$1 was not found after naming it" 2
  [ "$named" = "$3" ] || fail "$1 is $named, not the tested $3"
}

# The digest a -<arch> name points to, for a run that was handed none.
named_digest() { # <reference>
  local status=0
  digest_of "$1" || status=$?
  [ "$status" -ne 1 ] || fail "$1 does not exist: the published version cannot be confirmed"
  return "$status"
}

# The version must hold the images that were tested.
confirm_holds() { # <repository> <version> <digest>...
  local base="$1" version="$2" digest named tested child
  shift 2
  digest="$(digest_of "$base:$version")" || fail "$base:$version was not found after naming it" 2
  named="$(manifests_of "$base" "$digest")" || exit 2
  for digest in "$@"; do
    tested="$(manifests_of "$base" "$digest")" || exit 2
    for child in $tested; do
      grep -Fxq "$child" <<<"$named" || fail "$base:$version does not hold the tested image $digest"
    done
  done
}

cmd_name_wacalls() {
  local version="$1" amd64="$2" arm64="$3" base="$IMG_NS/arcanexcrm-wacalls" existing digest
  exact_version "$version"
  existing="$(digest_or_empty "$base:$version")" || exit 2
  if [ -n "$existing" ]; then
    echo "$base:$version is already published; leaving it as it is"
    # Never skipped: after 're-run all jobs' there are no digests, only the -<arch> names.
    [ -n "$amd64" ] || amd64="$(named_digest "$base:$version-amd64")" || exit $?
    [ -n "$arm64" ] || arm64="$(named_digest "$base:$version-arm64")" || exit $?
    confirm_holds "$base" "$version" "$amd64" "$arm64"
    return 0
  fi
  for digest in "$amd64" "$arm64"; do
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "missing tested WaCalls digest (got '$digest'): use 'Re-run all jobs' (published versions are skipped)"
  done
  name_digest "$base:$version-amd64" "$base" "$amd64"
  name_digest "$base:$version-arm64" "$base" "$arm64"
  # The version goes last: it only exists once both architectures are named.
  docker buildx imagetools create --tag "$base:$version" "$base@$amd64" "$base@$arm64"
  confirm_holds "$base" "$version" "$amd64" "$arm64"
}

# Shows what each `stable` is; succeeds only when the five are one release.
report_stable() { # [vX.Y.Z]
  local version="$1" image stable found tags="" common="" mixed=0 unread=0
  for image in $ALL_IMAGES; do
    if ! stable="$(digest_or_empty "$IMG_NS/$image:stable")"; then
      echo "  $image: not read"; unread=1; continue
    fi
    found=""
    if [ -n "$stable" ] && [ -n "$version" ]; then
      found="$(digest_or_empty "$IMG_NS/$image:$(version_tag "$image" "$version")")" || return 2
      if [ "$found" = "$stable" ]; then found="$version"; else found=""; fi
    fi
    if [ -n "$stable" ] && [ -z "$found" ]; then
      [ -n "$tags" ] || tags="$(release_tags)" || return 2
      found="$(version_of "$image" "$stable" "$tags")" || return 2
    fi
    echo "  $image: ${found:-unknown version} ${stable:-no stable tag}"
    [ -n "$common" ] || common="${version:-$found}"
    if [ -z "$found" ] || [ "$found" != "$common" ]; then mixed=1; fi
  done
  [ "$unread" -eq 0 ] || return 2
  return "$mixed"
}

# Read and validated in one place: 0 attempts or a text would otherwise reach bash arithmetic.
stable_attempts() {
  local value="${CHECK_STABLE_ATTEMPTS-1}"
  [[ "$value" =~ ^0*[1-9][0-9]{0,3}$ ]] || fail "CHECK_STABLE_ATTEMPTS must be a whole number from 1 to 9999, not '$value'"
  echo "$((10#$value))"
}

cmd_check_stable() {
  local version="${1:-}" attempts attempt status
  attempts="$(stable_attempts)" || return 1
  [ -z "$version" ] || exact_version "$version"
  for ((attempt = 1; attempt <= attempts; attempt++)); do
    echo "attempt $attempt of $attempts: stable${version:+ against $version}"
    status=0
    report_stable "$version" || status=$?
    if [ "$status" -eq 0 ]; then echo "stable is one release on the five images"; return 0; fi
    [ "$attempt" -eq "$attempts" ] || sleep "${CHECK_STABLE_WAIT:-30}"
  done
  if [ "$status" -eq 2 ]; then
    echo "::error::could not read stable; this says nothing about the images" >&2
    return 2
  fi
  echo "::error::stable is MIXED or is not ${version:-one known release}; see the list above." >&2
  echo "::error::Installing from stable now can combine different versions. The registry has no" >&2
  echo "::error::transaction across five repositories: use 'Re-run failed jobs' on the run of that tag." >&2
  return 1
}

cmd_promote() {
  local version="$1" image ref want stable tags tag newer="" found wanted="" failed=0 status=0
  exact_version "$version"
  # A bad setting must stop here, not after `stable` has moved.
  stable_attempts >/dev/null

  # Everything is checked before the first write.
  for image in $ALL_IMAGES; do
    ref="$IMG_NS/$image:$(version_tag "$image" "$version")"
    status=0
    want="$(digest_of "$ref")" || status=$?
    [ "$status" -ne 1 ] || fail "$ref does not exist. Nothing was moved."
    [ "$status" -eq 0 ] || exit "$status"
    manifesto_tem_plataforma "$ref" linux/amd64
    manifesto_tem_plataforma "$ref" linux/arm64
    wanted="$wanted $image@$want"
  done

  # `stable` never goes back. Versions are compared as numbers: 1.10.0 > 1.9.0.
  tags="$(release_tags)" || exit 2
  # A list without this version is incomplete, and would switch the protection off.
  grep -Fxq "$version" <<<"$tags" || fail "the git tag list does not contain $version. Nothing was moved." 2
  for tag in $tags; do
    [ "$tag" != "$version" ] || continue
    [ "$(printf '%s\n' "${tag#v}" "${version#v}" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" != "${tag#v}" ] \
      || newer="$newer $tag"
  done
  # All five `stable` are read before the first write: an unreadable one stops with nothing moved.
  for ref in $wanted; do
    image="${ref%@*}"
    stable="$(digest_or_empty "$IMG_NS/$image:stable")" || fail "could not read $image:stable. Nothing was moved." 2
    if [ -z "$newer" ] || [ -z "$stable" ] || [ "$stable" = "${ref#*@}" ]; then continue; fi
    found="$(version_of "$image" "$stable" "$tags")" || fail "could not identify $image:stable. Nothing was moved." 2
    [ -n "$found" ] || fail "$image:stable is no known release and newer tags exist:$newer. Nothing was moved."
    case " $newer " in
      *" $found "*) fail "$image:stable is $found, newer than $version. Nothing was moved." ;;
    esac
  done

  for ref in $wanted; do
    image="${ref%@*}"
    stable="$(digest_or_empty "$IMG_NS/$image:stable")" || { failed=2; break; }
    [ "$stable" != "${ref#*@}" ] || continue
    docker buildx imagetools create --prefer-index=false \
      --tag "$IMG_NS/$image:stable" "$IMG_NS/$image@${ref#*@}" || { failed=1; break; }
  done
  # Also after a failed write: it says which image was left on which version.
  status=0
  cmd_check_stable "$version" || status=$?
  if [ "$status" -ne 0 ] || [ "$failed" -ne 0 ]; then
    echo "::error::the promotion of $version stopped before finishing: use 'Re-run failed jobs' on the run of that tag." >&2
  fi
  [ "$status" -eq 0 ] || return "$status"
  return "$failed"
}

command="${1:-}"
[ $# -eq 0 ] || shift
case "$command" in
  published) cmd_published "$@" ;;
  name-wacalls) cmd_name_wacalls "$@" ;;
  promote) cmd_promote "${1:-}" ;;
  check-stable) cmd_check_stable "$@" ;;
  *) fail "usage: release-images.sh published|name-wacalls|promote|check-stable" ;;
esac
