#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
V3_ROOT="$(cd "${ANDROID_APP_DIR}/../.." && pwd)"
NATIVE_DIR="${ANDROID_APP_DIR}/native"
UI_KIT_DIR="${V3_ROOT}/packages/ui-kit"
ASSETS_PUBLIC_DIR="${NATIVE_DIR}/app/build/generated/webAssets/public"
APK_OUT="${NATIVE_DIR}/app/build/outputs/apk/debug/app-debug.apk"

VERSION_NAME="3.0.0-alpha.1"
VERSION_CODE="1"
COPY_TO=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version-name)
      [ "$#" -ge 2 ] || { echo "[build-v3-debug-apk] ERROR: --version-name requires a value" >&2; exit 2; }
      VERSION_NAME="$2"
      shift 2
      ;;
    --version-code)
      [ "$#" -ge 2 ] || { echo "[build-v3-debug-apk] ERROR: --version-code requires a value" >&2; exit 2; }
      VERSION_CODE="$2"
      shift 2
      ;;
    --out)
      [ "$#" -ge 2 ] || { echo "[build-v3-debug-apk] ERROR: --out requires a path" >&2; exit 2; }
      COPY_TO="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: build-v3-debug-apk.sh [--version-name <v>] [--version-code <N>] [--out <apk-path>]"
      exit 0
      ;;
    *)
      echo "[build-v3-debug-apk] ERROR: unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "${VERSION_NAME}" ] || ! printf '%s' "${VERSION_CODE}" | grep -qE '^[1-9][0-9]*$'; then
  echo "[build-v3-debug-apk] ERROR: invalid versionName=${VERSION_NAME} versionCode=${VERSION_CODE}" >&2
  exit 2
fi

resolve_wasm() {
  local candidates=(
    "${ZTERM_V3_WASM_PATH:-}"
    "/Volumes/Intel/cargo-target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm"
    "${V3_ROOT}/target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm"
  )
  local cand
  for cand in "${candidates[@]}"; do
    if [ -n "${cand}" ] && [ -f "${cand}" ]; then
      printf '%s\n' "${cand}"
      return 0
    fi
  done
  return 1
}

resolve_gradle() {
  local found
  found="$(ls -1 "${HOME}/.gradle/wrapper/dists/gradle-9.5.1-bin/"*/gradle-9.5.1/bin/gradle 2>/dev/null | head -n 1 || true)"
  if [ -n "${found}" ] && [ -x "${found}" ]; then
    printf '%s\n' "${found}"
    return 0
  fi
  if command -v gradle >/dev/null 2>&1; then
    command -v gradle
    return 0
  fi
  return 1
}

SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-${HOME}/Library/Android/sdk}}"
if [ ! -d "${SDK_DIR}/platforms/android-35" ]; then
  echo "[build-v3-debug-apk] ERROR: Android SDK platform android-35 missing under ${SDK_DIR}" >&2
  exit 1
fi

WASM_PATH="$(resolve_wasm || true)"
if [ -z "${WASM_PATH}" ]; then
  echo "[build-v3-debug-apk] ERROR: zterm_v3_abi_wasm.wasm not found" >&2
  exit 1
fi

GRADLE_BIN="$(resolve_gradle || true)"
if [ -z "${GRADLE_BIN}" ]; then
  echo "[build-v3-debug-apk] ERROR: gradle 9.5.1 binary not found" >&2
  exit 1
fi

# Verify WASM has zero imports before bundling.
node - "${WASM_PATH}" <<'JS'
const fs = require("node:fs");
const bytes = fs.readFileSync(process.argv[2]);
const mod = new WebAssembly.Module(bytes);
const imports = WebAssembly.Module.imports(mod);
if (imports.length !== 0) {
  console.error(`[build-v3-debug-apk] ERROR: WASM has ${imports.length} forbidden import(s)`);
  process.exit(1);
}
JS

echo "[build-v3-debug-apk] staging web assets from ${UI_KIT_DIR} + ${WASM_PATH}"
rm -rf "${ASSETS_PUBLIC_DIR}"
mkdir -p "${ASSETS_PUBLIC_DIR}/src"

cp "${UI_KIT_DIR}/index.html" "${ASSETS_PUBLIC_DIR}/index.html"
python3 - "${UI_KIT_DIR}/src" "${ASSETS_PUBLIC_DIR}/src" <<'PY'
import os, shutil, sys
src_root, dst_root = sys.argv[1], sys.argv[2]
skip_root = {"index.mjs", "workspace-projection.mjs"}
count = 0
for dirpath, _, filenames in os.walk(src_root):
    rel_dir = os.path.relpath(dirpath, src_root)
    for fname in sorted(filenames):
        if fname.endswith(".test.mjs"):
            continue
        if rel_dir == "." and fname in skip_root:
            continue
        if not fname.endswith((".mjs", ".css", ".js", ".svg", ".json")):
            continue
        target_dir = dst_root if rel_dir == "." else os.path.join(dst_root, rel_dir)
        os.makedirs(target_dir, exist_ok=True)
        shutil.copy2(os.path.join(dirpath, fname), os.path.join(target_dir, fname))
        count += 1
print(f"[build-v3-debug-apk] staged {count} ui-kit asset file(s)")
PY
cp "${WASM_PATH}" "${ASSETS_PUBLIC_DIR}/zterm_v3_abi_wasm.wasm"

echo "[build-v3-debug-apk] running offline Gradle assembleDebug (${VERSION_NAME}, code=${VERSION_CODE})"
ANDROID_HOME="${SDK_DIR}" \
ANDROID_SDK_ROOT="${SDK_DIR}" \
"${GRADLE_BIN}" -p "${NATIVE_DIR}" --offline --no-daemon \
  "-PztermV3VersionName=${VERSION_NAME}" \
  "-PztermV3VersionCode=${VERSION_CODE}" \
  :app:assembleDebug

if [ ! -f "${APK_OUT}" ]; then
  echo "[build-v3-debug-apk] ERROR: expected APK missing at ${APK_OUT}" >&2
  exit 1
fi

FINAL_APK="${APK_OUT}"
if [ -n "${COPY_TO}" ]; then
  mkdir -p "$(dirname "${COPY_TO}")"
  cp "${APK_OUT}" "${COPY_TO}"
  FINAL_APK="${COPY_TO}"
fi

echo "[build-v3-debug-apk] verifying APK asset entries"
python3 - "${FINAL_APK}" "${ASSETS_PUBLIC_DIR}" <<'PY'
import os, sys, zipfile
apk_path, staged_dir = sys.argv[1], sys.argv[2]
required = {
    "assets/public/index.html",
    "assets/public/zterm_v3_abi_wasm.wasm",
}
for dirpath, _, filenames in os.walk(staged_dir):
    for fname in filenames:
        rel = os.path.relpath(os.path.join(dirpath, fname), staged_dir)
        required.add(os.path.join("assets/public", rel).replace(os.sep, "/"))
with zipfile.ZipFile(apk_path, "r") as zf:
    names = set(zf.namelist())
missing = sorted(required - names)
if missing:
    print(f"[build-v3-debug-apk] ERROR: APK missing entries: {missing}", file=sys.stderr)
    sys.exit(1)
print(f"[build-v3-debug-apk] APK verified OK: {apk_path} ({len(names)} entries, {len(required)} public assets)")
PY
