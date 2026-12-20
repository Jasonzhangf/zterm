---
name: zterm-cli
description: 使用本地已登录的 zterm CLI 非交互式执行远端命令（zterm exec）、CRUD 管理远端 session（zterm session list/create/rename/delete）、非交互式绑定槽位（zterm slot set --device）、查看设备/IP/OS/终端能力（zterm list）、一键安装自带 skill（zterm skill install），以及通过 PTY 打开交互式会话；包含离线包备份部署（~/Documents/server/zterm-releases/）与 zterm app 跨机消息通道。
---

# zterm CLI 远程会话、非交互执行与部署指南

使用本机已安装的 `zterm`（`@jsonstudio/zterm-cli`）连接已登录账号下的远端 `zterm-daemon` / `zterm-daemon-lite`，支持：
- `zterm list`：查看所有机器在线状态、IP/endpoint、操作系统/终端/版本及槽位绑定；
- `zterm exec`：无需本地 `tmux`，直接非交互式在远端会话执行命令并返回 stdout 与真实退出码；
- `zterm session`：在远端完整 CRUD 管理会话（`list` / `create` / `ttl` / `prune` / `rename` / `delete`）；
- `zterm cp` / `zterm sync` / `zterm deliver`：点对点断点传输、设备间增量同步与多端投递；
- `zterm slot set --device ...`：按主机名/ID 非交互式绑定槽位（`slot >= 1`，无上限）；
- `zterm skill install`：在新机器安装完 CLI 后一键安装自带 `zterm-cli` skill；
- `zterm <slot>`：在本地 PTY 中打开交互式远端终端。

## 0. 核心机制与复用铁律（必读，禁止不停新建不复用）

1. **单次鉴权 + 离线直连机制**：
   - `zterm login` 一次鉴权后，设备目录与 `tailscale`/`lan` 端点缓存在本机 `~/.zterm/cli-directory-cache.json`（5 分钟软 TTL，公网 DNS/Relay 失效时自动降级直连），**不要每次操作都重新 login**。
2. **CLI 进程不常驻，远端默认共享 `main` 通道**：
   - 每次执行 `zterm exec` / `zterm cp` / `zterm session ...` 后，CLI 进程在命令结束时会**主动关闭本次连接**，不会一直挂着占句柄。
   - **所有 Agent 默认共用远端 `main` 会话通道**：不传 `--session` 运行 `zterm exec --device <target> -- "<cmd>"` 时，会自动复用已有的 `main`（无会话时才自动创建 `main`）。
3. **默认 Ephemeral（半小时闲置自动关闭），除非显式声明不关**：
   - **所有新开出的远端 shell / session 默认都是 ephemeral**：闲置 **30 分钟** 后会由 daemon 后台 reaper 自动关闭回收（每次有读取或输入活跃访问会自动顺延 30 分钟）。
   - **需要长期运行不关闭，必须显式声明 `--ttl 0`**（如 `zterm session create --device <target> worker --ttl 0` 或 `zterm session ttl --device <target> worker 0`）。
4. **严禁不停新建、必须复用的实操铁律**：
   - **日常命令直接 `zterm exec`，不要 `session create`**：能用 `zterm exec --device <target> -- "<cmd>"` 走共用 `main` 解决的，**严禁**每条命令/每个子任务都 `session create` 开新 shell/CMD。
   - **确需独立会话时“先查再复用”**：必须先执行 `zterm session list --device <target>`，已有可用工作会话就直接 `--session <name>` 复用，禁止在未查列表的情况下盲目重复创建。
   - **用完主动回收**：临时新建的会话无论成功、失败或超时，结束时用 `zterm session delete`（或 `zterm session prune --device <target> --keep main`）立即清理，不等 30 分钟超时。

## 1. 登录与设备/槽位总览

