# Relay Account Directory Test Design

## Scope

This test design covers:
- `relay.account_directory`
- `relay.route_selection`
- `relay.directory_ui`

Goal: logging into relay must synchronize account-scoped machines, daemon identities, endpoint candidates, tmux sessions, route health, and UI projections. A relay daemon must be openable from Connections / Session Picker even when no local bridge preset exists.

## Lifecycle Mainline

```text
daemon tmux truth
  -> daemon relay host client publishes directory-update
  -> relay server authenticates, persists account directory, broadcasts directory-snapshot
  -> Android relay account runtime stores directory snapshot
  -> Connections / Session Picker project machines and sessions
  -> route selector builds explicit candidates and probes/scored selection
  -> TraversalSocket opens selected route and reports selected diagnostics
```

### Canonical replacement and client projection invariants

- Relay server identity is `(accountId, daemon.hostId)`. A daemon reconnecting
  with a different `deviceId` updates that same entity; the newest validated
  `directory-update` replaces the previous daemon `endpoints` and `sessions`
  snapshot atomically. Historical snapshots must never be unioned into current
  daemon truth.
- One account may contain multiple independent daemon entities, and each daemon
  independently owns its own tmux session catalog. Replacement of one exact
  `(accountId, hostId)` generation must not alter another daemon, another
  daemon's sessions, or any client transport attached to that other daemon.
- Android owns one confirmed Relay directory generation. `/api/auth/me` refresh
  and `directory-snapshot` replace the complete remote projection; Settings,
  Home, Session Picker, and Drawer consume that same projection instead of
  opening independent account readers.
- Persisted `Host`, bridge preset, and session history are local user/history
  resources. They may contribute explicit user labels or manual targets, but
  they must not recreate a missing Relay daemon/session, overwrite a confirmed
  directory endpoint, or be presented as account directory truth.
- Remote rows are ephemeral projections. Code must not auto-write Relay device
  endpoints into local bridge presets. A confirmed directory generation removes
  remote rows absent from that generation without deleting unrelated explicit
  manual hosts.
- Drawer catalog rows come only from current daemon tmux session names plus
  already-open client tabs. Local history never creates a remote row and no
  `available`, `unavailable`, `idle`, or inferred agent state disables a row.

## White-Box Plan

- `src/traversal-relay/store.test.ts`
  - persists directory endpoints and sessions per account while the daemon is online.
  - migrates old device-only store into empty directory blocks.
  - rejects account cross-read and invalid daemon hostId.
  - daemon disconnect changes presence and preserves daemon identity/lastSeen, but output clears endpoints/sessions so old clients cannot connect to stale routes.
- `src/traversal-relay/server.test.ts`
  - `GET /api/directory` requires auth and isolates users.
  - `/ws/host` accepts `directory-update` only from authenticated daemon.
  - a newer authenticated `/ws/host` socket for the same account + stable
    `hostId` atomically replaces the old socket, retires old peer leases, and
    keeps the new daemon online when the old socket's delayed close arrives.
  - replaced host generations cannot publish late directory updates or close
    peers owned by the current host generation; different accounts and
    different `hostId` values remain independent.
  - device stream emits `directory-snapshot` after update.
  - invalid directory payload emits relay-error, not success-shaped empty directory.
  - `/updates/latest.json` and `/updates/<apk>` are served from the relay updates directory, preserving manifest `apkUrl` semantics and returning explicit 404 for missing assets.
  - `/ws/client` peer leases are keyed by account + hostId + concrete client device id, stay idle for 30 minutes after signaling close, are not shared across phones, and reject anonymous/missing-device clients.
- `src/server/relay-client.test.ts`
  - daemon host client sends directory-update after relay-ready.
  - tmux session read failure is reported explicitly.
  - endpoint candidates are omitted when config lacks the corresponding path.
- `src/lib/relay-account-directory.test.ts`
  - normalizes directory snapshots.
  - preserves endpoint/session semantics.
  - projects online daemon machines without local bridge preset.
