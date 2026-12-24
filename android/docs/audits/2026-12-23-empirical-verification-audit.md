# Empirical Verification And Test Process Audit (2026-12-23)

Scope: repository verification loop, test execution, evidence schema, negative-path protocol tests, CI gates, and static policy gates, audited against the empirical rules in `AGENTS.md`.

## Audit Criteria

- Verification loop is `Launch -> Doctor -> Drive -> Evidence -> Cleanup`, with isolated `zterm-daemon-lite` and tmux resources.
- Evidence is structured (`schemaVersion`, `feature`, `ok`, `evidenceKinds`, action/response/readback) and written outside the scratch run directory.
- Waits use explicit anchors/fencing tokens with producer liveness; no raw sleeps >120s and no banned cleanup commands.
- Tests and gates are mutation-sensitive and refactoring-resilient, with positive and negative behavior.
- CI actually executes the empirical smoke and the full product test suites it claims to own.
- Resource cleanup proves zero `ppid=1` orphans, released ports, no residual sockets, removed scratch dirs, and surviving proof.

## Gaps Found And Remediated

| Gap | Risk | Fix |
| --- | --- | --- |
| `verify-zterm` harness existed only as untracked local files; AppSDK blackbox commands did not reference it | Verification could not be reproduced from a clean checkout | Moved `.agents/skills/verify-zterm/**` into the repository, wired AppSDK `blackbox_test_command` in `.appsdk/project.json` and `packages/daemon-lite/.appsdk/project.json`, and added the smoke entry |
| Proof JSON was validated only by counting files | Empty or malformed proof could pass as evidence | Added schema validation (`schemaVersion: 1`, `feature`, `ok: true`, `evidenceKinds: [action, response, readback]`) in all feature drivers, `cleanup --evidence-dir`, and `smoke` |
| `doctor` did not reconcile `resources.json` against `state.env` | Stale or mismatched scratch state could be driven as live | Added Python reconciliation of `runId`, `pid`, `port`, `ztermHome`, and `tmuxTmpDir` |
| `cleanup` did not check residual tmux sockets | Leaked sockets could survive cleanup undetected | Added explicit tmux socket count assertion while keeping orphan/port/run-dir/proof assertions |
| `smoke` failure path did not re-run read-only `doctor` | Failure diagnosis could lose state after cleanup | Added `smoke_trap` that runs `doctor` before cleanup on non-zero exit |
| No negative-path protocol tests for the harness | Regression in CLI validation could go unnoticed | Added `scripts/verify-zterm-harness.test.mjs` covering invalid run-id, unknown flags, evidence inside scratch, missing state, and proof schema positive/negative cases |
| No static empirical gate or mutation-sensitivity proof | Empirical rules could silently drift | Added `scripts/check-empirical-verification.mjs` and its mutation test checking tracked harness, phase markers, proof schema, banned cleanup commands, long raw sleeps, package scripts, AppSDK blackbox, and CI smoke wiring |
| Two Mac mock scripts kept tmux panes alive with `sleep 3600` | Violated the long-sleep ban and made cleanup harder | Replaced with `exec tail -f /dev/null` (`mac/scripts/alpha-p0-packaged-smoke.mjs`, `mac/scripts/terminal-buffer-blackbox-gate.mjs`) |
| CI never ran the empirical smoke | Verification evidence was local-only | Added `.github/workflows/ci.yml` job `empirical-verification` running the static gate and isolated daemon/tmux smoke, uploading proof artifacts, and included the job in `ci-gate` |
| CI Mac job ran only one split test file while the real suite had 82 files / 484 tests | A full-suite regression stayed hidden; full suite was red (483/484) | Expanded the Mac CI step to `pnpm --dir mac exec vitest run --reporter dot`; fixed the stale fixture and pending-focus stop handling so the suite is 484/484 |
| `stopStream` left pending focus RPC state alive | A late `remote-window-stream-switched` receipt could mutate state after stop | `stopStream` now clears `pendingFocusId` and rejects pending focus RPCs |

## Pending-Focus And Fixture Detail

`mac/src/app/remote-window/MacRemoteWindowClient.test.ts` used atlas slots without geometry (`nw/nh`), so `isAtlasSlotQuarterScaled` classified every target as instant uniform switch and bypassed the focus-receipt assertions. The fixture now contains explicit slot geometry for the quarter-scaled case. Uniform native atlas slots intentionally switch locally with 0ms, so the test asserts that path explicitly and verifies that `stopStream` drops any late focus receipt.

## Verification Evidence

- `node ./scripts/check-empirical-verification.mjs` -> passed.
- `node --test scripts/check-empirical-verification.test.mjs scripts/verify-zterm-harness.test.mjs` -> 7 pass / 0 fail.
- `bash -n .agents/skills/verify-zterm/scripts/verify-zterm.sh` -> passed.
- `pnpm run verify:empirical` -> launch/doctor/drive/cleanup passed; 5 proofs with schema; `orphansRemaining: 0`, `portReleased: true`, `runDirRemoved: true`, `evidenceSurvived: true`, `proofCount: 5`.
- `pnpm --dir mac exec vitest run --reporter dot` -> 82 files passed, 484 tests passed.

## Remaining Review Gates

- Performance/latency claims require task-specific bottleneck profiling, error statistics, and >=5 alternating A/B runs; no generic A/B harness exists, and unbenchmarked claims must be marked `inconclusive`.
- L5 device and packaged-app acceptance remain owned by `zterm-mobile-dev`, `zterm-mac-dev`, and `zterm-windows-dev`; daemon smoke cannot substitute for them.
- CI smoke runs on Ubuntu; macOS/Windows packaged acceptance still depends on platform runners and real entry-point checks.