- **登录 Relay**：
  ```sh
  zterm login
  ```
  - Relay 地址与账号凭据见 `~/Documents/server/docs/ACCESS_INVENTORY.md`（CLI 登录态持久化在 `~/.zterm/config.json` 的 `zterm.cli.auth`，与仅存本机 `/v1/*` 凭据的 `~/.zterm/daemon-runtime.json` 相互独立）。
  - 若已有 `~/.zterm/config.json` 中的一次性密码字段，可用 `zterm login --from-config` 自动补齐 `zterm.cli.auth`。
  - 若本机已配置 daemon Relay 凭据（`zterm.android.relay` 或 `mobile.relay`），CLI 在未显式 `zterm logout`（未标记 `loggedOutExplicitly: true`）且缺少 `zterm.cli.auth` 或遇到 401/`auth_invalid` 时（包括 `zterm upgrade`、`zterm list`、`zterm exec`、`zterm slot pull/push/set`、`zterm app`）会自动用 daemon 凭据补齐并恢复登录态；也可显式运行 `zterm login --from-daemon`（不会清除 daemon 凭据）。
- **查看机器、IP、能力与槽位绑定**：
  ```sh
  zterm list        # 等价于 zterm slot list
  ```
  `deviceName` 按 `<hostname> | <OS> | <terminal> | <version>` 规范命名，可直接判断目标机器能力与可用 shell（例如 `tmux`、OpenWrt `ash`、Windows `PowerShell`）。
- **非交互式管理槽位（无数量上限，`slot >= 1`）**：
  ```sh
  zterm slot set <slot> --device <nameOrId> [--session <name>] [--alias <name>] [--width-mode adaptive-phone|mirror-fixed]
  zterm slot rename <slot> <name>
  zterm slot pull <slot> | --all
  zterm slot push <slot> | --all
  ```

## 2. Agent 友好有状态远端 Shell（`zterm shell` / `zterm exec`）

每个 `--session <name>` 在远端宿主机上对应彼此隔离的独立 shell 会话（未指定且远端无会话时自动建 `main`；指定新会话名时自动创建）。一旦通过 `init --cwd` 或 `cd` 切好目录，在 TTL 到期前（默认 30m，`--ttl 0` 常驻），**后续命令无需重复传路径**，环境变量与工作目录持续生效，用起来与本地 shell 一致：

```sh
# 1. 初始化/复用隔离会话并设置持久 CWD（支持 --json 供 Agent 解析）
zterm shell init --device coder2 --session agent-a --cwd /opt/app --ttl 2h --json

# 2. 查看当前机器已开启的隔离 shell 列表
zterm shell list --device coder2 --json

# 3. 持续执行（自动保持在 /opt/app，无需每次 cd）
zterm shell exec --device coder2 --session agent-a --json -- "git status && pnpm test"

# 4. 切换该会话的持久工作目录 / 查看当前目录 / 用完关闭
zterm shell cd --device coder2 --session agent-a /var/log --json
zterm shell pwd --device coder2 --session agent-a --json
zterm shell close --device coder2 agent-a
```

也可直接使用增强版 `zterm exec`（同样支持自动建会话、`--cwd`、`--ttl`、`--json`、默认 30000ms 超时退出码 124）：

```sh
# 按槽位或设备名执行（--cwd 会持久化到该会话，--timeout 支持 ms / 60s / 2m）
zterm exec 2 -- uname -a
zterm exec --device coder2 --session agent-a --cwd /opt/app --timeout 2m --json -- "pnpm build"


# Windows PowerShell 设备自动适配 PowerShell 退出码包裹
zterm exec --device jason-hw-desktop -- "Get-Service ZTermDaemon"
```
- **槽位自动重绑（`zterm exec <slot>`）**：`zterm exec <slot>` 会在执行前核对远端实时 session 列表；若原 `stableId` 因 daemon 升级或闲置回收而失效，会按同名 session 自动重绑（或重建）并尽力刷新本地槽位绑定。交互式 `zterm <slot>` 仍保持严格 `expectedSessionIdentity` 校验。
- **超时设置与阻塞处理**：
  - `zterm exec` **默认超时为 `30000ms`（30s）**，超时返回退出码 `124` 并自动向远端发送 `Ctrl-C`（`\x03`）中断信号，避免单次超时把共用 `main` 会话锁死。
  - 预计超过 30s 的命令（如安装、构建、下载、重启服务）**必须**主动设置 `--timeout`（支持纯毫秒如 `--timeout 120000`，或带单位如 `--timeout 2m`、`--timeout 90s`）。
  - 若某台机器的 `main` 已被历史/外部前台进程卡死，或出现 `通道未就绪/无初始快照`、`main` 反复超时：**不要继续对 `main` 重试**，应传入 `--session <独立会话名>` 执行（默认 30m 闲置自动回收，或 `zterm session delete` 立即删除）。
  - `zterm exec` 通过终端镜像（`mirror-fixed`）回读输出，超宽单行会被远端 pane 列宽折行；超过 2000 行的超大输出或结构化数据建议先重定向到远端文件再分段读取，或改用 `zterm cp` 拉取。
