#!/usr/bin/env bash
set -euo pipefail
read -r repo rev < <(python3 - <<'PY'
import tomllib
with open("rust/crates/zterm-core/Cargo.toml", "rb") as manifest:
    engine = tomllib.load(manifest)["dependencies"]["appsdk-table-engine"]
print(engine["git"], engine["rev"])
PY
)
cargo install --root "$HOME/.cargo" --git "$repo" --rev "$rev" appsdk-table-engine --locked
