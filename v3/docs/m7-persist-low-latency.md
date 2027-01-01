# M7 Persistent Daemon & Low-Latency Input Truth

Wave 10 removes the `2500ms` polling fallback and `20s` SSE cap from `zterm v3`, deploys a standalone persistent LaunchAgent on `:18333` alongside the untouched production daemon on `:3333`, and verifies direct Tailscale connectivity on real hardware (`PLZ110`).

## Root Causes Fixed

1. `20s` SSE cap and permanent `2500ms` poll fallback: `stream_sse` now stays open persistently with `15s` keepalives, and the web client uses bounded auto-reconnect backoff (`300 -> 600 -> 1200 -> 2500ms`, reset on `onopen`) with `250ms` transient polling only while disconnected.
2. Double-RTT input and Nagle/poll stalls: `POST /input` and `POST /keys` accept `includeBuffer: true` to return the updated buffer in a single HTTP roundtrip (plus `raw: true` on `POST /input` without appending `Enter`). Accepted and client `TcpStream`s enable `TCP_NODELAY`, `WouldBlock` sleep dropped from `10ms` to `1ms`, and an `Arc<(Mutex<u64>, Condvar)>` wakes SSE streams immediately on mutation (`33ms` active cadence for background output).
3. `tmux 3.6a` + `launchd` no-`LANG` tab sanitization: under minimal `launchd` env without `LANG`, `tmux 3.6a` rewrites `\t` to `_` in `list-sessions -F`, dropping all sessions. `list_sessions()` now uses printable `|` parsed right-to-left via `rsplitn(4, '|')`, and the LaunchAgent plist sets `LANG=en_US.UTF-8` and `LC_CTYPE=en_US.UTF-8` as defense-in-depth.
4. Upgrade host preset gap: existing `localStorage` `savedHosts` from `beta.3` now preserve user entries and `daemonUrl` while auto-appending `Mac Studio Persistent v3` (`http://100.66.1.82:18333`) when missing; `daemonUrl`, `selectedSession`, `openTabs`, `savedHosts`, `snippets`, `widthMode`, and `theme` persist across `am force-stop`.

## Persistent Deployment

- Binary: `/Users/fanzhang/.local/bin/zterm-v3` (release `arm64`, built by `v3/scripts/install-persistent-v3-daemon.sh`).
- LaunchAgent: `~/Library/LaunchAgents/com.zterm.v3.daemon.plist` (`RunAtLoad: true`, `KeepAlive: true`, `--bind 0.0.0.0:18333`, `--state-dir ~/.zterm/v3-daemon`, `--host-id mac-studio-v3`).
- Production daemon isolation: `com.zterm.android.zterm-daemon` (PID `1294` on `*:3333`) remained untouched throughout.

## Verification Reports

- Loopback A/B benchmark: [latency-report.json](../evidence/low-latency-bench/latency-report.json) — 12 alternating iterations, `0` errors; single-RTT `includeBuffer` `p50=18.28ms` (`p95=19.83ms`) vs `250ms` double-RTT baseline `p50=279.38ms` (`p95=285.48ms`), `15.28x` faster; Condvar SSE wakeup `p50=17.81ms` (`p95=18.71ms`).
- Emulator (`emulator-5582`): [emu-persist-report.json](../evidence/emu-persist-latency/emu-persist-report.json) — `3.0.0-beta.4` (`vc=7`), SSE stayed live `>=26s`, `rtt=53.3ms p50=53.3ms p95=54.6ms`, `am force-stop` restored state, `0` crashes, `0` WebView console errors, temp `adb reverse` removed.
- Real device (`PLZ110`, direct Tailscale, no `adb reverse`): [plz110-persist-report.json](../evidence/ptz110-persist-latency/plz110-persist-report.json) — `3.0.0-beta.4` (`vc=7`), direct `http://100.66.1.82:18333`, SSE stayed live `>=26s`, `rtt=53.1ms p50=53.1ms p95=68.4ms`, `am force-stop` restored `daemonUrl` + `v3-plz110-persist-test` tab, `com.zterm.android` (`0.1.6.3813` / `1100038130`) untouched, `0` crashes, `0` console errors.

## Local Beta Artifacts (`v3/update-dist/latest.json`, `publishedToRelay: false`)

- `zterm-v3-3.0.0-beta.4-vc7.apk` (`1,260,207` B, `apksigner` OK, sha256 `148f0cd9a38b6f0063aafb1fda5bf41f96361c1cfdee65bb8ee88e72d2f60600`)
- `zterm-v3-3.0.0-beta.4.1-vc8.apk` (`1,260,207` B, `apksigner` OK, sha256 `7ff6c3eac6086a6098ec18b06bc5a639718a88adfa68e527449c9803cc5672ac`)
