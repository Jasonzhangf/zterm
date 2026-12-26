# File Hub transfer raw HTTP binary streaming on Mac

Date: 2026-12-25
Status: Accepted

## Context

`mac-remote-file-hub-client.ts` still used the WebSocket base64 chunk protocol for
File Hub uploads and downloads, and the local-file paths read the whole file into
memory as base64 or merged base64 download chunks. Wave 10 added shared raw HTTP
binary streaming helpers (`streamFileUploadOverHttp`, `streamFileDownloadOverHttp`)
for the Mac file browser; the Hub path now reuses the same direct-to-daemon HTTP
data plane.

## Decision

1. Hub delete/upload/download keep the existing daemon wire contract. The Mac Hub
   client first tries direct daemon raw HTTP endpoints (`/api/v1/remote-transfer`
   upload, `/api/v1/files/download` download) derived from the storage host's
   bridge origin and token, and falls back to the existing WebSocket base64 chunk
   protocol when HTTP is unavailable or fails.
2. Local file download uses `openWriteFile` / `appendWriteFile` / `closeWriteFile`
   to stream network chunks straight to disk, aborting partial files on failure
   before falling back. Local file upload uses `statFile` + `readFileChunk` to feed
   HTTP upload chunks without loading the file or a base64 string into memory;
   browser `File` uploads slice raw `ArrayBuffer` chunks directly.
3. A new IO-only IPC method `zterm:fs:stat-file` exposes file size to the uploader.
4. The Hub manifest update remains owned by the existing manifest helpers; HTTP
   uploads register the manifest entry through `registerRemoteHubItem`.

The policy/ownership boundary stays unchanged: daemon owns HTTP endpoints and
stored files, Mac client owns local file IO and manifests, shared
`file-transfer-http-stream.ts` owns the HTTP streaming state machine.