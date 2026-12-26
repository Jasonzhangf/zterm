#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ANDROID_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${ANDROID_DIR}/.." && pwd)"
DAEMON_DIR="${REPO_ROOT}/packages/daemon-lite"
JNI_LIBS="${ANDROID_DIR}/native/android/app/src/main/jniLibs/arm64-v8a"
OUTPUT_SO="${JNI_LIBS}/libzterm_daemon_lite.so"

PROFILE="${ZTERM_DAEMON_LITE_PROFILE:-release}"
CARGO_PROFILE_ARGS=()
TARGET_SUBDIR="debug"
if [[ "${PROFILE}" == "release" ]]; then
  CARGO_PROFILE_ARGS+=(--release)
  TARGET_SUBDIR="release"
elif [[ "${PROFILE}" != "debug" ]]; then
  echo "unsupported ZTERM_DAEMON_LITE_PROFILE=${PROFILE} (expected release or debug)" >&2
  exit 1
fi

SDK_ROOT="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
NDK="${ANDROID_NDK_HOME:-}"
if [[ -z "${NDK}" ]]; then
  shopt -s nullglob
  ndk_candidates=("${SDK_ROOT}"/ndk/*)
  shopt -u nullglob
  if [[ ${#ndk_candidates[@]} -gt 0 ]]; then
    NDK="$(printf '%s\n' "${ndk_candidates[@]}" | sort -V | tail -n 1)"
  fi
fi
if [[ -z "${NDK}" ]]; then
  echo "missing Android NDK; set ANDROID_NDK_HOME or install one under ${SDK_ROOT}/ndk" >&2
  exit 1
fi

TOOLCHAIN=""
for host_tag in darwin-x86_64 darwin-arm64 linux-x86_64; do
  if [[ -d "${NDK}/toolchains/llvm/prebuilt/${host_tag}/bin" ]]; then
    TOOLCHAIN="${NDK}/toolchains/llvm/prebuilt/${host_tag}"
    break
  fi
done
if [[ -z "${TOOLCHAIN}" ]]; then
  echo "missing LLVM prebuilt toolchain under ${NDK}/toolchains/llvm/prebuilt" >&2
  exit 1
fi

CLANG="${TOOLCHAIN}/bin/aarch64-linux-android29-clang"
CLANGXX="${TOOLCHAIN}/bin/aarch64-linux-android29-clang++"
ANDROID_PLATFORM="android-29"
if [[ ! -x "${CLANG}" ]]; then
  CLANG="${TOOLCHAIN}/bin/aarch64-linux-android24-clang"
  CLANGXX="${TOOLCHAIN}/bin/aarch64-linux-android24-clang++"
  ANDROID_PLATFORM="android-24"
fi
LLVM_AR="${TOOLCHAIN}/bin/llvm-ar"
LLVM_RANLIB="${TOOLCHAIN}/bin/llvm-ranlib"

if [[ ! -x "${CLANG}" ]]; then
  echo "missing Android NDK clang: ${CLANG}" >&2
  exit 1
fi
if [[ ! -x "${LLVM_AR}" ]]; then
  echo "missing Android NDK llvm-ar: ${LLVM_AR}" >&2
  exit 1
fi

cd "${DAEMON_DIR}"
ANDROID_NDK_HOME="${NDK}" \
CMAKE_TOOLCHAIN_FILE="${NDK}/build/cmake/android.toolchain.cmake" \
ANDROID_ABI="arm64-v8a" \
ANDROID_PLATFORM="${ANDROID_PLATFORM}" \
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="${CLANG}" \
CC_aarch64_linux_android="${CLANG}" \
CXX_aarch64_linux_android="${CLANGXX}" \
AR_aarch64_linux_android="${LLVM_AR}" \
RANLIB_aarch64_linux_android="${LLVM_RANLIB}" \
cargo build --offline --target aarch64-linux-android "${CARGO_PROFILE_ARGS[@]}"

TARGET_DIR="${CARGO_TARGET_DIR:-target}"
BUILT_BIN="${TARGET_DIR}/aarch64-linux-android/${TARGET_SUBDIR}/zterm-daemon-lite"
if [[ ! -f "${BUILT_BIN}" ]]; then
  echo "expected daemon-lite binary missing: ${BUILT_BIN}" >&2
  exit 1
fi

mkdir -p "${JNI_LIBS}"
cp "${BUILT_BIN}" "${OUTPUT_SO}"
chmod 755 "${OUTPUT_SO}"

FILE_INFO="$(file "${OUTPUT_SO}")"
echo "file: ${FILE_INFO}"
if [[ "${FILE_INFO}" != *"ELF 64-bit LSB"* || "${FILE_INFO}" != *"ARM aarch64"* ]]; then
  echo "invalid android binary architecture: ${FILE_INFO}" >&2
  exit 1
fi
echo "zterm-daemon-lite android built: ${OUTPUT_SO}"
