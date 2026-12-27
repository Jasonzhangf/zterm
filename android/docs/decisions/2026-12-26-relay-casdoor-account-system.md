# ZTerm Relay Account System (Casdoor + SQLite)

Date: 2026-12-26
Status: Proposed / Implementation in progress (`relay-casdoor-account-20261226`)

## Ubiquitous Language

All design, implementation, and operational runbooks for this system use the canonical repository vocabulary:

- `Control Plane / Data Plane Separation`（控制面与数据面分离）: Casdoor handles identity, OAuth2/OIDC tokens, invitation-code signup, email verification, and admin UI; Relay handles device presence, WS signaling, ephemeral TURN credentials, and operational metadata. Terminal rows, video frames, and file chunks never pass through Casdoor.
- `Non-Replayable Credential & Domain Isolation`（防重放鉴权与凭据域隔离）: Relay RS256/ES256 access tokens, refresh tokens, webhook secrets (`X-ZTerm-Webhook-Secret`), coturn HMAC-SHA1 ephemeral credentials (`ZTERM_TURN_SHARED_SECRET`), and daemon `authToken` remain strictly separated across trust domains.
- `Single-Writer Authority & CQRS Projection`（单写者权威真源与读投影分离）: Casdoor SQLite (`casdoor.db`) is the single writer for identity truth (users, orgs, apps, invitations, certs, webhooks). Relay SQLite (`relay.db`, WAL mode) is the single writer for operational truth (user mappings/quotas, devices, 1-hop aliases, machines, CLI slots, synced layouts, File Hub configs, network policies, audit logs). Clients and `/relay/console` consume immutable snapshots over HTTP and `/ws/devices`.
- `Level-Based Reconciliation`（电平触发调谐 / 期望状态收敛）: Device metadata, quota status, and revocation state reconcile from authoritative snapshots (`relay.db` + JWKS + Webhook revocation cache). Legacy device IDs converge to canonical devices through 1-hop alias resolution instead of wiping history.
- `Lease & Fencing Token`（租约与栅栏令牌）: Ephemeral coturn credentials expire after `7200s` (2 hours). Revoked users receive a monotonic `revokedAfter` epoch gate rejecting stale JWTs (`iat <= revokedAfter`) and terminating active WebSockets immediately (close code `4010` for deletion / revocation).
- `Single PDP / PEP Separation`（策略决策点与策略执行点分离）: Declarative lookup tables and pure modules decide token verification, role mapping, webhook event classification, and device quota admission; HTTP/WS handlers act as dumb PEPs.
- `Transactional Outbox & Idempotent Consumer`（事务性发件箱与幂等消费）: `bootstrap-casdoor.mjs`, `migrate-store-to-sqlite.ts`, and `mergeDevices` execute idempotently inside atomic SQLite transactions (`BEGIN IMMEDIATE ... COMMIT` / `ROLLBACK`) or get-then-add/update REST calls.
- `Protocol Schema Evolution & Capability Negotiation`（异构版本共存与能力协商）: `ZTERM_AUTH_MODE=casdoor|local` preserves clean cutover and emergency rollback while Relay exposes BFF compatibility endpoints (`/api/auth/login`, `/api/auth/refresh`, `/api/auth/me`, `/api/auth/logout`) alongside browser OIDC PKCE (`/api/auth/oidc/exchange`).

## Context & Constraints (`claw`)

Target host: `claw` (`159.75.134.56`)
- OS: Ubuntu 24.04 (Linux `x86_64`)
- Memory: `1.9 GiB` RAM
- Runtime: Node `v22.22.0` (built-in `node:sqlite` `DatabaseSync`, zero native C++ addons)
- Existing services: `nginx`, `coturn`, `zterm-traversal-relay.service` (`127.0.0.1:19090`, public base path `/relay`)
- Hard constraints: **NO Docker** and **NO PostgreSQL**. Both Casdoor and Relay must run natively as lightweight systemd services backed by SQLite.

Legacy weaknesses resolved by this decision:
1. Plaintext JSON file store (`store.json`) plus 4 separate sidecar files (`cli-slot-config.json`, `synced-layouts.json`, `file-hub-config.json`, `network-policy.json`) lack transactions, foreign keys, audit logs, and device aliasing.
2. No invitation-code signup, email verification, admin UI, per-user device quota, or real-time revocation.
3. Duplicate production identity (`jason` and `2094423@qq.com`) and 4 leftover smoke accounts (`zterm-relay-smoke`, `claw-smoke-1777999225`, `claw-smoke2-1777999253`, `jason-1777998759`).
4. Static long-lived `coturn` credentials (`lt-cred-mech` + `user=`) shared across users and devices.
5. No browser console for users to inspect quota, rename/note/delete devices, or merge duplicate device records.

