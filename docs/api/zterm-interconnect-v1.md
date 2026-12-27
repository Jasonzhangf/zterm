# ZTerm Interconnect Public API (v1)

ZTerm exposes its Account Center, Relay Directory, and local `zterm-daemon` as a standard multi-app interconnect platform (`HTTP + SSE`, no `zterm` CLI subprocess required). External applications such as `humanagent-rs` (`appId: "humanagent"`) share one ZTerm account, device directory, and transport layer alongside ZTerm (`appId: "zterm"`).

## 1. Local Daemon Discovery (`~/.zterm/daemon-runtime.json`)

When `zterm-daemon` starts, it atomically writes `~/.zterm/daemon-runtime.json` with mode `0600` (overridable via `ZTERM_DAEMON_RUNTIME_PATH`):

```json
{
  "baseUrl": "http://127.0.0.1:3333",
  "wsUrl": "ws://127.0.0.1:3333",
  "localToken": "<bearer-token>",
  "deviceId": "mac-studio",
  "daemonHostId": "mac-studio",
  "protocolVersion": 1,
  "pid": 12345,
  "updatedAt": "2026-12-04T12:00:00.000Z"
}
```

All `/v1/*` requests require `Authorization: Bearer <localToken>` (or `?token=<localToken>` for SSE clients that cannot set headers).

## 2. Cloud Account Center REST API

- `POST /api/auth/login`
  - Request: `{ "username": "jason", "password": "...", "appId": "humanagent", "clientName": "humanagent-rs" }`
  - Response: `{ "ok": true, "accessToken": "...", "refreshToken": "...", "expiresAt": "...", "user": { "id", "username" }, "ws": { ... }, "turn": { ... }, "directory": { ... } }`
- `POST /api/auth/refresh`
  - Request: `{ "refreshToken": "..." }`
  - Response: Rotates and returns fresh `{ "ok": true, "accessToken", "refreshToken", "expiresAt", "user", "ws", "turn", "directory" }`.
- `POST /api/auth/logout` (Bearer auth)
- `GET /api/auth/me` (Bearer auth)
- `GET /api/directory?appId=<appId>` (Bearer auth)
  - Returns `schemaVersion: 1` `RelayAccountDirectory`, optionally filtered to devices with matching `daemon.apps[]` entries.

