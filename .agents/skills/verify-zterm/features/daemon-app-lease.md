# Daemon app lease

Daemon app lease lets local companion apps authenticate against `/v1/*`, discover capabilities, register a `Virtual Actor` lease with a TTL, renew it with heartbeats, and release it cleanly.

## Sub-features

- `lease-auth-fail-closed` rejects unauthenticated `GET /v1/capabilities` with HTTP 401.
- `lease-capabilities` returns capability routes for an authenticated bearer token.
- `lease-register` registers `appId + instanceId` and increments `/v1/health` `appsCount`.
- `lease-heartbeat` renews the active lease without duplicating entries.
- `lease-delete` removes the lease and restores `/v1/health` `appsCount`.

## How to get to it (user POV)

- Call local daemon endpoints `GET /v1/capabilities`, `GET /v1/health`, `POST /v1/apps/register`, `POST /v1/apps/heartbeat`, and `DELETE /v1/apps/:app_id/:instance_id` using `localToken` from `daemon-runtime.json`.

## Driving it with verify-zterm.sh

Preconditions:

- An isolated daemon is running (`launch --run-id <id>`) and healthy (`doctor --run-id <id>`).
- `--evidence-dir` resolves outside `/tmp/zterm-verify-<id>`.

- **Drive feature.** Run `.agents/skills/verify-zterm/scripts/verify-zterm.sh drive daemon-app-lease --run-id <id> --evidence-dir <evidence-dir>`.
- **Confirm fail-closed auth.** Inspect `daemon-app-lease.json`: `unauthCapabilities.status` is `401` and `capabilities.status` is `200`.
- **Confirm lease lifecycle.** Inspect `daemon-app-lease.json`: `healthAfterRegister` equals `healthBefore + 1`, `heartbeat.status` is `200`, `healthAfterHeartbeat` equals `healthAfterRegister` (heartbeat must not duplicate entries), `delete.removed` is `true`, and `healthAfterDelete` equals `healthBefore`.

## Gotchas

- `GET /v1/directory` queries a configured Relay server; offline isolated smoke uses `GET /v1/health` `appsCount` as the second-view readback instead of mocking a Relay.
- Never omit the `Authorization: Bearer <localToken>` header on authenticated checks.
