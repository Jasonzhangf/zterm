# Delivery outbox

Delivery outbox lets agents enqueue durable cross-device attachments with fail-closed authentication, `Idempotent Consumer` deduplication via `clientRequestId`, HTTP readback, and on-disk persistence in `deliveries/queue.json`.

## Sub-features

- `delivery-auth-fail-closed` rejects unauthenticated `POST /api/v1/deliveries` with HTTP 401.
- `delivery-enqueue` persists a payload and returns `attachmentId` with status `queued`.
- `delivery-idempotent-retry` replays the same `clientRequestId` and returns the identical `attachmentId`.
- `delivery-readback` confirms retrieval via `GET /api/v1/deliveries/:id` and presence in `deliveries/queue.json`.

## How to get to it (user POV)

- Run `zterm deliver --file <path> --request-id <id>` or call `POST /api/v1/deliveries` and `GET /api/v1/deliveries/:id` with the daemon auth token.

## Driving it with verify-zterm.sh

Preconditions:

- An isolated daemon is running (`launch --run-id <id>`) and healthy (`doctor --run-id <id>`).
- `--evidence-dir` resolves outside `/tmp/zterm-verify-<id>`.

- **Drive feature.** Run `.agents/skills/verify-zterm/scripts/verify-zterm.sh drive delivery-outbox --run-id <id> --evidence-dir <evidence-dir>`.
- **Confirm fail-closed auth and idempotency.** Inspect `delivery-outbox.json`: `unauthStatus` is `401`, `enqueue1.status` is `200`, and `enqueue2Idempotent.matched` is `true`.
- **Confirm persistence.** Inspect `delivery-outbox.json`: `readbackGet.status` is `200`, `queueJsonPersisted` is `true`, and `queueRecordCount >= 1`.

## Gotchas

- Local enqueue marks the item `queued` in the durable outbox, not delivered to a remote device.
- Keep proof artifacts outside `/tmp/zterm-verify-<id>` so cleanup deletes `deliveries/queue.json` inside scratch while preserving `delivery-outbox.json`.