## 3. Local Daemon `/v1/*` HTTP + SSE Endpoints

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/v1/health` | `GET` | Daemon liveness, `deviceId`, `daemonHostId`, online `appsCount`, `loggedIn`. |
| `/v1/auth/status` | `GET` | Shared local login state (`loggedIn`, `user`, `relayBaseUrl`, `relayConnected`, `expiresAt`). Never exposes password. |
| `/v1/auth/login` | `POST` | Log in via Relay Account Center and share session across all apps on this machine. |
| `/v1/auth/logout` | `POST` | Revoke Relay token and clear shared local login state. |
| `/v1/apps/register` | `POST` | Register an app instance (`appId`, `instanceId`, `version`, `protocolVersion`, `status`, `capabilities`, `metadata`, `leaseTtlMs`). |
| `/v1/apps/heartbeat` | `POST` | Renew app lease and update `status` / `metadata`. Unrenewed leases transition to `offline`. |
| `/v1/apps/{appId}/{instanceId}` | `DELETE` | Unregister an app instance. |
| `/v1/directory?appId=<id>` | `GET` | Discover machines and registered app instances across the account (filtered by `appId`). |
| `/v1/messages/send` | `POST` | Send a cross-machine message envelope (`sourceAppId`, `targetAppId`, `topic`, `contentType`, `body`, `correlationId`, `deliveryMode`, `ttlMs`). |
| `/v1/messages/stream?appId=<id>` | `GET` (SSE) | Strictly isolated per-`appId` inbound stream. Replays unconsumed durable messages on connect/reconnect and emits `message`, `delivery_status`, `ttl_expired`, `auth_required`, `link_state`. |
| `/v1/messages/{messageId}/ack` | `POST` | Acknowledge receipt of an inbound message. |
| `/v1/messages/{messageId}/consume` | `POST` | Mark an inbound message consumed (prevents replay on reconnect). |
| `/v1/messages/{messageId}/status` | `GET` | Inspect exact delivery state of an outbound or inbound message. |
| `/v1/file-hub/config` | `GET` / `PUT` | Read or update shared File Hub storage configuration (synced with account Relay `/api/file-hub/config` when logged in). |
| `/v1/file-hub/items` | `GET` | List active File Hub items (merges `hub-manifest.json` with untracked files in `share/`; supports `targetAppId`, `sourceAppId`, `device`, `includeExpired`, `localOnly`). |
| `/v1/file-hub/items` | `POST` | Upload a file via raw binary stream (single or chunked with `uploadId`/`offset`/`totalBytes`/`isFinal`), JSON `{ filePath, ... }`, or JSON `{ contentBase64, fileName, ... }`. Emits SSE `file_hub_item` locally and notifies remote peers via `file_hub.item_available`. |
| `/v1/file-hub/items/{itemId}` | `GET` / `DELETE` | Inspect item metadata or delete item + stored file (`DELETE` emits SSE `file_hub_item_removed`). |
| `/v1/file-hub/items/{itemId}/content` | `GET` / `HEAD` | Stream file bytes with HTTP `Range` (`206 Partial Content`), `X-File-Hub-Item-Id`, and `X-File-Hub-Sha256`. |
| `/v1/file-hub/items/{itemId}/pull` | `POST` | Pull item to local disk (`{ outDir?, outPath?, verifySha256? }`), atomically writing after optional SHA-256 verification. |
| `/v1/capabilities` | `GET` | Machine-readable catalog of all daemon infrastructure capabilities and endpoints. |
| `/v1/terminal/sessions` | `GET` / `POST` | List or create local tmux/PTY terminal sessions (`sessionName`, `cwd`, `ttlMs`). |
| `/v1/terminal/sessions/{name}` | `DELETE` | Close/delete a terminal session. |
| `/v1/terminal/sessions/{name}/input` | `POST` | Send text/input (`{ "data": "..." }`) into a terminal session. |
| `/v1/terminal/exec` | `POST` | Execute a non-interactive shell command (`command`, `cwd`, `timeoutMs`) and return `{ ok, exitCode, stdout, stderr, timedOut }`. |
| `/v1/hub/items` | `GET` / `POST` | List or publish files in T2S shared File Hub (`zterm-hub/hub-manifest.json`). |
| `/v1/hub/items/{itemId}` | `DELETE` | Remove an item from File Hub and its manifest. |
| `/v1/clipboard` | `GET` | Query `scope=local|shared` clipboard history with `filter=mixed-chronological|text-only|images-only`. |
| `/v1/clipboard/share` | `POST` | Publish a text or PNG image entry to shared clipboard (`shared-clipboard.json`). |
| `/v1/phrases` | `GET` / `POST` | List or upsert reusable quick phrases (`quick-phrases.json`). `GET` hides soft-deleted tombstones; `POST` accepts `shortcutCode` and stamps `updatedAtMs`. |
| `/v1/phrases/{phraseId}` | `DELETE` | Soft-delete a quick phrase (writes a LWW tombstone instead of dropping the record). |
| `/v1/quick-phrases` | `GET` / `PUT` | Cross-device quick-phrase sync (LWW by `phraseId` + `updatedAtMs`, tombstone-safe). `PUT` accepts a bare `QuickPhraseItem[]` or `{ "phrases": [...] }`, merges into `quick-phrases.json`, and emits SSE `quick_phrases_updated`. |

## 4. Delivery & Offline Semantics

| Status | Meaning | `fail_fast` | `durable_queue` |
| --- | --- | --- | --- |
| `delivered` | Target daemon online and `targetAppId` online; persisted in target inbox. | Returns immediately. | Returns immediately. |
| `target_app_offline` | Target daemon online, but no online `targetAppId` registered. | Returns immediately (`queued: false`). | Persists in peer durable inbox (`queued: true`); auto-delivers when `targetAppId` registers online. |
| `peer_unreachable` | Target machine offline or all routes unreachable. | Returns immediately (`queued: false`). | Persists in local durable outbox (`queued: true`); auto-retries with the same `messageId` when peer recovers. |
| `resultUnknown` | Link dropped while awaiting ACK. | Preserves `messageId` for `/status` or idempotent retry. | Preserves `messageId` and retries idempotently. |
| `ttl_expired` | Exceeded `ttlMs` before delivery. | N/A | Drops from outbox and emits SSE `event: ttl_expired` to `sourceAppId`. |
| `auth_invalid` | Access token rejected. | Attempts `refreshToken`; emits SSE `event: auth_required` on failure. | Attempts `refreshToken`; emits SSE `event: auth_required` on failure. |

## 5. End-to-End `curl` Walkthrough

```bash
# 1. Read local daemon discovery file
RUNTIME=~/.zterm/daemon-runtime.json
BASE_URL=$(jq -r .baseUrl "$RUNTIME")
TOKEN=$(jq -r .localToken "$RUNTIME")