## Architectural Decisions

### 1. Casdoor + SQLite Deployment (`https://auth.codewhisper.cc`)

- Deploy native Casdoor binary (pinned release `v4.38.0` by default in `install-casdoor-claw.sh`; asset `casdoor_Linux_x86_64.tar.gz`) under `/opt/casdoor/` with `web/build/` static assets preserved in place.
- Dedicated unprivileged system user `casdoor`, directories `/opt/casdoor`, `/etc/casdoor` (`0700`), `/var/lib/casdoor` (`0700`).
- `/etc/casdoor/app.conf` (symlinked from `/opt/casdoor/conf/app.conf` so Beego resolves config and `web/build/` from `WorkingDirectory=/opt/casdoor`):
  - `appname = casdoor`
  - `httpport = 8000` (loopback proxied by nginx; never expose port 8000 directly)
  - `runmode = prod`
  - `copyrequestbody = true`
  - `driverName = sqlite`
  - `dataSourceName = file:/var/lib/casdoor/casdoor.db?cache=shared&_busy_timeout=5000`
  - `dbName = casdoor`
  - `origin = https://auth.codewhisper.cc`
  - `enableGzip = true`
  - `quota = {"organization": -1, "user": -1, "application": -1, "provider": -1}`
- systemd resource bounds in `/etc/systemd/system/casdoor.service`: `MemoryHigh=192M`, `MemoryMax=256M`, `Restart=always`, `RestartSec=3`, keeping ample headroom for `zterm-traversal-relay`, `coturn`, `nginx`, and OS page cache on 1.9 GiB RAM.
- Public ingress via `nginx` (`scripts/relay-casdoor/nginx-auth-codewhisper.conf`): `https://auth.codewhisper.cc` -> `http://127.0.0.1:8000` with ACME challenge webroot, TLS 1.2/1.3, WebSocket upgrade headers, and security headers.
- Bootstrapped idempotently via `scripts/relay-casdoor/bootstrap-casdoor.mjs`:
  - Organization `zterm` (`displayName: ZTerm`, `language: zh`)
  - Application `zterm-relay`: `enablePassword=true`, `enableSignUp=true`, `grantTypes=["authorization_code","password","refresh_token"]`, `redirectUris=["https://relay.codewhisper.cc/relay/console","https://claw.codewhisper.cc:18443/relay/console","http://127.0.0.1:19090/relay/console"]`, `signupItems` requiring `Username`, `Password`, `Email`, and `Invitation code` (`visible: true, required: true` for all four)
  - Webhook `zterm-relay-revocation` -> `http://127.0.0.1:19090/relay/api/internal/casdoor-webhook` (events: `update-user`, `delete-user`, `logout`; header `X-ZTerm-Webhook-Secret`)
  - Super-admin user `jason` in org `zterm` (`email: 2094423@qq.com`, `isAdmin: true`, `displayName: Jason`, `emailVerified: true`)
- First-login security rule: the fresh Casdoor default `built-in/admin` password (`123`) MUST be rotated immediately after bootstrap. All secrets reside solely in `/etc/zterm-relay/casdoor.env` and `/etc/zterm-relay/server.env` (`0600`) and are never committed or logged.

### 2. Relay BFF Compatibility Layer

Module: `android/src/traversal-relay/casdoor-auth.ts` (zero external npm dependencies; uses `node:crypto` + global `fetch`).

- Mode switch: `ZTERM_AUTH_MODE=casdoor|local` (defaults to `casdoor` when `ZTERM_CASDOOR_ENDPOINT` is configured, else `local`).
- JWKS verification: fetches `${ZTERM_CASDOOR_ENDPOINT}/.well-known/jwks`, caches for `ZTERM_CASDOOR_JWKS_TTL_MS` (default `300_000 ms`), auto-refreshes once on unknown `kid` with a `10 s` cooldown to prevent unknown-`kid` DoS. Supports `RS256` and `ES256`, strictly validates numeric `exp` (30 s clock skew tolerance) and optional `nbf`, and rejects `isForbidden === true` or `isDeleted === true`.
- Role mapping: declarative only (`claims.isAdmin === true || hasAdminRole(claims.roles)` -> `'admin'`, else `'user'`). Never escalates privileges by hardcoded username checks.
- Endpoints preserved/added on Relay:
  - `POST /api/auth/login`: proxies OAuth2 `grant_type=password` to Casdoor so existing CLI/Android/Mac/Windows password clients keep working with zero wire changes.
  - `POST /api/auth/refresh`: proxies OAuth2 `grant_type=refresh_token`.
  - `POST /api/auth/oidc/exchange`: exchanges browser PKCE (`authorization_code` + `code_verifier` + `redirect_uri`) for Relay session payload (`accessToken`, `refreshToken`, `user`, `turn`, `ws`).
  - `GET /api/auth/me`: returns verified identity, quota snapshot, live ephemeral TURN credentials, and WS endpoints.
  - `POST /api/auth/logout`: revokes the current token in memory (`markTokenRevoked`).
  - `POST /relay/api/internal/casdoor-webhook`: verifies `X-ZTerm-Webhook-Secret` (or `Authorization: Bearer`) via constant-time `timingSafeEqual` and updates in-memory revocation state.
