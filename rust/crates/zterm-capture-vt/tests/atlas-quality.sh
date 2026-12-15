#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -f "$tmp/main.swift" "$tmp/atlas" "$tmp/wake.o"; rmdir "$tmp"' EXIT
cat native/capture_vt.swift tests/atlas-quality.swift > "$tmp/main.swift"
clang -I native -x c -c -o "$tmp/wake.o" - <<'STUB'
#include "wake_policy.h"
enum ZtermWakeAction zterm_capture_wake_plan(bool a, bool b, bool c, bool d, bool e, bool f, uint32_t g) {
    __builtin_trap();
}
STUB
swiftc -import-objc-header native/wake_policy.h "$tmp/main.swift" "$tmp/wake.o" -o "$tmp/atlas"
"$tmp/atlas"