- **跨区直连抖动兜底**：若本机直连某节点（如 DERP 抖动）失败，可通过 `coder2` 或 `hk-vps` 的 `zterm exec` 跳板访问。
- **默认 Ephemeral 生命周期（30 分钟闲置自动关闭，除非显式声明 `--ttl 0` 不关）**：
  1. **默认半小时闲置自动回收**：所有新开出的远端 shell / session（含 `zterm session create` 与 `zterm exec` 自动创建的 `main`）**默认都是 ephemeral（临时会话）**，闲置超过 **30 分钟** 会由 daemon 自动关闭回收资源。
  2. **需要长期保留必须显式声明不关**：若某会话需常驻运行，创建时必须传 `--ttl 0`（如 `zterm session create --device coder2 worker --ttl 0`），或事后调整/续期：`zterm session ttl --device coder2 worker 0`（设为常驻）/ `2h`（延长至 2 小时）/ `touch`（刷新 30m 租约）。
  3. **优先复用共用通道**：日常 `zterm exec` 不指定 `--session` 时会自动创建或复用 `main` 通道；禁止每条命令都开新 session，多余会话可用 `zterm session prune --device <target> [--keep main]` 一键清理；严禁使用 `tmux kill-server` 或 `kill-session -a`。

## 3. 完整 CRUD 与 TTL 管理远端 Sessions（避免多任务串流）

```sh
zterm session list --device coder2
zterm session create --device coder2 patrol-task --cwd ~/code               # 默认 30m 闲置自动关闭
zterm session create --device coder2 long-worker --ttl 0                   # 显式声明不关（常驻）
zterm session ttl --device coder2 patrol-task 2h                           # 延长回收时间至 2h（或 touch 续期 / 0 常驻）
zterm session prune --device coder2 --keep main                            # 回收除 main 外的多余 session
zterm session rename --device coder2 patrol-task patrol-v2
zterm exec --device coder2 --session patrol-v2 -- "git status"
zterm session delete --device coder2 patrol-v2
```
- 也可传 `<slot>` 替代 `--device <nameOrId>`（例如 `zterm session list 2`）。
- 注：OpenWrt 上的 `zterm-daemon-lite` 默认提供单个 `main` 会话，对同一路由器执行命令请串行调用 `zterm exec`。

## 4. 一键安装自带 Skill（新机器部署后执行）

`@jsonstudio/zterm-cli` 内置本 Skill 与 `README.md`：
```sh
zterm skill install                 # 默认安装到 ~/.agents/skills、~/.gemini/config/skills、~/.codex/skills
zterm skill install --target project --dir /path/to/repo
zterm skill show                    # 打印内置 SKILL.md 内容
```

## 5. 交互式打开远端 Command CLI（标准 PTY 方式）

需要长时间交互式操作（如 `top`、`vim`）时，`zterm <slot>` 必须在真实 PTY 中运行（推荐用 `tmux` 或 `rex` pane 托管）：

```sh
tmux new-session -d -s zterm-remote -x 120 -y 36 "zterm <slot>"
tmux capture-pane -t zterm-remote -p
tmux send-keys -t zterm-remote -l "<command>"
tmux send-keys -t zterm-remote Enter
tmux capture-pane -t zterm-remote -p -S -100
# 安全断开本地连接（不关闭远端会话）：
tmux send-keys -t zterm-remote C-] q
```