- Packaging note: `android/scripts/prepare-relay-server-npm-package.mjs` currently bundles with `target: 'node20'`; when wiring `sqlite-store.ts` into the release bundle, target `node22` and mark `node:sqlite` as external in esbuild.

### 3. Operational Store Schema (`node:sqlite`, WAL)

Module: `android/src/traversal-relay/sqlite-store.ts` using Node 22 built-in `import { DatabaseSync } from 'node:sqlite'`.

Pragmas executed on open:
```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

Tables in `/var/lib/zterm-traversal-relay/relay.db`:
- `user_mappings (user_id PK, casdoor_sub UNIQUE, username, email, role, max_devices, disabled, created_at, updated_at)`
- `devices (user_id, device_id, device_name, alias, note, platform, app_version, created_at, updated_at, last_seen_at, client_connected, client_last_seen_at, daemon_connected, daemon_last_seen_at, daemon_host_id, daemon_version, daemon_directory_published_at, daemon_endpoints_json, daemon_sessions_json, daemon_apps_json, PK(user_id, device_id))`
- `device_aliases (user_id, alias_device_id, target_device_id, absorbed_host_id, created_at, PK(user_id, alias_device_id))`
- `machines (machine_id PK, owner_account_id, device_id, display_name, status, device_token_hash UNIQUE, created_at, updated_at)`
- `cli_slots (user_id PK, payload_json, updated_at)`
- `synced_layouts (user_id, layout_id, payload_json, updated_at, PK(user_id, layout_id))`
- `file_hub_configs (user_id PK, payload_json, updated_at)`
- `network_policies (user_id PK, payload_json, updated_at)`
- `audit_logs (id PK AUTOINCREMENT, actor_user_id, actor_username, action, target_user_id, target_device_id, detail_json, created_at)`

Replaces `store.json`, `cli-slot-config.json`, `synced-layouts.json`, `file-hub-config.json`, and `network-policy.json` as the single operational writer.

### 4. Account Migration & Hard Token Cutover

Module: `android/src/traversal-relay/migrate-store-to-sqlite.ts`.

- Merges duplicate production accounts:
  - Primary admin: `jason` (`user_id = ae7e940de3b8ce64897244ea34215220`, `role = 'admin'`, `email = '2094423@qq.com'`).
  - Absorbs non-duplicate devices (safely resolving ID conflicts), machines, `cli_slots`, `synced_layouts`, `file_hub_configs`, and `network_policies` from `2094423@qq.com`.
- Drops smoke/test accounts:
  - `zterm-relay-smoke`
  - `claw-smoke-1777999225`
  - `claw-smoke2-1777999253`
  - `jason-1777998759`
  - Writes non-secret metadata and row counts to `<backupDir>/dropped-accounts.json` before dropping. Never logs passwords or tokens.
- Hard token cutover: legacy opaque bearer/refresh tokens from `store.json` are NOT migrated into `relay.db`. After cutover, all clients re-authenticate once through Casdoor-backed `/api/auth/login` or `/relay/console` OIDC PKCE.

### 5. Device Quota (5 Devices) & Ephemeral Coturn Credentials (2h HMAC)

- Device quota:
  - Admins (`role === 'admin'`): `unlimited: true`, `limit: null`.
  - Standard users: `max_devices ?? ZTERM_DEVICE_QUOTA_DEFAULT` (default `5`).
  - Checked transactionally after 1-hop alias resolution only when registering a *new* `(user_id, canonical_device_id)` row.
  - Exceeding quota throws `DeviceQuotaExceededError` (`code: 'DEVICE_QUOTA_EXCEEDED'`, HTTP `403`, payload includes `used` and `limit`).
- Dynamic TURN credentials (`android/src/traversal-relay/turn-credentials.ts`):
  - `coturn` switches from static `lt-cred-mech` + `user=` to `use-auth-secret` + `static-auth-secret=<32-byte hex>`.
  - `ZTERM_TURN_TTL_SECONDS=7200` (2 hours).
  - `expiresAtUnix = floor(nowSec) + ttlSeconds`
  - `username = "${expiresAtUnix}:${sanitizedUserId}"`
  - `credential = base64(HMAC-SHA1(ZTERM_TURN_SHARED_SECRET, username))`
  - Issued fresh on login, OIDC exchange, refresh, and `/api/auth/me`. Falls back to static only when `ZTERM_TURN_SHARED_SECRET` is unset (never in production Casdoor mode).

### 6. Device Edit, Delete, Merge Semantics & 1-Hop Alias Resolution

- `resolveCanonicalDeviceId(userId, rawDeviceId)`: performs a single-hop lookup in `device_aliases`; returns `target_device_id` if present, else `rawDeviceId`.
- `updateDeviceMeta({ userId, deviceId, deviceName?, alias?, note? })`: updates display metadata without touching presence, endpoints, or sessions.
- `deleteDevice({ userId, deviceId })`: deletes the device row, removes aliases pointing to or from it, detaches referencing entries inside `cli_slots` while keeping remaining slots intact, and signals active WebSockets to disconnect with close code `4010`.
- `mergeDevices({ userId, targetDeviceId, sourceDeviceIds })`: atomic SQLite transaction (`BEGIN IMMEDIATE ... COMMIT` / `ROLLBACK`):
  1. Verifies target and all sources exist under `userId` and are distinct from target.
  2. Flattens any existing chained aliases (`old -> source` becomes `old -> target`) and inserts `source -> target` recording `absorbed_host_id` so alias lookups stay strictly 1-hop.
  3. Merges missing `daemonHostId`, `daemonVersion`, `daemonEndpoints`, `daemonSessions`, and `daemonApps` into target, preferring the freshest `last_seen_at`.
  4. Rewrites `cli_slots` bindings referencing `sourceDeviceIds` to `targetDeviceId` (updating `daemonHostId` when newer).
  5. Updates `machines.device_id` from source to target.
  6. Deletes source rows from `devices` and appends an audit log entry.
  - Future reconnects carrying an absorbed `deviceId` transparently resolve to `targetDeviceId` without consuming extra quota.

### 7. Real-Time Revocation via Webhook

- Casdoor posts `update-user`, `delete-user`, and `logout` events to `http://127.0.0.1:19090/relay/api/internal/casdoor-webhook` (loopback only; never needs public exposure).
- Relay authenticates `X-ZTerm-Webhook-Secret` (or `Authorization: Bearer`) with `timingSafeEqual`.
- In-memory revocation cache (zero disk writes):
  - `markUserDisabled(userKey, disabled)`
  - `markUserRevokedAfter(userKey, epochSec)` (rejects tokens where `iat <= epochSec`)
  - `markTokenRevoked(tokenOrJti, expSec)` (lazily pruned after expiry)
