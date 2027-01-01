#!/usr/bin/env bash
set -euo pipefail

# Persistent macOS Keychain code-signing identity resolver for zterm v3.
# Resolution order:
#   1. ZTERM_MAC_SIGN_IDENTITY (explicit env var; rejects ad-hoc values)
#   2. First valid "Apple Development: ..." identity in Keychain
#   3. "ZTerm Local Code Signing" identity in Keychain
# Strictly fails closed when no valid persistent identity exists.
# Ad-hoc signing is permanently forbidden.

trim_whitespace() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "${value}"
}

reject_adhoc_identity() {
  local candidate="$1"
  local lowered
  lowered="$(printf '%s' "${candidate}" | tr '[:upper:]' '[:lower:]')"
  if [[ "${candidate}" == "-" || "${lowered}" == "adhoc" || "${lowered}" == "ad-hoc" ]]; then
    echo "[resolve-sign-identity] ERROR: ad-hoc signing identity is forbidden: ${candidate}" >&2
    exit 1
  fi
}

explicit_raw="${ZTERM_MAC_SIGN_IDENTITY:-}"
explicit="$(trim_whitespace "${explicit_raw}")"
if [[ -n "${explicit}" ]]; then
  reject_adhoc_identity "${explicit}"
  printf '%s\n' "${explicit}"
  exit 0
fi

if ! command -v security >/dev/null 2>&1; then
  echo "[resolve-sign-identity] ERROR: macOS security tool not available; cannot resolve persistent signing identity" >&2
  exit 1
fi

identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"

selected="$(printf '%s\n' "${identities}" | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n1 || true)"
if [[ -z "${selected}" ]]; then
  selected="$(printf '%s\n' "${identities}" | sed -n 's/.*"\(ZTerm Local Code Signing\)".*/\1/p' | head -n1 || true)"
fi

selected="$(trim_whitespace "${selected}")"
if [[ -z "${selected}" ]]; then
  echo "[resolve-sign-identity] ERROR: no valid persistent Keychain code-signing identity found (ad-hoc signing is forbidden)" >&2
  exit 1
fi

reject_adhoc_identity "${selected}"
printf '%s\n' "${selected}"
