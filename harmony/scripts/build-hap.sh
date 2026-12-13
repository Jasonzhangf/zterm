#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HARMONY_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$HARMONY_ROOT/.." && pwd)"
BUILD_MODE="${1:-debug}"

if [[ "$BUILD_MODE" != "debug" && "$BUILD_MODE" != "release" ]]; then
  echo "usage: build-hap.sh [debug|release]" >&2
  exit 2
fi

node "$HARMONY_ROOT/scripts/sync-version.mjs"
pnpm --dir "$REPO_ROOT/android" exec vite build --config ../harmony/scripts/vite.config.ts

cd "$HARMONY_ROOT"
if [[ -n "${DEVECO_STUDIO_HOME:-}" ]]; then
  export JAVA_HOME="${JAVA_HOME:-$DEVECO_STUDIO_HOME/jbr/Contents/Home}"
  export DEVECO_NODE_HOME="${DEVECO_NODE_HOME:-$DEVECO_STUDIO_HOME/tools/node}"
  export DEVECO_SDK_HOME="${DEVECO_SDK_HOME:-$DEVECO_STUDIO_HOME/sdk}"
  export PATH="$JAVA_HOME/bin:$DEVECO_NODE_HOME/bin:$DEVECO_STUDIO_HOME/tools/hvigor/bin:$DEVECO_SDK_HOME/default/openharmony/toolchains:$PATH"
fi

hvigorw assembleHap --mode module -p module=entry@default -p product=default -p "buildMode=$BUILD_MODE" --no-daemon
