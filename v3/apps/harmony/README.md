# zterm v3 HarmonyOS Host Shell (Phase 2 Contract Skeleton)

Status: Phase 2 skeleton only. No speculative runtime or business logic lives here.

## Boundary
- Thin ArkTS host shell delegating all policy, protocol, and state decisions to `zterm-v3-abi-ffi` (`v3/chips/abi-ffi/src/lib.rs`) over N-API / C-ABI.
- C-ABI contract snapshot: [`src/ffi-contract.json`](./src/ffi-contract.json).
- Zero cross-app imports (`android`, `mac`, `win`, `ios` are forbidden).
- Future Phase 2 work: bind ArkTS native module to the `zterm_v3_ffi_*` entrypoints, map HarmonyOS window/keyboard/lifecycle events to typed intents, and complete real-device acceptance before shipping.
