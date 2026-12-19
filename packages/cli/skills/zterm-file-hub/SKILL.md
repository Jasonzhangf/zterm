---
name: zterm-file-hub
description: 使用 zterm hub（共享存储设备中转站）在多台服务器、Mac、Android 与鸿蒙设备及 Agent 之间中转与发送文件。需要投递构建产物、日志、截图或共享文件给其他机器/Agent，或配置默认 NAS/T2S 存储设备与 share 共享目录时使用。
---

# ZTerm File Hub（跨端共享文件中转站）

`zterm hub` 将 NAS / 服务器等持久化存储设备作为共享文件中转站：所有投递进入标准 `<defaultRootPath>/<shareDirName>/`（默认 `share/`）并写入 `hub-manifest.json`，任何已登录的服务器、桌面客户端或移动端都能随时查看并拉取，单台在线设备也支持直接点对点发送。

## 1. 查看与注册存储设备

- **列出已发现与已登记的存储设备**（合并 Relay 上以 `zterm-storage` 角色在线声明的设备与账号级配置）：
  ```bash
  zterm hub storage list --json
  ```
- **标记 / 注册 NAS 或存储设备并设为默认**：
  ```bash
  zterm hub storage register t2s \
    --root /tmp/zfsv3/nvme11/18675515367a/data/zterm-hub \
    --kind nas \
    --share-dir share \
    --mount ~/Mounts/t2s-nvme11/zterm-hub \
    --label "T2S NAS" \
    --default \
    --json
  ```
- **查看或修改账号级默认存储路径**：
  ```bash
  zterm hub config show --json
  zterm hub config set --device t2s --root /tmp/zfsv3/nvme11/18675515367a/data/zterm-hub --share-dir share --mount ~/Mounts/t2s-nvme11/zterm-hub --json
  ```

## 2. 通过 File Hub 发送与接收文件中转

- **投递文件到默认存储设备的 `share/` 共享目录**（供其他机器或客户端拉取）：
  ```bash
  # 默认投放到 <defaultRootPath>/share/<fileName>（--to all 广播给所有机器）
  zterm hub put ./build/app-release.apk --route hub --to all --message "安卓构建包" --json

  # 定向投递并通知指定 Agent
  zterm hub put ./design-spec.pdf --route hub --to macbookair --agent @coder2 --message "请评审架构稿" --json
  ```
- **单台在线设备直传**（仅指定单个在线目标且需点对点直发时）：
  ```bash
  zterm hub put ./patch.tar.gz --to coder2 --route direct --json
  ```
- **查看中转站文件清单**：
  ```bash
  zterm hub list --json
  ```
- **从共享目录拉取文件到本地**（带 SHA-256 校验，默认写入 `~/Downloads/zterm`）：
  ```bash
  zterm hub get <itemId_or_fileName> --out ./received --json
  ```
- **清理中转站条目**：
  ```bash
  zterm hub rm <itemId> --json
  ```

## 3. Agent 使用约定

- Agent 需要把大文件、构建包、日志、截图交给另一台机器或另一个 Agent 时，优先 `zterm hub put <file> --route hub [--to <device>|all] [--agent @target] --json`，再把返回的 `itemId` 与 `hubRelPath` 交给接收方，用 `zterm hub get <itemId> --out <dir>` 拉取。
- 若本机已挂载存储目录（如 `~/Mounts/t2s-nvme11/zterm-hub`），CLI 自动本地高速读写；未挂载时自动走已登录的 ZTerm 通道上传/下载，无需手写 SSH/SCP。
- 执行 `--route hub` 前若提示未配置默认存储，先运行 `zterm hub storage list --json` 选择已有存储设备，或用 `zterm hub config set` / `zterm hub storage register` 指定默认存储路径。

## 4. 公共服务 HTTP + SSE API（`/v1/file-hub/*`）

外部应用（如 `humanagent-rs`、`dsh`、`codex` 或自定义脚本）无需调用 `zterm` CLI，直接读取 `~/.zterm/daemon-runtime.json` 中的 `baseUrl` 与 `localToken`，携带 `Authorization: Bearer <localToken>`（SSE 可用 `?token=<localToken>`）即可调用统一公共服务：

- `GET /v1/file-hub/config`、`PUT /v1/file-hub/config`：读写账号级共享存储配置与当前活动后端。
- `GET /v1/file-hub/items`：列出活跃条目（合并 `hub-manifest.json` 与 `share/` 原始文件）。
- `POST /v1/file-hub/items`：支持原始二进制流（含 `uploadId`/`offset`/`totalBytes`/`isFinal` 分片）、JSON `{ filePath }` 与 JSON `{ contentBase64, fileName }`。
- `GET /v1/file-hub/items/{itemId}`、`DELETE /v1/file-hub/items/{itemId}`：查看元数据或删除条目与底层文件。
- `GET` / `HEAD /v1/file-hub/items/{itemId}/content`：支持 HTTP `Range`（`206 Partial Content`）流式下载。
- `POST /v1/file-hub/items/{itemId}/pull`：按 SHA-256 校验原子拉取到本机目录（默认 `~/Downloads/zterm`）。
- 订阅 `GET /v1/messages/stream?appId=<id>` 可实时接收 `file_hub_item` 与 `file_hub_item_removed` 事件。

完整契约与 `curl` 示例见仓库 `docs/api/zterm-interconnect-v1.md`。
