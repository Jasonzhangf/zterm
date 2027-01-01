# zterm v3 iOS Host Shell (Phase 2 Contract Skeleton)

Status: Phase 2 skeleton only. No speculative runtime or business logic lives here.

## Boundary
- Thin Capacitor host shell delegating all policy, protocol, and state decisions to `zterm-v3-abi-ffi` (`v3/chips/abi-ffi/src/lib.rs`).
- C-ABI contract snapshot: [`src/ffi-contract.json`](./src/ffi-contract.json).
- Zero cross-app imports (`android`, `mac`, `win`, `harmony` are forbidden).
- Future Phase 2 work: bind Swift/Obj-C Capacitor plugin to the `zterm_v3_ffi_*` entrypoints, map iOS safe-area/IME/lifecycle events to typed intents, and complete real-device acceptance before shipping.