## 6. 新机器部署 CLI 与 Daemon（离线 Release 备份）

所有 release 产物统一备份在 `~/Documents/server/zterm-releases/`（详见 `~/Documents/server/zterm-releases/README.md`）：

- **安装 CLI（含自带 `README.md` 与 `zterm skill install`）**：
  - `~/Documents/server/zterm-releases/cli-0.1.6/jsonstudio-zterm-cli-0.1.6.tgz`
  - 离线安装：`npm install -g ./jsonstudio-zterm-cli-0.1.6.tgz && zterm skill install`
- **macOS / Linux / Windows（完整版 `zterm-daemon` 0.1.6，需 Node.js 22+）**：
  - `~/Documents/server/zterm-releases/daemon-0.1.6/`（主包 + `darwin-arm64` / `linux-x64` / `win32-x64`）
  - 离线安装：`npm install -g <main.tgz> <platform.tgz>`，配置 `~/.zterm/config.json` 与 `<hostname> | <OS> | <terminal> | <version>` 格式的 `deviceName`。
- **OpenWrt / 轻量 Linux x86_64（`zterm-daemon-lite` 0.1.6，纯 Rust 静态二进制）**：
  - `~/Documents/server/zterm-releases/daemon-lite-0.1.6/zterm-daemon-lite-0.1.6-linux-x86_64-musl`
  - 拷贝到 `/usr/bin/zterm-daemon-lite` 并 `chmod +x`，通过 `procd` 或 `systemd` 常驻运行。
  - **OpenWrt 防火墙注意**：`daemon-lite` 会在 `:3333` 提供 Tailscale/LAN WebSocket mux；若 OpenWrt 的 `tailscale` zone 默认 `input='REJECT'`，需放行 `100.64.0.0/10`（及 `fd7a:115c:a1e0::/48`）到本机 TCP `3333`。
- **传输加密**：`zterm` 与 `zterm-daemon` / `zterm-daemon-lite` 默认走 WebRTC DTLS-SCTP 端到端加密通道（`lan -> rtc-direct -> tailscale -> rtc-relay`），不走明文公网 `ws://`。

## 7. 点对点断点传输、增量同步与多端投递（`zterm cp` / `zterm sync` / `zterm deliver`）

### 统一收件目录契约（所有 Agent / 机器人必知）
- **桌面 / 服务器收件目录**：`~/Downloads/zterm/`（Android 手机为 `/storage/emulated/0/Download/zterm/`）。当用户从手机或其它机器向本机发送/投递文件时，默认落在该目录，本机 Agent 直接从 `~/Downloads/zterm/` 取件即可。
- **传输日志**：所有 `zterm cp`、`zterm deliver --device` 及断点续传记录写入 `~/.zterm/logs/transfer.jsonl`（含 `bytes`、`resumedBytes`、`sha256`、`error`）。

### 点对点断点续传（`zterm cp`）与设备间增量同步（`zterm sync`）
```sh
# 上传本地文件到远端默认收件目录 ~/Downloads/zterm/（默认开启分片断点续传与 SHA-256 校验）
zterm cp /path/to/report.pdf coder2:

# 上传到指定目录（目录建议以 / 结尾）或直接指定完整目标文件路径（支持覆盖）
zterm cp /path/to/pkg.tgz coder2:~/Downloads/zterm/
zterm cp /path/to/report.md coder2:/tmp/report.md

# 拉取远端文件到本地
zterm cp coder2:~/Downloads/zterm/result.bin ./

# 跨机增量文件夹同步（支持 zterm://<target>/<remoteDir> 走 Tailscale/LAN 直连并断点续传）
zterm sync publish --source ./build --target zterm://coder2/~/Downloads/zterm/build
zterm sync pull --source zterm://coder2/~/Downloads/zterm/build --dest ./build
```

