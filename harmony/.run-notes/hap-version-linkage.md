# HAP version linkage

Goal: each Harmony HAP build invoked from this worktree uses Android's current formal `versionName`, `versionCode`, and `buildNumber`, and Harmony Settings displays that same identity. Keep Harmony's in-app update path unavailable.

Scope and ownership: `harmony/scripts/` owns the build-time adapter. The authoritative inputs remain `android/package.json`, `android/.build-meta.json`, and `android/contracts/app-version.json` through `android/scripts/app-version.mjs`. No Android source changes, signing, deployment, or device validation.

Execution graph: official Android version inputs -> Harmony build entry sync operator -> `AppScope/app.json5` and Vite defines -> HAP metadata and Settings projection -> automated positive/negative tests.

Gap type: supplement the missing recurring build-time linkage. Required gates: Harmony version/build tests, Harmony web/settings tests and TypeScript check. Actual DevEco build instructions will be documented; signing and device execution are excluded by the request.

Progress: added failing tests first; they failed because the recurring version sync and HAP build entry were absent. Added the Harmony-only sync operator and build entry. With the current Android inputs, AppScope and Settings resolve to `0.1.6.3611`, versionCode `1100036110`, buildNumber `3611`. Changed build metadata to `3612` in an isolated fixture and verified the next sync produced `0.1.6.3612` / `1100036120`. Vite bundle build, 17 Harmony web/input/version tests, 5 theme bridge tests, Harmony TypeScript check and `git diff --check` pass. HAP signing/package execution, installation, deployment and device validation are outside this task. Next: commit only Harmony changes, without pushing.
