---
name: terminal-buffer-truth
description: "Single-Writer Authority, CQRS Projection, Level-Based Reconciliation, Stream Multiplexing, and Lease & Fencing Token gates for zterm terminal buffer, renderer, and daemon mirror pipelines."
---

# terminal-buffer-truth

Governs the terminal data plane and control plane across `tmux` / `Herdr` / `WezTerm` / `Rex` adapters, `daemon.mirror_writer`, `daemon.mirror_store`, `daemon.buffer_publisher`, `client_buffer_frame_assembly`, `client_sparse_buffer`, `renderer_window`, `DOM renderer`, and `UI shell`.

## 1. Architecture-First Gate (Before Reading or Editing Code)

Always follow this order for any terminal, session, daemon, buffer, or renderer change:

1. Read `android/docs/architecture.md`.
2. Read `android/docs/audits/2026-07-02-architecture-boundary-remediation.md` and `android/docs/decisions/2026-09-05-runtime-memory-truth.md` (separate implemented facts from target state).
3. Read `android/docs/resource-registry.json` and `android/docs/resource-map.md` (verify `via_resources` and forbidden direct edges).
4. Read this `SKILL.md` plus the relevant `references/` file, decision, feature registry, function map, and mainline call map.
5. Record DAGPipe graph, resource IDs, unique owner, handling class (`补链 / 修图 / 物理移除 / 显式兼容保留`), allowed/forbidden paths, and positive/negative gates before editing.
6. Development order: docs / `AGENTS.md` / skill -> failing regression tests -> implementation -> real loopback (`pnpm run verify:empirical`, wrapping `.agents/skills/verify-zterm/scripts/verify-zterm.sh smoke`).

Hard bans: no grep-and-patch, no undeclared resource shortcuts, no compensating for an owner bug in a non-owner layer, no fallback/catch-and-succeed masking missing truth, and no second state machine in UI, App, or daemon.

## 2. Single-Writer Authority & CQRS Projection (Frozen Pipeline)

```text
tmux / Herdr / WezTerm / Rex (TerminalSourceAdapter)
  -> daemon.mirror_writer -> daemon.mirror_store (canonical absolute-row truth)
  -> daemon.buffer_publisher (per-subscriber pending-latest & backpressure)
  -> client_buffer_frame_assembly (atomic multi-chunk staging)
  -> client_sparse_buffer (absolute-row rolling window + gap repair)
  -> renderer_window (follow / reading / renderBottomIndex / visible range)
  -> DOM renderer (TerminalView / VisibleRow / mirror-fixed crop & pan)
  -> terminal shell -> UI shell
```

- Strict read/write decoupling: read requests (`buffer-head-request`, `buffer-sync-request`) read current mirror truth only and never trigger capture, canonical rebuild, or planner logic.
- `buffer-head` and cursor metadata update metadata/planner inputs only; **only `buffer-sync apply` triggers body repaint**.
- Daemon zero-client-state: daemon owns physical transport, mirror truth, and backend truth only — never `logical client session`, `clientSessionId` ownership, `readyTransportId`, `active tab`, `foreground/background`, `viewport`, `width mode`, or `pane`.
- Narrow exceptions: `Herdr` adapter merges `pane read --source recent` history with live visible rows inside the adapter; `terminal-snapshot-request` performs one detached read-only capture without mutating live mirror or taking leases.
- `Single PDP / PEP Separation`（策略决策点与策略执行点分离）: `terminal-follow-scroll-fsm.ts` and `reliable-input-queue-chips.ts` are WASM thin shells over `rust/crates/zterm-network/src/terminal_follow_scroll.rs` and `rust/crates/zterm-terminal/src/reliable_input.rs`; never restore JS transition branches.

## 3. Control Plane / Data Plane, Multiplexing & Lease Rules