- `src/lib/traversal-relay-client.test.ts`
  - creates one stable per-install client device id and uses the same identity in account state, Relay settings, device stream, and signaling.
  - migrates legacy fixed ids such as `zterm-android` before any Relay socket opens, persists the migrated identity, and preserves explicit non-legacy device ids.
  - refresh/login normalization cannot leave top-level account identity and nested Relay settings with different device ids.
- `src/lib/traversal/route-selector.test.ts`
  - selects reachable lowest-scored candidate.
  - rejects unreachable and auth-failed candidates.
  - applies the product Auto order rather than stale saved route priority.
  - logged-in daemon routes prefer direct/Tailscale websocket first, then `rtc-direct` WebRTC UDP candidate, then TURN-only `rtc-relay`.
  - expires stale route TTL.
  - returns explainable diagnostics for selected and rejected candidates.
- `src/lib/traversal/socket.test.ts`
  - exposes the selected WebRTC ICE pair as metadata-only diagnostics after `rtc-direct` or `rtc-relay` opens.
  - reports `rtc-direct/direct` only when the selected pair is non-TURN, and reports `rtc-relay/turn` when either selected candidate type is `relay`.
- `src/lib/traversal/route-health-cache.test.ts`
  - stores success/failure with TTL.
  - keys health by account + daemon + endpoint candidate id.
  - does not leak route health across users or daemon hostIds.

## Module Black-Box Plan

- `src/pages/ConnectionsPage.test.tsx`
  - fixed relay home logs into the account owner without an editable relay URL.
  - daemon devices from directory are projected without Session group controls.
  - Home does not open/close sessions or save tab lists.
- `src/App.relay-stream-lifecycle.test.tsx`
  - device stream startup refreshes account control truth before opening `/ws/devices`.
  - a later legacy `devices-snapshot` that carries only online presence must not erase a prior `directory-snapshot` daemon endpoint/session truth before Home/session-open projection consumes it.
- `src/lib/session-picker.test.ts`
  - relay device resolves from directory endpoints when no preset exists.
  - selected target contains daemon identity and route candidates.
- `src/components/tmux/TmuxSessionPickerSheet.test.tsx`
  - login directory snapshot displays machines and tmux sessions.
  - Connect uses directory-derived target and selected route.
  - stale/error states are visible.
- `src/hooks/useSessionOpenActions.test.tsx`
  - drawer host refresh / quick-new for an online Relay daemon with `relay-rtc` uses an explicit route-aware `transportMode='auto'` target and keeps direct LAN/Tailscale endpoints ahead of WebRTC direct and TURN.
- `src/pages/TerminalPage.session-drawer.test.tsx` + `src/contexts/session-context-session-runtime.test.ts`
  - a drawer row that is already open through stale direct/Tailscale identity is still routed through the session-open owner when the Relay catalog uniquely owns that daemon, and the existing local session is reused instead of duplicated.
- `src/pages/ConnectionsPage.test.tsx`
  - remote machine card shows online/offline, session count, route badge, RTT/last error when available.
- `src/pages/ConnectionPropertiesPage.test.tsx`
  - Settings/connection edit no longer forces bridge preset as relay connectivity prerequisite.

## Project Black-Box / Smoke

- `scripts/traversal-relay-local-smoke.ts`
  - log in to an account pre-registered on the disposable Relay.
  - fetch relay `/updates/latest.json`, resolve the relative `apkUrl`, and download the same bytes from the relay route.
  - daemon connects to `/ws/host`.
  - daemon publishes `directory-update`.
  - client fetches `/api/directory`.
  - client receives `directory-snapshot` over `/ws/devices`.
  - route selector chooses a candidate.
  - the RTC data channel lists the exact disposable daemon session.

The smoke client uses the disposable Relay's `RELAY_BASE_URL`, `RELAY_USERNAME` and `RELAY_PASSWORD`. Provision a Rust daemon with fresh host and device IDs on a separate physical host. Set `ZTERM_SMOKE_DAEMON_URL` to a direct numeric address on that host and set `ZTERM_SMOKE_DAEMON_SSH_HOST` to its registered SSH destination. Set `ZTERM_SMOKE_DAEMON_HOST_ID`, `ZTERM_SMOKE_DAEMON_DEVICE_ID` and `ZTERM_SMOKE_TMUX_SESSION` to that fixture's facts.

