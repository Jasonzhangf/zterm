# Chips 8 — legacy cleanup and remaining local FSM/table migration

## Scope

- Removed the unused shared `operators/l0-primitives.ts` helper layer, its test, and the old `config/chip-registry.ts` registry; recovery-gate types are now declared at the owning `operators/recovery-gate-chips.ts` boundary.
- Migrated every remaining production TS call to local `evaluateFsmTable` / `evaluateEnabledOpsTable` / `lookupRow` policy tables onto `zterm-network` WASM chips. The generic function-dispatch helper `fsm/rpc-transaction-table.ts` remains as infrastructure (it dispatches callbacks, not policy rows).

## Rust chips added

| Chip id | Owner | Consumer |
| --- | --- | --- |
| `android_connection_service.transition` | `android_workspace_chips.rs` | `android/src/lib/android-connection-service-chips.ts` |
| `android_remote_window.dual_stream_transition` | `android_workspace_chips.rs` | `android/src/lib/remote-window-dual-stream-chips.ts` |
| `android_remote_window.receiver_plan_reconcile` | `android_workspace_chips.rs` | `android/src/lib/remote-window-receiver-plan-chips.ts` |
| `android_remote_window.screenshot_preview_transition` | `android_workspace_chips.rs` | `android/src/lib/remote-screenshot-preview-chips.ts` |
| `mac_app_stream_mode.enabled_ops` | `mac_chips.rs` | `mac/src/operators/mac-app-stream-mode-chips.ts` |
| `mac_app_stream_mode.transition` | `mac_chips.rs` | `mac/src/operators/mac-app-stream-mode-chips.ts` |
| `mac_panel_screenshot.transition` | `mac_chips.rs` | `mac/src/operators/mac-panel-screenshot-chips.ts` |
| `shared_remote_window.atlas_view_switch` | `shared_remote_window_chips.rs` | `packages/shared/src/remote-window/atlas-view-switch-fsm.ts` |

- Connection-service boundary serializes `retiredGenerations` as `string[]` and samples `ctx.now()` before entering the pure chip; the chip returns a new memory object and the TS shell restores the `Set`.
- Atlas view switch now returns a fresh layout/memory object through JSON serialization; identity assertions were updated to structural equality.
- All new circuits are registered in `rust/bins/zterm-media-rs/src/ontology.rs` `@table:chips`; zero-branch and reuse gates pass.
