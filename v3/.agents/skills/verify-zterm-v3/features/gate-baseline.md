# Gate baseline

Gate baseline lets an engineer or CI run all five Day-0 zero-debt governance gates against `zterm v3`, verify zero baseline debt and zero handwritten pure-circuit branches, and retain proof artifacts after cleanup.

## Sub-features

- `gate-layout` rejects `v3/.appsdk/reuse-baseline.json`, nested `.appsdk/project.json`, and forbidden passthrough layer directories.
- `gate-appsdk` runs `appsdk verify v3` and requires zero reuse findings and a configured verification skill.
- `gate-netlist` runs `chip-netlist build --root v3 --strict --require-registry --enforce-zero-branch` (plus optional `--enforce-reuse`).
- `gate-nncode` runs `nn-code check` against `v3/.nncode/checks.toml`.
- `gate-tests` runs `cargo test --manifest-path v3/Cargo.toml`.

## How to get to it (user POV)

- Run `bash v3/scripts/verify-v3-gates.sh` from the repository root.
- Run `pnpm --dir v3 run verify:blackbox` from the repository root.
- Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh drive gate-baseline --evidence <dir>`.

## Driving it with verify-zterm-v3

Preconditions:

- `v3/.appsdk/project.json` declares `project_id: "zterm-v3"` and `verification_skill: ".agents/skills/verify-zterm-v3"`.
- `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor` exits `0` with `doctor=ok`.

- **Run doctor.** Check workspace and tool readiness. Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor`. Exit code `0` and stdout include `doctor=ok` and `project_id=zterm-v3`.
- **Run gate suite.** Execute all five gates and store output outside scratch state. Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh drive gate-baseline --evidence "$ZTERM_V3_EVIDENCE"`. Exit code `0`, stdout prints `[verify-v3-gates] ALL GATES PASSED`, and `"$ZTERM_V3_EVIDENCE/gate-baseline.log"` is written.
- **Cleanup and verify survival.** Clean scratch state and confirm proof survives. Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh cleanup --scratch "$ZTERM_V3_SCRATCH" --evidence "$ZTERM_V3_EVIDENCE"`. Exit code `0`, scratch directory is removed, and `gate-baseline.log` still exists.

## Gotchas

- `appsdk verify v3` rejects parent-directory (`..`) segments in `verification_skill`; keep the canonical skill under `v3/.agents/skills/verify-zterm-v3`.
- Do not create `v3/.appsdk/reuse-baseline.json`; the gate fails closed when present.
- Before M2 adds L1 domain crates, `UNDERUSED_L0_CHIP` is expected under `--enforce-reuse`; use `--enforce-reuse` starting in M2 or for explicit reuse audits.