The gate uses the registered SSH host key and checks the hardware IDs of the two hosts before login. The remote fixture account must be able to read the host hardware UUID, interface addresses, and the daemon's listener process with `lsof`. The direct health response must report that PID and the fixture's host and device IDs. The selected RTC peer must use an address on the verified host before the client sends mux traffic. The mux-ready response must report the same host ID. Evidence records the route selected from the directory and the RTC route that carried the session request. Hardware IDs stay in memory.

The fixture owns daemon, Relay and tmux teardown. Seed the Relay updates directory with `zterm-relay-smoke.apk` containing `relay update smoke apk bytes`, and a manifest whose `apkUrl` is that relative name. The smoke client closes its sockets on exit.

## Positive / Negative Pairing

- Positive: two independent logins for one account issue two distinct access tokens; both tokens remain valid concurrently for `/api/auth/me`, `/api/directory`, and separate `/ws/devices` connections keyed by their concrete `deviceId`.
- Negative: logging in from device B must not revoke, replace, disconnect, or overwrite device A's account token or device-presence identity.
- Positive: a daemon reconnects under a new `deviceId` with sessions `new-a` and
  endpoints `tailscale:new`, `relay:new`; every logged-in client receives exactly
  that one `hostId` entity and the same options.
- Negative: sessions/endpoints present only in the old registration must not
  survive the replacement snapshot and must not reappear from any client's
  local hosts, bridge presets, or session history.
- Positive: a fresh authenticated host control socket for the same account and
  stable `hostId` receives `relay-ready`, replaces the prior socket, and may
  publish the next complete directory generation.
- Negative: the replaced socket's queued message, error, or close callback must
  not overwrite the new directory generation, mark the replacement offline,
  remove it from the host registry, or close peers created after replacement.
- Positive: two different `hostId` values under the same account stay online
  concurrently and each publishes/connects its own independent session list.
- Negative: replacing, closing, or publishing one daemon must not disable,
  merge, idle, or remove the other daemon or any of its sessions.
- Positive: two clients with deliberately different local caches render the
  same Relay account daemon/session rows after one confirmed directory refresh.
- Negative: opening Settings must not copy a Relay endpoint into a local bridge
  preset, and reopening the app must not make account options device-specific.
- Positive: an explicit manual non-Relay host remains manageable locally.
- Negative: that manual host must not be merged into or labeled as a Relay
  account daemon unless a stable identity match is confirmed by the directory.
