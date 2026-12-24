---
name: verify-zterm
description: "Empirical verification skill for zterm (zterm-daemon-lite HTTP /v1/*, /api/v1/deliveries, WebSocket mux, and isolated tmux): Launch -> Doctor -> Drive -> Evidence -> Cleanup."
---

# Verify zterm

Root empirical verification harness for `zterm-daemon-lite` (loopback HTTP control/data APIs, `Virtual Actor` app leases, WebSocket `Stream Multiplexing`, isolated tmux sessions, and `Transactional Outbox` deliveries). Multi-unit Monorepo owner: pure policy/library crates run minimal real consumer tests; Android/Mac/Windows GUI surfaces use `zterm-mobile-dev`, `zterm-mac-dev`, and `zterm-windows-dev`.

## Launch

Start an isolated `zterm-daemon-lite` instance (reuses `packages/daemon-lite/target/release/zterm-daemon-lite` or builds it if missing). Isolated git worktrees (`test -f .git`) MUST pass `--checkout` or an explicit `--run-id <id>`:

```bash
.agents/skills/verify-zterm/scripts/verify-zterm.sh launch --run-id demo01
.agents/skills/verify-zterm/scripts/verify-zterm.sh launch --checkout   # inside a git worktree
```

Launch allocates a free loopback port, creates `/tmp/zterm-verify-<run-id>/{home,zterm-home,tmux-tmp}`, writes `resources.json` BEFORE spawning, records `PID`/`PORT`/`TMUX_TMPDIR` in `state.env`, and runs a `Liveness-Checked Wait` (15s deadline, checking `kill -0 "$PID"` each tick) until `/v1/health` returns HTTP 200 and `daemon-runtime.json` exists.

## Doctor

Run read-only health verification before the first drive, on every fresh session, and after any failed drive:

```bash
.agents/skills/verify-zterm/scripts/verify-zterm.sh doctor --run-id demo01
```

Checks recorded `PID` alive, `resources.json` present, `ZTERM_HOME` writable, `GET /v1/health` HTTP 200, and `GET /v1/capabilities` HTTP 200 with `localToken` from `daemon-runtime.json`.

## Drive

Mapped features follow the grouped sweep order in [features/README.md](features/README.md) (each `drive` runs `doctor` first):

```bash
.agents/skills/verify-zterm/scripts/verify-zterm.sh drive daemon-app-lease --run-id demo01 --evidence-dir <outside-run-dir>
.agents/skills/verify-zterm/scripts/verify-zterm.sh drive terminal-session-lifecycle --run-id demo01 --evidence-dir <outside-run-dir>
.agents/skills/verify-zterm/scripts/verify-zterm.sh drive delivery-outbox --run-id demo01 --evidence-dir <outside-run-dir>
.agents/skills/verify-zterm/scripts/verify-zterm.sh drive ws-mux-protocol --run-id demo01 --evidence-dir <outside-run-dir>
.agents/skills/verify-zterm/scripts/verify-zterm.sh drive multi-surface-journeys --run-id demo01 --evidence-dir <outside-run-dir>
.agents/skills/verify-zterm/scripts/verify-zterm.sh smoke --evidence-dir <outside-run-dir>
```

`smoke` executes `launch -> doctor -> drive all -> cleanup` under an `EXIT trap`.

## Evidence

- `--evidence-dir` MUST resolve outside `/tmp/zterm-verify-<run-id>` (script fails closed otherwise).
- Outputs 5 JSON proof files covering action, response, and second-view readback/persistence: `daemon-app-lease.json`, `terminal-session-lifecycle.json`, `delivery-outbox.json`, `ws-mux-protocol.json`, `multi-surface-journeys.json`.
- Every proof carries `schemaVersion: 1`, matching `feature`, `ok: true`, and `evidenceKinds: ["action", "response", "readback"]`; `cleanup --evidence-dir` validates proof schema, and `smoke` requires all five feature proofs.
- Report unreachable paths as `verified-unreachable`; never substitute headless daemon smoke for Android L5, Mac `.app`, or Windows `.exe` GUI checks.

## Cleanup

Runs full three-step reconciliation: collects descendants by `ps`, closes isolated tmux sessions via exact `-S <socket> kill-session -t`, stops recorded `PID` and descendants, removes `$RUN_DIR`, asserts zero `ppid=1` orphans referencing `$RUN_DIR`, asserts `$PORT` is released, and verifies proof files survived:

```bash
.agents/skills/verify-zterm/scripts/verify-zterm.sh cleanup --run-id demo01 --evidence-dir <outside-run-dir>
```

Never call `pkill`, `killall`, `tmux kill-server`, or `tmux kill-session -a`. Cleanup must NEVER delete `--evidence-dir`.

## Empirical Gate And CI

- `pnpm run test:empirical-verification` checks tracked harness/files, required `Launch -> Doctor -> Drive -> Evidence -> Cleanup` markers, proof schema markers, banned cleanup commands, raw sleep >120s, package/AppSDK/CI wiring, and policy tokens; its protocol test mutates fixtures to prove mutation sensitivity.
- `pnpm run verify:empirical` runs `verify-zterm.sh smoke --checkout` locally.
- `.github/workflows/ci.yml` job `empirical-verification` runs the static gate plus real isolated daemon/tmux smoke on every PR and uploads the proof artifacts.

## Helpers

- [scripts/verify-zterm.sh](scripts/verify-zterm.sh) (`chmod 0755`):
  - `launch [--run-id <id> | --checkout]`
  - `doctor [--run-id <id> | --checkout]`
  - `drive <daemon-app-lease|terminal-session-lifecycle|delivery-outbox|ws-mux-protocol|multi-surface-journeys|all> [--run-id <id> | --checkout] [--evidence-dir <dir>]`
  - `cleanup [--run-id <id> | --checkout] [--evidence-dir <dir>]`
  - `smoke [--run-id <id> | --checkout] [--evidence-dir <dir>]`
