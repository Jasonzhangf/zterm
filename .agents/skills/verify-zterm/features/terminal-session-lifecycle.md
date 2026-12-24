# Terminal session lifecycle

Terminal session lifecycle lets users and agents create an isolated remote terminal session, list active sessions, execute a command with exit-code parity, and delete the session cleanly.

## Sub-features

- `session-create` creates a named session with bounded TTL on the isolated backend.
- `session-list` returns the newly created session in the live catalog.
- `session-exec` executes a marker command and returns stdout with exit code `0`.
- `session-delete` removes the session and confirms absence on second `GET` readback.

## How to get to it (user POV)

- Call local daemon endpoints `POST /v1/terminal/sessions`, `GET /v1/terminal/sessions`, `POST /v1/terminal/exec`, and `DELETE /v1/terminal/sessions/:name` with `localToken`.

## Driving it with verify-zterm.sh

Preconditions:

- An isolated daemon is running with isolated `TMUX_TMPDIR` (`launch --run-id <id>`) and healthy (`doctor --run-id <id>`).
- `--evidence-dir` resolves outside `/tmp/zterm-verify-<id>`.

- **Drive feature.** Run `.agents/skills/verify-zterm/scripts/verify-zterm.sh drive terminal-session-lifecycle --run-id <id> --evidence-dir <evidence-dir>`.
- **Confirm create and exec.** Inspect `terminal-session-lifecycle.json`: `create.status` is `200`, `verify-sess-01` appears in `listAfterCreate`, and `exec` reports `exitCode: 0` with `markerFound: true`.
- **Confirm delete readback.** Inspect `terminal-session-lifecycle.json`: `delete.status` is `200` and `verify-sess-01` is absent from `listAfterDelete`.

## Gotchas

- Always run against the isolated `TMUX_TMPDIR` created by `launch`; never touch the host's default tmux server.
- Cleanup removes isolated sessions via exact `-S <socket> kill-session -t <name>` — never `tmux kill-server` or `kill-session -a`.
