# Windows L5 Evidence

`win/scripts/verify-windows-package.mjs` (`pnpm --dir win run package:verify`) validates the
packaged Electron release artifacts on a Windows build host (installer, update manifest,
and `app.asar` production dependency entrypoints) and writes:

- `win/evidence/<UTC timestamp>/verification.json`
- `win/evidence/<UTC timestamp>/summary.json` with `ok: true`

`win/scripts/windows-packaged-gui-evidence.mjs` (`pnpm --dir win run evidence:gui`) runs on a
real Windows host against `win/out/win-unpacked/ZTerm.exe` and the local daemon. It drives the
packaged app through CDP and writes `win/evidence/<UTC timestamp>/{summary,checks}.json` plus
terminal/file-browser screenshots with `ok: true` only when the full source-to-DOM loop passes:

- sandboxed preload bridge present and `window.ztermMac` absent
- profile lists and connects to a dedicated real daemon session without connection errors
- daemon marker renders in terminal DOM; GUI keyboard input creates a daemon-side file and
  its command output renders back in DOM
- packaged file browser lists a real fixture directory, matches Markdown source to preview DOM,
  disables binary preview, and asks for confirmation before large text preview
- closing the files panel keeps the connection; closing the app preserves daemon session truth;
  the temporary session and fixtures are cleaned up by explicit name

`pnpm run verify:l5` checks that a fresh `ok: true` summary exists after the latest Windows
source commit. A temporary packaged build used only for this verification is not a release
artifact or OTA deliverable; release packaging still requires the signed Windows gate.
