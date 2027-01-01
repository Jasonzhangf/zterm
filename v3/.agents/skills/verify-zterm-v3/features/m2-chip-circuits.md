# M2 chip circuits and ABI

M2 chip circuits and ABI let engineers verify that all 6 L1 domain crates and L2 scene circuits reuse the 12 generic L0 chips with fan-in `>= 2`, pass zero-branch and zero-duplicate gates, and expose zero-import `abi-wasm` plus `abi-ffi` C-ABI stubs.

## Sub-features

- `m2-l0-fanin` confirms all 12 registered L0 chips have fan-in `>= 2` under `chip-netlist --enforce-reuse`.
- `m2-l1-l2-purity` confirms all L1/L2 chip files carry `// @chip:circuit-pure`, zero handwritten branches, and compile-time `<= 128B` port locks.
- `m2-abi-wasm` confirms the aggregated `abi-wasm` crate builds a zero-import `.wasm` artifact and passes linear-memory hot-path tests without JSON roundtrips.
- `m2-abi-ffi` confirms Phase 2 C-ABI stubs compile and expose versioned entrypoints.

## How to get to it (user POV)

- Run `V3_ENFORCE_REUSE=1 bash v3/scripts/verify-v3-gates.sh` from the repository root.
- Run `bash v3/scripts/verify-v3-gates.sh --enforce-reuse` from the repository root.
- Run `cargo test --manifest-path v3/Cargo.toml --workspace --lib --tests` from the repository root.

## Driving it with verify-zterm-v3

Preconditions:

- `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor` exits `0` with `doctor=ok`.
- All Wave 2 crates (`chips/l1-*`, `chips/l2-circuits`, `chips/abi-wasm`, `chips/abi-ffi`) are present in `v3/Cargo.toml`.

- **Run doctor.** Check workspace and tool readiness. Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor`. Exit code `0` and stdout include `doctor=ok`.
- **Run full gates with reuse enforcement.** Execute all five gates including `--enforce-reuse`. Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh drive gate-baseline --enforce-reuse --evidence "$ZTERM_V3_EVIDENCE"`. Exit code `0`, `reuse_errors=0`, `l0_reuse_fanin` entries are all `>= 2`, and `"$ZTERM_V3_EVIDENCE/gate-baseline.log"` is written.
- **Verify zero-import WASM.** Check `abi-wasm` target build and import section when `wasm32-unknown-unknown` target is available. Exit code `0` and zero external imports are emitted.

## Gotchas

- `appsdk verify v3` rejects parent-directory (`..`) segments in `verification_skill` and requires every feature file in `features/` to be indexed in `features/README.md`.
- Do not add external Cargo dependencies beyond cached workspace crates while operating under the host `--locked --offline` Cargo shim.
- `--enforce-reuse` is enabled by default (`V3_ENFORCE_REUSE=1`) in `v3/scripts/verify-v3-gates.sh` now that Wave 2 L2 wiring achieves `reuse_errors=0` and all 12 L0 chips have fan-in `>= 2`.