- `Stream Multiplexing & HoL-Blocking Isolation`（流多路复用与队头阻塞隔离）: post-`mux-hello`, send ONLY `TerminalMuxServerFrame` / `TerminalMuxClientFrame` (`mux-target-message` for target control, `mux-channel-message` / `mux-channel-binary` for session data; never raw `BridgeServerMessage` or `as unknown as`).
- Atomic mux channel open: if publishing target control facts fails, delete registry entry, close subscriber, emit `mux-channel-closed` error, and stop attach.
- Typed errors: propagate `TRANSPORT_CLOSED` (whole-transport shutdown) distinct from `TERMINAL_CHANNEL_CLOSED` (peer channel close) once per subscriber.
- `Protocol Schema Evolution & Capability Negotiation`（异构版本共存与能力协商）: `Rex` adapter selects binary via `terminal-backend-selection.ts::resolveRexExecutable` and enforces public API revision 24 at `whoami`; input wire stays string-only unless `connected.capabilities.reliableInput.version=1` is negotiated.
- `Lease & Fencing Token`（租约与栅栏令牌）: `adaptive-phone` width control belongs solely to daemon's adaptive width lease owner (narrowest active cols; final release restores baseline before unconditional `set-window-option -u window-size`). `mirror-fixed` never registers a lease or resizes tmux.
- `Level-Based Reconciliation`（电平触发调谐）: never clear local buffer on `local window invalid`, `anchor mismatch`, or `head mismatch`. Multi-chunk `buffer-sync` (`frameChunkCount > 1`) is atomic inside mandatory `resource.client_buffer_frame_assembly`.
- `Zero-Copy Wire Ingress`: keep compact wire lines (`{i,t,w,s}`) compact through socket normalization and `client_buffer_frame_assembly`; expand to `TerminalCell[]` exactly once inside `client_sparse_buffer` apply (`normalizeWireLines`). Metadata checks (`isAuthoritativeFullTailPayload`, sparse-window checks) may read line indexes only, never expand cells. Daemon fanout (`build_updates_for_session`) serializes snapshot line JSON once per revision and reuses it across all body-subscribed channels.

## 4. Verification Ladder (L0–L5)

| Level | Command / Artifact | Proves | Does Not Prove |
| --- | --- | --- | --- |
| L0 static/arch | `pnpm --dir android run test:feature-registry -- --reporter dot`, `tsc --noEmit` | types, maps, owner/edge gates | live daemon, tmux, UI |
| L1 unit/red | targeted owner tests (positive + negative) | state machine, timeout, cleanup invariants | real cross-layer transport |
| L2 daemon loopback | `pnpm run verify:empirical` (isolated port + isolated `TMUX_TMPDIR`) | real daemon-lite + isolated tmux + schema-validated proof JSON | client app connectivity |
| L3 client transport | `pnpm --dir mac test -- --reporter dot`, session identity blackbox | handshake, head/body/input, stale drop | packaged app, real WebView/IME |
| L4 UI/shell | component/page tests (IME, drawer, pane, viewport) | shell behavior under simulated events | real device/Electron window |
| L5 real app/device | Android APK + online ADB/emulator; Mac packaged `.app` | real user path, visual, process/exit state | uncovered platforms/routes |

Report only the level actually verified; never claim higher layers passed from lower-layer results.

## 5. On-Demand Reference Routing

| Need | Read |
| --- | --- |
| Daemon mirror writer/store/publisher, source adapters (tmux/Herdr/Rex/WezTerm), `adaptive-phone` Lease, sparse buffer, `client_buffer_frame_assembly`, `restore-sync` vs `explicit-resume`, visible repair ledger, daemon input queue | [references/daemon-and-buffer-invariants.md](references/daemon-and-buffer-invariants.md) |
| Renderer follow/reading/glyph/width rules, UI shell & `JunctionPreviewLatticeV1` preview truth, performance repair boundary, anti-patterns, field diagnosis playbook, Android copy-mode/Mac launch/shrink lessons | [references/renderer-ui-and-gates.md](references/renderer-ui-and-gates.md) |
