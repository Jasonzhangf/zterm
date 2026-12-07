#!/usr/bin/env bash
set -euo pipefail

bundle=${1:?macOS app bundle required}
identity=${2:-}
if [[ "$identity" == '-' ]]; then
  echo 'Ad-hoc signing is forbidden for zterm macOS bundles.' >&2
  exit 1
fi

identities=$(/usr/bin/security find-identity -v -p codesigning)
if [[ -z "$identity" ]]; then
  identity=$(sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' <<< "$identities" | head -n 1)
fi
if [[ -z "$identity" ]]; then
  identity=$(sed -n 's/.*"\(ZTerm Local Code Signing\)".*/\1/p' <<< "$identities" | head -n 1)
fi
if [[ -z "$identity" ]] || ! grep -Fq -- "$identity" <<< "$identities"; then
  echo 'No valid macOS certificate signing identity found for zterm.' >&2
  exit 1
fi

/usr/bin/xattr -cr "$bundle"
/usr/bin/codesign --force --deep --sign "$identity" "$bundle"
/usr/bin/codesign --verify --deep --strict -R='certificate leaf[subject.CN] exists' "$bundle"
