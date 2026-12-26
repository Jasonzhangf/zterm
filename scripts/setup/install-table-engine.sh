#!/usr/bin/env bash
set -euo pipefail
read -r repo rev < <(python3 - <<'PY'
import tomllib
with open("rust/crates/zterm-core/Cargo.toml", "rb") as manifest:
    engine = tomllib.load(manifest)["dependencies"]["appsdk-table-engine"]
print(engine["git"], engine["rev"])
PY
)
BIN_DIR="$HOME/.cargo/bin"
BIN_PATH="$BIN_DIR/appsdk-table-engine"
REV_STAMP="$BIN_DIR/.appsdk-table-engine.rev"
if [[ -x "$BIN_PATH" && -f "$REV_STAMP" && "$(cat "$REV_STAMP")" == "$rev" ]]; then
  echo "appsdk-table-engine $rev already installed at $BIN_PATH"
  exit 0
fi
cargo install --root "$HOME/.cargo" --git "$repo" --rev "$rev" appsdk-table-engine --locked
mkdir -p "$BIN_DIR"
printf '%s\n' "$rev" > "$REV_STAMP"
