# M3 runtime and zterm-bin

M3 runtime and `zterm-bin` let users and CI verify the unified Rust binary (`zterm` CLI, `zterm daemon`, `zterm relay`), pure OS executors, shared TS runtime dumb PEP, read-only legacy config importer, and fail-closed v3 handshake inside an isolated sandbox with deterministic zero-residual cleanup.

## Sub-features

- `m3-bin-handshake` confirms `zterm daemon` and `zterm relay` accept exact v3 / Rex 24 handshakes and fail closed on version mismatch or unknown legacy fields.
- `m3-daemon-tmux` confirms `zterm daemon` connects to an isolated tmux socket (never production sockets) and preserves mirror purity with zero client state.
- `m3-delivery-outbox` confirms `/app` and `/api/v1/deliveries` persist before dispatch, deduplicate idempotent keys, and isolate poison messages in DLQ.
- `m3-file-window` confirms 16 KiB wire chunk / 8-chunk cumulative-ACK sliding window behavior without advancing past gaps.
- `m3-legacy-import` confirms the TS runtime read-only importer migrates host/relay/tmux socket settings into a fresh v3 config directory without mutating legacy sources and fails closed on corrupt fields.

## How to get to it (user POV)

- Run `zterm` CLI, `zterm daemon`, and `zterm relay` subcommands built from `v3/apps/zterm-bin`.
- Run `node --test v3/packages/runtime/src/*.test.mjs v3/packages/cli-npm/src/*.test.mjs`.
- Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh drive m3-runtime-bin --evidence <dir>`.

## Driving it with verify-zterm-v3

Preconditions:

- `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor` exits `0` with `doctor=ok`.
- `zterm-bin` binary is compiled from `v3/apps/zterm-bin` and all Wave 3 executor/package tests pass.
- An isolated scratch directory, free loopback ports, and a dedicated tmux socket (`mktemp -u`) are allocated before launch.

- **Launch isolated services.** Start `zterm daemon` and `zterm relay` bound to loopback ephemeral ports and the scratch data dir, recording exact PIDs (never reusing production daemons or sockets).
- **Doctor check.** Run read-only `doctor` verifying binary identity, port ownership, and clean scratch config directory before driving any journey.
- **Drive end-to-end journeys.** Exercise `zterm` CLI handshake (valid v3 + fail-closed mismatch), isolated tmux session capture, delivery outbox/DLQ persistence, file transfer sliding-window checks, and read-only legacy config import via `packages/runtime`.
- **Evidence capture.** Persist exact commands, exit codes, stdout/stderr, readback JSON, and process/port cleanup checks inside `"$ZTERM_V3_EVIDENCE"` (outside `"$ZTERM_V3_SCRATCH"`).
- **Cleanup.** Stop only recorded PIDs and kill only the isolated named tmux socket (never `pkill`, `killall`, or `tmux kill-server`), delete `"$ZTERM_V3_SCRATCH"`, verify zero `ppid=1` orphan processes or open scratch ports, and confirm `"$ZTERM_V3_EVIDENCE"` files still exist.

## Gotchas

- Never connect to Mac Studio's production daemon or default tmux sockets during verification.
- Exact `zterm-bin` subcommand flags will be linked into `scripts/verify-zterm-v3.sh` after `@zterm-bin` posts its finalized CLI surface.
- `appsdk verify v3` requires all `features/*.md` files to stay indexed in `features/README.md` with the exact four H2 headings in order.