- Matching active WebSockets are disconnected immediately upon `disable`, `delete`, or `logout`.

### 8. `/relay/console` Web UI

- Single-file offline-ready dark-mode SPA (`android/src/traversal-relay/console-page.ts`, zero external CDN dependencies).
- Browser OIDC PKCE (`S256` via Web Crypto `crypto.subtle.digest`, `sessionStorage` for `code_verifier`, `state`, and tokens, automatic `history.replaceState` cleanup of `?code=&state=`), plus collapsible password fallback (`/api/auth/login`) and invitation-code signup button (`${casdoorEndpoint}/signup/${casdoorOrg}`).
- All untrusted user/device/note values rendered via `textContent` or HTML escaping (zero raw `innerHTML` XSS).
- Tab 1 (`我的设备`): quota bar (`used / limit` or `不限`), live `/ws/devices` updates, edit modal (`PATCH /api/devices/:deviceId`), delete modal warning about WS close `4010` (`DELETE /api/devices/:deviceId`), multi-select merge modal explaining 1-hop alias & CLI slot absorption (`POST /api/devices/merge`).
- Tab 2 (`管理运营`, rendered only when `user.role === 'admin'`): link to Casdoor Admin (`https://auth.codewhisper.cc`), global users (`GET /api/admin/users`, `PATCH /api/admin/users/:userId/quota`, `POST /api/admin/users/:userId/kick`), global devices (`GET /api/admin/devices`), and audit logs (`GET /api/admin/audit-logs`).
- `auth-page.ts` exports `buildCasdoorRedirectPage` for `/relay/login` redirect while preserving `buildAuthPage` for local-mode fallback.

## Deployment Artifacts

