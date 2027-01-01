# M4 shared UI kit and app shells

M4 shared UI kit and app shells let engineers verify the single `@zterm/v3-ui-kit` package (flat neutral DESIGN.md tokens, typed UI slots, decoupled tabs/groups, preview lattice, and WASM-backed layout projection), thin Phase 1 host shell contracts (`android`, `mac`, `win`), and Phase 2 `abi-ffi` skeletons (`ios`, `harmony`) before executing final real-entrypoint acceptance and legacy cutover deletion.

## Sub-features

- `m4-ui-kit` verifies flat neutral `DESIGN.md` token floors, fail-closed Typed UI Slot Registry, zero `CustomEvent` bypasses, real WASM layout projection, `OPEN_TABS` vs `SESSION_GROUPS` decoupling, and coordinate-keyed preview lattice invariants (`+` for stale cells, edge tap shifts focus only, no `scale`).
- `m4-phase1-shells` verifies `android` (128 KiB / 64 KiB single-owner watermark contract loaded from `config/contracts/file-transfer-throughput.json`), `mac` (Electron shell contract + fail-closed persistent Keychain signing identity resolver with zero ad-hoc fallback), and `win` (Electron/WezTerm bridge contract).
- `m4-phase2-skeletons` verifies minimal `ios` and `harmony` contract skeletons aligned with `v3/chips/abi-ffi` with zero speculative dead business code.
- `m4-boundary-isolation` verifies zero cross-app imports (`android`/`mac`/`win`/`ios`/`harmony`), zero `as unknown as` type erasures, and zero duplicate policy logic outside `chips/` and `config/`.

## How to get to it (user POV)

- Run `bash v3/scripts/verify-v3-gates.sh` from the repository root (Gate 6 runs all `node --test` suites across `packages/{runtime,cli-npm,ui-kit}` and `apps/{android,mac,win}`).
- Run `bash -n v3/apps/mac/scripts/resolve-sign-identity.sh`.
- Run `nn-code check --repo . --scope v3 --config v3/.nncode/checks.toml --all-files --max-steps 256 --compact`.

## Driving it with verify-zterm-v3

Preconditions:

- `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh doctor` exits `0` with `doctor=ok`.
- `v3/packages/ui-kit`, `v3/apps/{android,mac,win}`, and Phase 2 skeletons `v3/apps/{ios,harmony}` are present.

- **Run full governance and contract gates.** Execute all six gates including `node --test` on `ui-kit` and Phase 1 host shells. Run `bash v3/.agents/skills/verify-zterm-v3/scripts/verify-zterm-v3.sh drive gate-baseline --evidence "$ZTERM_V3_EVIDENCE"`. Exit code `0`, `reuse_findings_count=0`, `reuse_errors=0`, and `"$ZTERM_V3_EVIDENCE/gate-baseline.log"` records all six passing gates.
- **Verify persistent macOS signer resolver.** Check syntax and fail-closed behavior of `v3/apps/mac/scripts/resolve-sign-identity.sh`. Exit code `0` for `bash -n`, zero `codesign -s -` / `--sign -` ad-hoc references, and non-zero fail-closed exit when no Keychain identity is configured.
- **Verify Phase 1 cutover checklist (before deleting legacy dirs).** Prior to deleting legacy root directories (`android/`, `mac/`, `win/`, `ios/`, `harmony/`, `packages/`, `rust/`, `v2/`), confirm real-entrypoint evidence exists for:
  1. Android L5 real-device or emulator run (screenshot, logcat, `buildNumber`, installed/OTA state).
  2. macOS packaged `.app` signed with persistent Keychain identity (`codesign --verify --deep --strict`, no `Signature=adhoc`).
  3. Windows packaged app smoke check.
  4. Dual physical-host remote-window streaming check (distinct host identities, dedicated small test window, zero residuals, Mac Studio production daemon untouched).

## Gotchas

- Never run ad-hoc signing (`codesign --sign -` or `codesign -s -`) in macOS shell scripts or packaging steps.
- Contract tests in Gate 6 prove M4 structural invariants and WASM wiring only; they do not replace real-device Android L5, packaged Mac/Win app, or dual-physical-host streaming acceptance required before deleting legacy root directories.
- Do not add cross-platform imports between `v3/apps/{android,mac,win,ios,harmony}`; extract shared contracts into `v3/packages/runtime` or `v3/packages/ui-kit`.