- Positive: one account may publish multiple daemon devices and each daemon remains independently addressable by stable `deviceId` plus `hostId`.
- Negative: an unknown or explicitly revoked token is unauthorized and cannot read another account's directory; cached directory data must not be projected as live control truth after that rejection.
- Positive: valid daemon update appears in directory.
- Negative: invalid update does not overwrite existing directory with empty success.
- Positive: online daemon without local preset is openable.
- Negative: offline daemon is shown stale without endpoint/session candidates and cannot be silently treated as connectable.
- Positive: private LAN IPv4 wins before Tailscale, WebRTC direct, and TURN/Relay when no route has recent health.
- Positive: Tailscale wins before public IPv4, WebRTC direct, and TURN/Relay by default.
- Positive: slow Tailscale can lose to WebRTC direct when RTT health proves direct is faster, but it must not jump straight to TURN/Relay.
- Negative: stale saved `traversalPathPriority` must not make Auto pick UDP or Relay before Tailscale.
- Negative: auth-failed direct/Tailscale candidates cannot win over a healthy later route.
- Positive: route plan contains candidates in product order `private LAN IPv4 -> Tailscale/direct websocket -> WebRTC direct -> TURN/Relay`; opened-route heartbeat/close failure records route health and lets the next attempt try another route.
- Negative: `rtc-direct` must not contain TURN credentials or use `iceTransportPolicy='relay'`; otherwise TURN would bypass direct/Tailscale routes.
- Negative: a legacy/global `wsUrl` override must not collapse a route-aware Host into a single WebSocket candidate; hosts with `relay-rtc`, `relayHostId` / `daemonHostId`, explicit `signalUrl`, or `transportMode='webrtc'` must still enter `TraversalSocket` with the full candidate plan.
- Positive: `rtc-direct/direct` diagnostics include selected ICE pair local/remote candidate type, address, port, protocol, and RTT when WebRTC stats expose them.
- Negative: app/debug UI must not infer P2P from `requestOrigin="relay-host"` or from stale `targetKey`; only `resolvedPath` plus selected ICE pair metadata can prove the actual route.
- Positive: TURN-only `rtc-relay` wins only after private LAN/Tailscale/direct websocket and WebRTC direct candidates are unavailable/unhealthy.
- Negative: TURN-only `rtc-relay` does not remain selected after a fresh direct candidate wins by score.
- Positive: drawer host actions for an online relay daemon use relay identity, build direct LAN/Tailscale, `rtc-direct`, and `rtc-relay` candidates, and still keep saved direct/Tailscale ahead of WebRTC/TURN.
- Negative: a saved direct/Tailscale preset for the same daemon must not make drawer refresh/open duplicate daemon rails or replace the relay daemon identity; it is only a route candidate.
- Positive: selecting an already-open stale direct row from a Relay-owned drawer catalog upgrades that session transport target to route-aware target truth and reuses the existing session id.
- Negative: selecting that row must not bypass the session-open owner with a raw `switchSession`, and must not create a second open tab for the same tmux session.
- Positive: reconnecting the same phone to Relay within 30 minutes reuses that phone's peer lease identity and can renegotiate WebRTC under the same peer id.
- Negative: a second phone under the same account and hostId must not steal or overwrite the first phone's peer lease; missing device id is rejected; after 30 minutes or a daemon host replacement the peer must be rebuilt explicitly.
- Positive: an upgraded legacy install migrates `zterm-android` to one stable `zterm-android-<install-id>` and immediately uses it for account/device-stream/signaling truth.
- Negative: migration must not regenerate on each read, preserve a shared legacy fixed id, overwrite an explicit custom device id, or leave top-level account and nested Relay settings with different ids.
- Black-box gate: `pnpm --dir android run test:relay:peer-lease`.

## Required Gates Before APK

```bash
pnpm --dir android exec vitest run \
  src/traversal-relay/store.test.ts \
  src/traversal-relay/server.test.ts \
  src/server/relay-client.test.ts \
  src/lib/relay-account-directory.test.ts \
  src/lib/traversal-relay-client.test.ts \
  src/lib/traversal/route-selector.test.ts \
  src/lib/traversal/route-health-cache.test.ts \
  src/lib/traversal/config.test.ts \
  src/lib/traversal/socket.test.ts \
  src/lib/session-picker.test.ts \
  src/components/tmux/TmuxSessionPickerSheet.test.tsx \
  src/pages/ConnectionsPage.test.tsx \
  src/pages/ConnectionPropertiesPage.test.tsx

pnpm --dir android exec tsc -p tsconfig.json --noEmit --pretty false
pnpm --dir android exec tsx scripts/traversal-relay-local-smoke.ts
```

APK build and install-state validation are required after the automatic gates pass.

## Evidence Requirements

Write live verification evidence to:

```text
android/evidence/relay-directory/<YYYY-MM-DD>/
```

Minimum evidence:
- relay `/api/directory` response with account/device/session data redacted only for secrets.
- route diagnostics showing candidates, scores, selected route, rejected reasons.
- Android installed-state screenshot/log proving Connections / Session Picker can open a remote session without local bridge preset.

## Known Gaps

- Direct IPv6 / IPv4 reachability must be verified from the actual Android device route, not inferred from daemon reachability.
- TURN credential freshness is still relay server config truth; this test design only verifies propagation and selected route behavior.
- Existing `devices-snapshot` compatibility can remain during migration, but new UI completion requires `directory-snapshot` as the consumed truth.
