# P1: Legacy Android Shell Retirement

Date: 2026-12-23
Baseline: `origin/main@16a784ad` (P0 modular-only entry already merged)
Branch: `feat/p1-legacy-shell-cleanup-20261223`

## Result

- Deleted **341 files / 129,485 lines** (git diff: 558 additions in retained tests/registry/docs, all deleted files are legacy-only).
  - 204 legacy-only production files under `android/src/`.
  - 137 test files that directly or transitively imported the legacy-only closure (including retired plugin/composition-root/control-center ownership tests).
- Remaining production `.ts/.tsx` files under `android/src/`: **295**.
- Production entry is unchanged from P0: `src/main.tsx` -> `ModularShellHost` -> `LiveTuiRuntimeAdapter` / `LiveStreamRuntimeAdapter` -> `modules/tui` + `modules/stream` -> `lib/shell-skeleton`.

## Removed legacy surface

The deletion removed the old `App`/`TerminalPage` shell closure, including:

- `src/App.tsx`, `src/pages/TerminalPage.tsx`, `src/pages/TerminalPageStageShell.tsx`, terminal copy/quickbar/shell legacy components and tests.
- `src/components/terminal/RemoteWindowOverlay*.tsx`, `RemoteWindowBottomDocks`, virtual controls/toolbars, target picker, more panel, diagnostics, playback/quality controller, composite canvas hook.
- `src/pages/ConnectionsPage.tsx`, `ConnectionPropertiesPage.tsx`, `SettingsPage.tsx`, `FileHubDrawer.tsx`, `ClipboardHubDrawer.tsx`, `HubFloatingOrb` and related legacy feature components.
- Legacy workspace book/layout editor (`useWorkspaceBook`, `useTerminalWorkspace`, workspace split/editor UI).
- Legacy `plugin-host`, `composition-root`, `control-center`, plugin UI-slot hosts, and their ownership tests.

## Registry and documentation updates

- `docs/module-registry.json`: removed deleted legacy paths from owned paths/interfaces/gates; retained modules whose surviving implementation is modular/shared.
- `docs/feature-registry.json`: pruned retired paths, re-pointed affected owners to modular shell surfaces (`ModularShellHost`, `LiveTuiRuntimeAdapter`, `LiveStreamRuntimeAdapter`, `MockTuiViews`, `MockStreamViews`, `UnifiedFourCornerShell`, `ShellConfigSheet`, `workspace-operator`).
- `docs/resource-registry.json`: restored non-file truth descriptors; mapped retired legacy truth stores to modular equivalents and pruned stale gate paths.
- `docs/edge-registry.json`: re-derived `import_edges` from the real post-deletion module graph (106 active edges); removed stale callers/gates.
- `docs/wiki/mainline-call-map.json`: remapped legacy node labels to modular shell owners; preview gate points to `UnifiedFourCornerShell.test.tsx`.
- `docs/function-map.md`, `docs/modules/project-modules.md`, `docs/architecture.md`: updated legacy plugin-host/Pages references to modular shell terminology and documented legacy retirement.
- Gate tests updated to assert modular owners instead of deleted legacy files: `architecture-boundary-truth`, `remote-window-boundary-truth`, `feature-registry-truth`, `edge-registry-truth`, `function-wiki-truth`, `tabular-architecture-truth`, `open-tab-history-truth`, `ambient-controls-truth`, `input-normalizer-ownership`, `connection-config-share-android-truth`, `main.error-boundary`.

## Feature gaps after P1 (must be treated as pending work, not silently claimed)

P1 physically removed the dead legacy shell; the following capabilities previously implemented only by the legacy shell are not yet migrated to modular ports:

1. **Workspace book / multi-page quad layout editor** (legacy workspace persistence, page tabs, per-pane editor/open flows).
2. **File Hub / Clipboard Hub / floating Hub orb** and their settings surfaces.
3. **Legacy Remote Window advanced UI**: bottom docks, virtual controls/toolbar, More panel, target picker, unlock/lock toolbar, app switch, developer diagnostics, screenshot sheet, manual playback/quality panel. Modular stream still provides basic start/stop, quality update, focus switch, and stage/touch/zoom through `LiveStreamRuntimeAdapter`.
4. **Legacy connection/settings forms**: detailed `ConnectionsPage` / `ConnectionPropertiesPage` / `SettingsPage` screens are replaced by `ShellConfigSheet`; connection-config share deep-link runtime importer, notification/deep-link listener wiring, share intent, attachment notifications, background live-session handoff, and legacy app debug/control-center integration are not wired in `ModularShellHost`.
5. **Plugin host / composition root / control center** are retired; shared plugin/control/debug contracts remain but have no production plugin runtime.

These gaps existed at the UI level as soon as P0 switched the production entry to modular; P1 removed their unreachable code rather than leaving dead files in the tree.

## Validation

- `pnpm --dir android exec vite build`: **PASS**.
  - `ModularShellHost` chunk: 1,545.10 kB / gzip 449.17 kB.
  - `index` chunk: 10,334.45 kB / gzip 2,374.03 kB (same as P0; legacy code was already tree-shaken out of the P0 bundle, so P1 reduces repository/dead source rather than production bundle size).
- `pnpm --dir android run test:feature-registry`: **PASS** (13 files / 105 tests).
- `node ./scripts/check-zero-handwritten-policy.mjs`: **PASS**.
- Full `vitest run`: 250 files, 243 passed / 3 skipped / 4 failed (2,650 passed / 12 skipped / 10 failed tests); remaining failures are baseline failures reproduced on `origin/main`:
  - `src/hooks/useWorkspaceBook.test.tsx` (4 tests, pre-existing)
  - `src/lib/tabular-architecture-truth.test.ts` (3 tests, pre-existing: `traversal-relay-client.ts` CustomEvent, Mac raw storage offenders, `table_tool.py` `AtlasViewSwitchState` dead-end)
  - `src/lib/traversal/socket.test.ts` (2 tests, pre-existing)
  - `src/lib/remote-window-receiver-runtime.test.ts` (1 test, pre-existing)
- `pnpm --dir android exec tsc --noEmit`: only pre-existing error remains:
  - `src/lib/remote-window-receiver-runtime.test.ts(2249,70): TS2353` (`bytesReceived` not in `InboundVideoStatsFixture`).
- Local generated artifacts (`packages/shared/src/{remote-window,terminal}/*-wasm.generated.ts`, `packages/shared/src/fsm/table-binding.generated.ts`, `packages/runtime-contracts/dist/`, `rust/target/`) were rebuilt locally from branch sources for verification and remain ignored/uncommitted.
- Android L5/APK device validation is still **UNVERIFIED**: no online ADB device / no available AVD in the current environment.

## Next

1. Port the missing modular features listed above through typed modular ports (no resurrection of legacy App/TerminalPage/plugin-host files).
2. P2 pseudo-policy cleanup: narrow `@policy-table` scope, remove `__policyOnce` / IIFE policy-syntax bypasses, and enforce semantic policy-table ownership.
3. P3/P4 cross-client convergence, vendored DTLS/generated cleanup, and performance microbenchmarks (`WASM JSON bridge`, daemon subscriber broadcast, RGBA→I420/capture, closure/rerender overhead).