# 2. Check health & login state
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/health"
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/auth/status"

# 3. Log in once for all local apps
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"username":"jason","password":"<password>","appId":"humanagent"}' \
  "$BASE_URL/v1/auth/login"

# 4. Register appId="humanagent" with 60s lease
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"appId":"humanagent","instanceId":"ha-1","version":"0.1.0","protocolVersion":1,"capabilities":["ticket.v1","comm.v1"],"leaseTtlMs":60000}' \
  "$BASE_URL/v1/apps/register"

# 5. Discover remote machines running humanagent
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/directory?appId=humanagent"

# 6. Subscribe to strictly isolated inbound SSE stream
curl -N -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/messages/stream?appId=humanagent"

# 7. Send cross-machine JSON envelope
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "targetDeviceId": "peer-device-id",
    "envelope": {
      "sourceAppId": "humanagent",
      "targetAppId": "humanagent",
      "topic": "ticket.create",
      "contentType": "application/json",
      "body": { "ticketId": "T-100", "title": "sync workspace" },
      "correlationId": "corr-100",
      "deliveryMode": "durable_queue",
      "ttlMs": 60000
    }
  }' \
  "$BASE_URL/v1/messages/send"

# 8. Ack, consume, and query status
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/messages/<messageId>/ack"
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/messages/<messageId>/consume"
curl -fsS -X GET -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/messages/<messageId>/status"

# 9. File Hub public API (send, list, download with Range, pull, delete)
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/file-hub/config"

# Binary stream upload (also supports chunked uploadId/offset/totalBytes/isFinal)
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" \
  --data-binary @./artifact.tar.gz \
  "$BASE_URL/v1/file-hub/items?fileName=artifact.tar.gz&sourceAppId=humanagent&targetAppId=humanagent&targetDevices=all&message=release"

# JSON local filePath upload (zero extra memory copy)
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"filePath":"/path/to/report.pdf","sourceAppId":"humanagent","targetDevices":["macbookair"],"message":"review"}' \
  "$BASE_URL/v1/file-hub/items"

# List, Range download, pull to disk, and delete
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/file-hub/items"
curl -fsS -H "Authorization: Bearer $TOKEN" -H "Range: bytes=0-1023" "$BASE_URL/v1/file-hub/items/<itemId>/content" -o part.bin
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"outDir":"~/Downloads/zterm","verifySha256":true}' \
  "$BASE_URL/v1/file-hub/items/<itemId>/pull"
curl -fsS -X DELETE -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/file-hub/items/<itemId>"

# 10. Discover capabilities, execute command, publish to File Hub, and query clipboard/phrases
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/capabilities"
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"command":"uname -a","timeoutMs":5000}' "$BASE_URL/v1/terminal/exec"
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/hub/items"
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/clipboard?scope=local&filter=text-only"
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/phrases"
```

## 6. File Hub SSE Events

Apps subscribed to `GET /v1/messages/stream?appId=<id>` receive:

- `event: file_hub_item`: emitted locally on publish and on remote peers via `file_hub.item_available` (`{ item, downloadPath, pullPath, updatedAt }`).
- `event: file_hub_item_removed`: emitted on local deletion (`{ removedId, fileName, updatedAt }`).

## 7. EVO-audio-input Voice Node & Same-Account Push Topics

`evo-audio-input` is a first-class app on the same interconnects; nothing in
`/v1/apps/register` or `/v1/directory` needs a special whitelist.

1. **Register the Mac Studio voice node** (appId `evo-audio-input`):

```bash
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"appId":"evo-audio-input","instanceId":"evo-mac-studio","version":"0.1.0","protocolVersion":1,"status":"online","capabilities":["asr.offload.v1","asr.frames.opus","lexicon.sync.v1","quick-phrases.sync.v1"],"leaseTtlMs":60000}' \
  "$BASE_URL/v1/apps/register"