### 多端投递与 Agent Comm 通知（`zterm deliver`）
向一台或多台已配对客户端（手机 / Mac / PC）投递任意文件或图片；若目标设备当前离线，daemon 会自动落盘存入 `~/.zterm/deliveries/` 离线队列（保留 48 小时），目标上线后自动推送、断点拉取并保存到 `Download/zterm/` 并触发系统通知：

```sh
# 1. 向已配对客户端（如手机）投递文件或图片（离线自动排队，上线即发并落盘 Download/zterm/）
zterm deliver --file /absolute/path/report.pdf --message "构建报告已生成"

# 2. 跨机分片直投到目标机器 ~/Downloads/zterm/（纯文件投递）
zterm deliver --file /absolute/path/report.pdf --device coder2

# 3. 跨机投递并通知指定 Agent 取件（通过 Agent Comm `acomm send` 投递）
zterm deliver --file /absolute/path/report.pdf --device coder2 --agent @coder2-agent --message "请查收"

# 查看离线队列与各设备签收状态
zterm deliver list --json
zterm deliver status <attachmentId> --json
```

HTTP API：`POST /api/v1/deliveries`（兼容 `POST /api/v1/attachments/images`）、`GET /api/v1/deliveries`、`GET /api/v1/deliveries/:id`。

### 跨端文件中转站（`zterm hub`，基于 T2S NAS `zterm-hub/`）
自动选择最佳链路：单台在线设备优先 LAN / Tailscale 点对点直传；多设备投放或离线目标自动落盘 T2S 共享中转目录 `zterm-hub/`（本机已挂载 `~/Mounts/t2s-nvme11` 时直写，未挂载时走 `zterm` T2S 远端通道）：
```sh
zterm hub put /path/to/file.zip [--to macbookair,claw|all] [--route auto|direct|t2s] [--message "说明"] [--agent @claw]
zterm hub list [--json]
zterm hub get <itemId|fileName> [--out ~/Downloads/zterm]
zterm hub rm <itemId>
```

## 8. 结构化跨机消息/文件通道（大文件传输推荐）

大配置文件/脚本建议用 `zterm app send-file`，避免在终端里粘贴超长文本：
```sh
zterm app stream --json
zterm app send --peer <deviceId> [--daemon-host-id <hostId>] --subject <text> --body <text>
zterm app send-file --peer <deviceId> [--daemon-host-id <hostId>] --file <path>
zterm app ack --message-id <id>
zterm app consume --message-id <id>
```

## 9. 公用基础设施 HTTP + SSE API（免 CLI，供其他 App 直接集成）

外部应用（如 Rust / Go / Python 服务、桌面或移动 App）无需调用 `zterm` 子进程，可直接读取 `~/.zterm/daemon-runtime.json`（权限 `0600`，含 `baseUrl` 与 `localToken`）并通过 `Authorization: Bearer <localToken>` 访问以下本地 `/v1/*` 基础设施接口：
- **能力自发现**：`GET /v1/capabilities`
- **认证与目录/消息**：`/v1/health` · `/v1/auth/{status,login,logout}` · `/v1/apps/{register,heartbeat}` · `/v1/directory?appId=<id>` · `/v1/messages/{send,stream,ack,consume,status}` · `/v1/peer/deliver`
- **终端与命令执行**：`GET/POST /v1/terminal/sessions` · `DELETE /v1/terminal/sessions/:name` · `POST /v1/terminal/sessions/:name/input` · `POST /v1/terminal/exec`
- **跨端文件中转站（T2S Hub）**：`GET/POST /v1/hub/items` · `DELETE /v1/hub/items/:item_id`
- **剪贴板与快捷短语**：`GET /v1/clipboard?scope=local|shared&filter=mixed-chronological|text-only|images-only` · `POST /v1/clipboard/share` · `GET/POST/DELETE /v1/phrases`
- **文件投递队列**：`GET/POST /api/v1/deliveries` · `GET /api/v1/deliveries/:id`

运行以下命令查看完整 API 契约与 `curl` 示例：
```sh
zterm help api
zterm api --help
```