| File | Purpose |
| --- | --- |
| `scripts/relay-casdoor/install-casdoor-claw.sh` | Idempotent Casdoor binary, `/etc/casdoor/app.conf`, and bounded `casdoor.service` installer (supports `--dry-run`, `--tarball`, `--version`, `--force`) |
| `scripts/relay-casdoor/nginx-auth-codewhisper.conf` | nginx TLS vhost for `auth.codewhisper.cc` + commented `/relay/login` redirect snippet for `relay-codewhisper-443.conf` |
| `scripts/relay-casdoor/bootstrap-casdoor.mjs` | Zero-dep Node 22 idempotent bootstrap for org `zterm`, app `zterm-relay`, webhook, and admin `jason` |
| `scripts/relay-casdoor/cutover-claw.sh` | Read-only preflight by default; hard cutover gated strictly by `--confirm-hard-cutover` |

## Stage 2a / 2b Cutover & Rollback Runbook

### Stage 2a — Shadow Deploy Casdoor (Zero Impact on Production Relay)

1. Point DNS `A` record `auth.codewhisper.cc` -> `159.75.134.56`.
2. Copy `scripts/relay-casdoor/` to `claw` and run dry-run first:
   ```bash
   sudo ./install-casdoor-claw.sh --dry-run
   sudo ./install-casdoor-claw.sh --version v4.38.0
   ```
   Confirm `systemctl is-active casdoor` and `curl -sf http://127.0.0.1:8000/api/health`. Confirm `zterm-traversal-relay`, `nginx`, and `coturn` remain untouched.
3. Install nginx vhost and issue TLS cert via certbot (ACME webroot `/var/www/certbot`):
   ```bash
   sudo cp nginx-auth-codewhisper.conf /etc/nginx/sites-available/auth-codewhisper.conf
   sudo ln -sf /etc/nginx/sites-available/auth-codewhisper.conf /etc/nginx/sites-enabled/auth-codewhisper.conf
   sudo nginx -t && sudo systemctl reload nginx
   ```
   Verify `https://auth.codewhisper.cc/.well-known/jwks` returns valid JWKS JSON.
4. Populate `/etc/zterm-relay/casdoor.env` (`chmod 600`) with `CASDOOR_ADMIN_USER`, `CASDOOR_ADMIN_PASSWORD`, `ZTERM_RELAY_CLIENT_ID`, `ZTERM_RELAY_CLIENT_SECRET`, `ZTERM_CASDOOR_WEBHOOK_SECRET`, and `ZTERM_JASON_PASSWORD`.
5. Run bootstrap (preview first with `--dry-run`):
   ```bash
   set -a; source /etc/zterm-relay/casdoor.env; set +a
   node ./bootstrap-casdoor.mjs --dry-run
   node ./bootstrap-casdoor.mjs
   ```
6. Rotate default `built-in/admin` password immediately inside `https://auth.codewhisper.cc`.

### Stage 2b — Hard Cutover Relay + SQLite + Ephemeral TURN

1. Upload staged `@jsonstudio/zterm-relay-server` tarball to `/opt/zterm-relay-staging/`.
2. Run read-only preflight (safe, makes zero modifications):
   ```bash
   sudo ./cutover-claw.sh
   ```
3. Confirm all preflight checks pass, then execute cutover during maintenance window:
   ```bash
   sudo ./cutover-claw.sh --confirm-hard-cutover
   ```
4. Verify live health, JWKS, `/relay/console`, Casdoor login as `jason`, 5-device quota, ephemeral 2h TURN credential issuance, and Webhook revocation kick.
5. Re-authenticate active clients once (legacy tokens are intentionally invalidated).

### Rollback Procedure

`cutover-claw.sh` creates `/var/backups/zterm-relay-cutover-<UTC timestamp>/` (`0700`) containing exact backups of `/var/lib/zterm-traversal-relay/`, `/etc/zterm-relay/`, and `/etc/turnserver.conf`. To roll back to legacy local mode:

```bash
BACKUP_DIR=/var/backups/zterm-relay-cutover-<timestamp>
sudo systemctl stop zterm-traversal-relay
sudo rm -rf /var/lib/zterm-traversal-relay /etc/zterm-relay
sudo cp -a "$BACKUP_DIR/zterm-traversal-relay" /var/lib/zterm-traversal-relay
sudo cp -a "$BACKUP_DIR/zterm-relay" /etc/zterm-relay
sudo cp -a "$BACKUP_DIR/turnserver.conf" /etc/turnserver.conf
sudo systemctl restart coturn zterm-traversal-relay
curl -sf http://127.0.0.1:19090/relay/health
```

Casdoor can remain running passively or be stopped independently (`sudo systemctl stop casdoor`) without affecting legacy Relay.
