# Multi-surface journeys

Multi-surface journeys verify concurrent dual-session isolation across one physical WebSocket mux transport and disclose which GUI surfaces must still be verified via their platform-specific skills.

## Sub-features

- `dual-session-mux-isolation` opens `ch-a` (`verify-iso-a`) and `ch-b` (`verify-iso-b`) over ONE physical WebSocket mux transport and confirms deleting `verify-iso-a` leaves `verify-iso-b` intact.
- `gui-surface-boundaries` explicitly records that Android L5, Mac packaged `.app`, and Windows packaged `.exe` surfaces are verified through `zterm-mobile-dev`, `zterm-mac-dev`, and `zterm-windows-dev` (never faked by headless daemon smoke).

## How to get to it (user POV)

- Open multiple tabs/sessions sharing a single daemon connection on Android, Mac, Windows, or CLI, then close one session while keeping the sibling session alive.

## Driving it with verify-zterm.sh

Preconditions:

- An isolated daemon is running (`launch --run-id <id>`) and healthy (`doctor --run-id <id>`).
- Node.js 22+ is available on `PATH`.
- `--evidence-dir` resolves outside `/tmp/zterm-verify-<id>`.

- **Drive feature.** Run `.agents/skills/verify-zterm/scripts/verify-zterm.sh drive multi-surface-journeys --run-id <id> --evidence-dir <evidence-dir>`.
- **Confirm multiplexing isolation.** Inspect `multi-surface-journeys.json`: `singlePhysicalTransport` is `true`, `channelsOpened` is `["ch-a", "ch-b"]`, `sessionBSurvivedDeleteA` is `true`, and `execMarkerOk` is `true`.
- **Confirm cleanup.** Inspect `multi-surface-journeys.json`: `cleanedReadbackAbsent` is `true`.

## Gotchas

- Headless daemon smoke proves control/data-plane transport isolation only; it does NOT substitute for Android L5 emulator/real-device proof, Mac packaged CDP smoke, Windows packaged source-to-DOM proof, or native OS drag-and-drop checks (those remain governed by their platform skills).
