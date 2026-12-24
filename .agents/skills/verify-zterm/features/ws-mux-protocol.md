# WebSocket mux protocol

WebSocket mux protocol lets clients upgrade `/ws` with bearer/query token auth, negotiate `mux-hello -> mux-ready`, query target control facts via `mux-target-message`, and open a logical channel via `mux-channel-open` without leaking raw legacy frames.

## Sub-features

- `mux-auth-fail-closed` rejects unauthenticated `/ws` upgrades.
- `mux-handshake` negotiates `mux-hello` and receives `mux-ready`.
- `mux-target-control` sends `mux-target-message(list-sessions)` and matches `requestId`.
- `mux-channel-open` opens `ch-mux-1` for an existing session and cleans up on exit.

## How to get to it (user POV)

- Clients (`android/`, `mac/`, `win/`, `zterm` CLI) connect to `ws://<host>:<port>/ws?token=<authToken>`, send `mux-hello`, then exchange `mux-target-message` and `mux-channel-open` frames.

## Driving it with verify-zterm.sh

Preconditions:

- An isolated daemon is running (`launch --run-id <id>`) and healthy (`doctor --run-id <id>`).
- Node.js 22+ (built-in `WebSocket`) is available on `PATH`.
- `--evidence-dir` resolves outside `/tmp/zterm-verify-<id>`.

- **Drive feature.** Run `.agents/skills/verify-zterm/scripts/verify-zterm.sh drive ws-mux-protocol --run-id <id> --evidence-dir <evidence-dir>`.
- **Confirm fail-closed auth and handshake.** Inspect `ws-mux-protocol.json`: `unauthRejected` is `true`, `muxReadyType` is `mux-ready`, and `targetRequestIdMatched` is `true`.
- **Confirm channel open and cleanup.** Inspect `ws-mux-protocol.json`: `channelOpenedId` is `ch-mux-1` and `cleanedReadbackAbsent` is `true`.

## Gotchas

- `verify-mux-sess` is created explicitly via `/v1/terminal/sessions` before `mux-channel-open` so this check never relies on implicit `new-session`.
- Node exits cleanly after closing the WebSocket; keep the explicit close listener timeout in `verify-zterm.sh` so hung close frames never stall CI.
