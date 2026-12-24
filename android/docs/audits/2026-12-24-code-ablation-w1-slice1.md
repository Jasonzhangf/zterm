# Code Ablation W1 Slice 1 — Dead TS/UI Removal + PEP Restoration

Date: 2026-12-24
Worktree: `/Volumes/extension/playground/zterm/code-ablation-50x-20261224` (`feat/code-ablation-50x-20261224`, base `da813619`)

## Scope

First physical-deletion slice toward the approved 50% production-code reduction target (baseline ~442,875 lines, target <=199,600 lines / commitment <=221,400 lines). This slice deliberately removes only verified dead or test-only TS/UI code and restores normal control flow in PEP shells; no product behavior or feature was added.

## Removed production code

- `packages/shared/src/remote-window/remote-window-abr.ts`: removed legacy TS ABR helpers superseded by the Rust/WASM path (`applyRemoteWindowSenderDegradationPreference`, `applyBitrateToResolution`, `resolveAutoRouteRecommendation`, `resolveSlowStartBitrateBps`, baseline-relative RTT helpers, runtime codec preference, loss attribution, `stepRemoteWindowAbr`).
- `packages/shared/src/remote-window/atlas-view-switch-fsm.ts`: removed unused atlas crop/grid helpers and input projection (`resolveNearSquareGrid`, `isTargetInAtlasLayout`, `projectAtlasInputPoint`, related types/tables).
- `packages/shared/src/connection/traversal/multi-path-prober.ts`: removed unused scoring/guard helpers (`isPathDueForProbe`, historical success rate, quality score, post-switch guard/evaluation).
- `packages/shared/src/fsm/table-engine.ts`: removed unused decision/evaluation helpers (`decideRow`, `evaluateFsmTable`, `evaluateEnabledOpsTable`); retained the live lookup/isEnabled API.
- `packages/shared/src/terminal/renderer/follow.ts`: removed unused timer/scroll orchestration; retained realign geometry helpers.
- `packages/shared/src/workspace/terminal-tab-wizard.tsx`: removed the unrendered wizard React component (8-line type re-export retained); deleted its CSS.
- Deleted `mac/src/app/window/MacDisplayProjectionPopover.tsx`.

## Hidden-branch / closure ablation

- Mechanically rewritten ternary-IIFE and one-shot-loop constructs were restored to normal PEP control flow in UI/Electron/CLI shell files (40 files, including Mac remote-window stage/client, `mac/electron/main.ts`, Android remote-window docks/input/playback, relay server, and CLI commands).
- `// @policy-table` headers on these shells were corrected to `// @policy-pep`; policy truth was not weakened in pure shared policy tables.
- `scripts/policy-zero-handwritten-baseline.json` ratcheted: hidden-branch debt reduced from 12,402 tokens to 9,481 tokens across the same 567 files (-2,921 tokens).
- This removes per-call arrow closure allocations from hot UI/stream/relay paths; no performance multiplier is claimed without profiling and alternating A/B runs.

## Verification

- `pnpm run verify:local`: pass (EXIT 0).
- `packages/shared` vitest: 110 files / 744 tests passed.
- `mac` vitest: 82 files / 484 tests passed.
- `android` vitest: 387 passed files / 4180 tests passed, 6 skipped (one parallel relay-test timeout on first run passed on rerun and in isolation).
- `mac tsc --noEmit`, `android tsc --noEmit`, `packages/cli tsc --noEmit`: pass.
- Production diff for this slice: 49 files changed, +4,483 / -5,622 lines (net -1,139 lines); remaining gap to -50% is tracked in the W1/W2/W3/W4 waves.

## Not done in this slice

- No OTA/package/signing action; no feature work.
- Performance profiling / 5-run alternating A/B benchmarking remains pending for W3.
- Next target: move test-only helpers out of production roots, delete remaining zero-caller modules and old UI shells, then consolidate platform wrappers (W2) and hot-path Rust/WASM ownership (W3).
