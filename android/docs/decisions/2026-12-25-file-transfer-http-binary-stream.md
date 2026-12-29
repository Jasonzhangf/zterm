# Mac 文件传输 raw HTTP binary streaming 决策

日期：2026-12-25
状态：active

## 结论

Mac 文件浏览器中的大文件上传/下载在直连 daemon 可用时走 raw HTTP binary streaming，不再把
整文件或分片转成 base64 JSON：

- 共享编排 owner：`packages/shared/src/connection/file-transfer-http-stream.ts`
  - `streamFileUploadOverHttp`：按 `FILE_TRANSFER_HTTP_CHUNK_BYTES` 顺序读取原始字节，
    POST 到 `/api/v1/remote-transfer?mode=upload-file&offset=...&final=...`，支持 409 后经
    `/api/v1/remote-transfer/status` 从已持久化偏移恢复。
  - `streamFileDownloadOverHttp`：GET `/api/v1/files/download`，直接消费 `ReadableStream`
    原始字节；断流后按已接收偏移发送 `Range` 续传，服务端忽略 Range 时失败回退。
  - `formatDirectDaemonHttpOrigin` 统一直连 HTTP origin 拼写，Mac 远端窗口已有两处重复
    实现改为复用它。
- 本机文件 IO owner：`mac/electron/file-system.ts`
  - `readFileChunk(filePath, offset, length)` 返回 `ArrayBuffer`，不再把本地文件先读成
    base64。
  - `openWriteFile` / `appendWriteFile` / `closeWriteFile` / `abortWriteFile` 维护流式写句柄，
    下载的每个 HTTP chunk 直接增量落盘；失败/暂停清理半成品。
  - IPC/preload channels 仅为薄转发，不持有传输状态。
- UI 编排 owner：`mac/src/components/FileTransferSheet.tsx`
  - 传入 `httpBaseUrl` / `httpToken` 时优先尝试 raw HTTP 路径；支持暂停/续传，HTTP 失败时
    删除本机半成品并回退既有 WebSocket base64 chunk 协议，旧 daemon 与 relay-only 路径保持兼容。
  - 既有的 `file-download-request` / `file-upload-*` WebSocket 路径仍为 fallback，不再是直连
    路径的默认数据形态。

## 边界

- daemon 侧 `/api/v1/remote-transfer` 与 `/api/v1/files/download` 的 raw body / raw response
  已存在；本轮不改变 daemon 协议与 `android/contracts/file-transfer-throughput.json` 的
  Android mux 契约：每块 16 KiB，累计 ACK 上传窗口 16 块，下载原生批写 8 块。
- HTTP 多路径上传独立按请求完成释放信用（跨路径共 16 个）。v2 最多 65,536 块，
  有效字节上限为 min(8 GiB, chunkSize × 65,536)。共享端每块最多 16 KiB，故最多 1 GiB。
- Android 原生 `downloadUrlToFile` 已有直连 raw HTTP 下载；本轮的共享 helper 与 Mac 路径
  不改变 Android 传输 FSM。
- Wave 11 可复用 `streamFileUploadOverHttp` / `streamFileDownloadOverHttp` 消掉 Mac file hub
  与 Android 上传路径剩余的整文件 base64。

## 验证门禁

- `pnpm --dir packages/shared exec vitest run src/connection/file-transfer-http-stream.test.ts`
- `pnpm --dir mac run type-check`
- `pnpm --dir mac exec vitest run src/components/FileTransferSheet.test.tsx src/electron/file-system.test.ts`
- `pnpm --dir mac exec vitest run`
- `pnpm run verify:ci`
- `pnpm run verify:empirical`