# Any signed-in phone discovers it from the same account directory
curl -fsS -H "Authorization: Bearer $TOKEN" "$BASE_URL/v1/directory?appId=evo-audio-input"
```

2. **Stream Opus audio frames (`fail_fast` passthrough)**: send envelopes on
   topic `evo.asr.stream` with `deliveryMode: "fail_fast"` so an offline node
   fails immediately instead of queueing stale audio. Frames ≤ 30 KiB (≈ 40 ms
   Opus chunks) fit the existing 1 MiB `/v1/messages/send` body budget.

```bash
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"targetDeviceId":"<mac-studio-device-id>","envelope":{"sourceAppId":"zterm-android","targetAppId":"evo-audio-input","topic":"evo.asr.stream","contentType":"application/octet-stream","body":{"encoding":"opus","seq":1,"data":"<base64>"},"deliveryMode":"fail_fast","ttlMs":5000}}' \
  "$BASE_URL/v1/messages/send"
```

3. **Same-account device push topics**. The relay account API exposes
   `GET /api/quick-phrases` / `PUT /api/quick-phrases` (same LWW payload as the
   daemon endpoint) and `POST /api/app/topic-push` (`{ "topic", "body" }`,
   bearer-strict) which fans out `{ type: "app-topic-push", payload: { topic,
   body, sentAtMs } }` to every connected device stream of the account. Only
   these topics are accepted:

   | Topic | Publisher | Payload |
   | --- | --- | --- |
   | `zterm.quick-phrases.push` | Relay `PUT /api/quick-phrases` (automatic) | `{ phrases: QuickPhraseItem[] }` |
   | `zterm.clipboard.push` | Daemon / peers via `POST /api/app/topic-push` | `{ items: ClipboardHistoryItem[] }` |
   | `evo.lexicon.delta` | EVO node via `POST /api/app/topic-push` | `{ term, pinyin, score }` |

   Android (`traversal-relay-client.ts`) exposes `subscribeAppTopicPush()` and
   `getLatestAppTopicPush()`; `ClipboardHubDrawer` applies pushes directly and
   no longer polls `/v1/clipboard-hub/items` every 3 seconds.

## 8. Desktop Gateway 语音文本注入与 ZTerm 改字回传

### 8.1 `desktop.injectVoiceInput`（Mac Electron Desktop Gateway）

- 命令：`desktop.injectVoiceInput`（`MAC_DESKTOP_GATEWAY_COMMAND_TABLE`、`packages/desktop-gateway` 的 `DesktopPlatformCommand` / `DesktopCommandResult` 均已声明）。
- 请求参数：`{ sessionName: string; text: string; phase?: "draft" | "final"; final?: boolean; sessionId?: string; targetPaneId?: string }`（`sessionName` 与 `text` 必填；`targetPaneId` 非空时注入目标为 `sessionName:targetPaneId`）。
- 行为：通过 `sendInputToSession`（tmux）先发送 `C-u`（`\x15`）清除行内上一次草稿/终稿，再写入字面量 `text`；**不自动发送回车**，由用户核对/微调后手动提交。`phase: "draft"` 与 `"final"` 走同一注入通道（草稿以最新一次覆盖前一次）。
- 返回：`{ ok: true, sessionName, phase, final, sessionId?, textLength, injectedAtMs }`。

### 8.2 改字回传 EVO 词库（Android 终端提交钩子）

- 模块：`android/src/lib/evo-reinforce-client.ts`。
- 语音终稿上屏（sessionId 形如 `evo-s-...`）后调用 `rememberVoiceCommit(sessionId, evoSessionId, committedText)` 记录基线；终端命令栏提交（`handleSendSessionDraft`）时 `maybePostReinforceDiff` 消费该记录，若提交文本与基线不同，异步 `POST http://127.0.0.1:18960/v1/reinforce/diff`，载荷 `{ session_id, committed_text, edited_text }`（地址与路径取 `@zterm/shared` 常量 `EVO_NODE_DEFAULT_BASE_URL` / `EVO_NODE_REINFORCE_DIFF_PATH`），失败静默不阻塞终端输入。
