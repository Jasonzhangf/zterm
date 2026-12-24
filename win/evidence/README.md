# Windows L5 Evidence

`win/scripts/verify-windows-package.mjs` (`pnpm --dir win run package:verify`) validates the
packaged Electron release artifacts on a Windows build host (installer, update manifest,
and `app.asar` production dependency entrypoints) and writes:

- `win/evidence/<UTC timestamp>/verification.json`
- `win/evidence/<UTC timestamp>/summary.json` with `ok: true`

`pnpm run verify:l5` checks that a fresh `ok: true` summary exists after the latest Windows
source commit. It currently proves packaged-release integrity only; a source-to-DOM GUI
interaction proof must be added by a Windows runner before treating this as full L5 UI proof.
