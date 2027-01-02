#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MANIFEST="${ROOT_DIR}/native/dagpipe/Cargo.toml"

if [[ ! -f "${MANIFEST}" ]]; then
  echo "missing dagpipe Cargo.toml: ${MANIFEST}" >&2
  exit 1
fi

if grep -qE 'vendor/pipeline_runtime|Jasonzhangf/routecodex\.git|Jasonzhangf/appsdk\.git' "${MANIFEST}"; then
  echo "dagpipe Cargo.toml still references legacy vendor/git AppSDK paths" >&2
  exit 1
fi

grep -q 'pipeline_runtime = "0.2.0"' "${MANIFEST}"
grep -q 'appsdk-table-engine = "0.2.0"' "${MANIFEST}"
grep -q 'appsdk-chip-compiler = "0.2.0"' "${MANIFEST}"
echo "dagpipe uses crates.io AppSDK 0.2.0 crates (no local vendor symlink needed)."
