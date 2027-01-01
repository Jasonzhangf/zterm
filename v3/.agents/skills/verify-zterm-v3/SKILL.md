---
name: verify-zterm-v3
description: "Empirical verification skill for zterm v3 (AppSDK governance gates, Rust chip workspace, and future zterm-bin/client surfaces): isolated launch, read-only doctor, user-path drive, surviving proof capture, and deterministic cleanup."
---

# Verify zterm v3

## Launch

Build the isolated verification sandbox and prepare a disposable run directory outside the evidence root. During M0/M1 (prior to `zterm-bin` in M3), the primary public surface is the governance and chip verification CLI (`scripts/verify-v3-gates.sh`).

```bash
export ZTERM_V3_ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
export ZTERM_V3_RUN_ID="v3-$(date +%Y%m%d%H%M%S)-$$"
export ZTERM_V3_SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-run-${ZTERM_V3_RUN_ID}.XXXXXX")"
export ZTERM_V3_EVIDENCE="${ZTERM_V3_EVIDENCE:-${ZTERM_V3_ROOT}/.evidence/verify-zterm-v3/${ZTERM_V3_RUN_ID}}"
mkdir -p "${ZTERM_V3_EVIDENCE}"
```

Ready signal: `scripts/verify-zterm-v3.sh doctor` exits `0` with all required governance tools (`appsdk`, `chip-netlist`, `chip-change-gate`, `cargo`) present and readable workspace manifests.

## Doctor

Run the single read-only health check before the first drive, on every fresh session, and after any failure:

```bash
bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor
```

Expected output: exits `0` and reports `doctor=ok`, `project_id=zterm-v3`, zero forbidden `reuse-baseline.json`, single `.appsdk/project.json`, and tool availability.

## Drive

Drive mapped features from `features/README.md`:

- Governance & chip baseline (`features/gate-baseline.md`):

```bash
bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh drive gate-baseline --evidence "${ZTERM_V3_EVIDENCE}"
```

- Live M3 runtime & `zterm-bin` journey (`features/m3-runtime-bin.md`):

```bash
bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh drive m3-runtime-bin --evidence "${ZTERM_V3_EVIDENCE}"
```

Pass `--enforce-reuse` when auditing reuse explicitly (default is `V3_ENFORCE_REUSE=1`):

```bash
bash v3/scripts/verify-v3-gates.sh --enforce-reuse
```

## Evidence

- Evidence root (survives cleanup): `${ZTERM_V3_EVIDENCE}` (never inside `${ZTERM_V3_SCRATCH}`).
- Capture for every run: exact command, exit code, stdout/stderr log (`gate-baseline.log`), and side-effect check proving no leftover baseline/nested project config/forbidden layer directories.

## Cleanup

Remove only the scratch run directory and any PID recorded by this run (never `pkill` or `killall`). Confirm the evidence directory still exists after cleanup:

```bash
bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh cleanup --scratch "${ZTERM_V3_SCRATCH}" --evidence "${ZTERM_V3_EVIDENCE}"
```

## Helpers

- `v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh` (executable `0755`):
  - `doctor` — read-only check of workspace layout, governance invariants, and required CLIs.
  - `smoke [--evidence-dir <dir>]` — runs the full isolated M3 empirical loop (`zterm` CLI, `cli-npm`, daemon/relay health, handshake v3/v2, isolated tmux, outbox dedupe + DLQ, relay credential isolation, read-only legacy import, exact-PID cleanup) and writes `proof.json` + `m3-runtime-bin.log`.
  - `drive <gate-baseline|m3-runtime-bin> [--evidence-dir <dir>] [--enforce-reuse]` — executes the selected feature recipe and writes surviving proof to `<dir>`.
  - `cleanup --scratch <dir> --evidence-dir <dir>` — removes `<dir>` scratch state only and asserts `<dir>` evidence files survive.
