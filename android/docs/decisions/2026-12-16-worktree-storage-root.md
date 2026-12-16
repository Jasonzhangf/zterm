# Worktree 存储根：`/Volumes/extension/worktrees/zterm`

状态：生效。本文件是「新任务 worktree 落盘路径」的唯一决策真源。可执行真源是同名 helper `scripts/worktree-root.sh`；两者必须一致，改一处必须同时改另一处。

## 决策

本项目所有新任务、新 worktree 的默认落盘根为：

```
/Volumes/extension/worktrees/zterm/<name>
```

`<name>` 由任务 owner 选择，建议与任务标识或分支语义一致（例如 `stream-reentry-20261214`）。

## 唯一真源

| 层 | 载体 | 职责 |
| --- | --- | --- |
| 决策 | 本文件 | 根路径、校验规则、禁止项、验证方式 |
| 执行 | `scripts/worktree-root.sh` | 导出 `ZTERM_WORKTREE_ROOT`、`zterm_worktree_path <name>`、`zterm_worktree_add <name> [base-ref]`；做挂载校验 |

调用方（脚本、agent、CI）必须 source helper，不得自行硬编码根路径：

```sh
. scripts/worktree-root.sh
target="$(zterm_worktree_path my-task)" || exit 1
git worktree add "$target" HEAD --detach
```

或直接用 helper 的包装函数：

```sh
. scripts/worktree-root.sh
zterm_worktree_add my-task HEAD
```

`zterm_worktree_add` 会先校验挂载、确认目标不存在，再创建 `ZTERM_WORKTREE_ROOT` 目录，最后执行 `git worktree add <target> <base-ref> --detach`。

## 挂载校验：失败必须显性中止

helper 在 source 时、每次取路径时，以及 `zterm_worktree_add` 执行 `mkdir -p` 之前都会重新校验。判定不是前缀或 `grep` 文本匹配，而是按顺序走完以下五步，任一步失败即中止：

1. 卷目录 `/Volumes/extension` 存在。
2. 目标根路径能解析出物理路径：用 `cd -P` + `pwd -P` 解 symlink；叶子目录尚不存在时，取最近存在的祖先解析后再补回缺失尾段。
3. 对该物理路径执行 `df -P`，能取到挂载点字段；`df -P` 保证一条记录一行、挂载点作为行尾字段，因此含空格的挂载点不会被截断。
4. 挂载点字符串**精确等于** `/Volumes/extension`，不是前缀匹配。
5. 物理路径等于 `/Volumes/extension` 本身，或落在 `/Volumes/extension/` 之下（按 `${physical#"$V"/}` 做路径边界匹配，因此 `/Volumes/extension2` 永远无法通过）。

校验失败时向 stderr 打印对应分支的原因，并返回非零；source 场景下 `set -e` 的调用方立即中止。各分支实际文案：

| 失败原因 | stderr 文案 |
| --- | --- |
| 卷目录不存在 | `zterm-worktree-root: ERROR: /Volumes/extension is not mounted; refusing to place worktrees anywhere else.` 并附 `zterm-worktree-root: mount the extension volume, then retry.` |
| 物理路径无法解析 | `zterm-worktree-root: ERROR: cannot resolve a physical path for worktree root <root>; refusing to place worktrees anywhere else.` |
| 无法解析挂载点 | `zterm-worktree-root: ERROR: cannot resolve the filesystem mount point of <root> (physical path: <physical>); refusing to place worktrees anywhere else.` |
| 挂载点不是 `/Volumes/extension` | `zterm-worktree-root: ERROR: worktree root <root> resolves to <physical>, which is mounted at <mount>, not at /Volumes/extension.` 并附 `zterm-worktree-root: refusing to place worktrees anywhere else; point ZTERM_WORKTREE_ROOT at a path on /Volumes/extension.` |
| 物理路径落在卷外 | `zterm-worktree-root: ERROR: worktree root <root> resolves to <physical>, which is outside /Volumes/extension/.` 并附 `zterm-worktree-root: refusing to place worktrees anywhere else; point ZTERM_WORKTREE_ROOT at a path on /Volumes/extension.` |

**绝不静默回落到 `/tmp`、`/private/tmp` 或 `~/.codex`。** 回落会把大量 git 对象、`node_modules` 和构建产物写到系统临时卷，导致跨设备 `link`/`move` 失败（实测：`fatal: failed to move ... Cross-device link`）、重启后被清理、磁盘配额耗尽，并且让 worktree 位置不可预期。

## 禁止的落盘位置

| 位置 | 为什么禁止 |
| --- | --- |
| `/tmp`、`/private/tmp` | 系统临时卷，重启或定期清理会丢 worktree；跨设备移动失败；容量小。 |
| `~/.codex/worktrees/**` | 位于系统盘 `$HOME`，与 extension 卷跨设备；迁移需 `git worktree move` 且会失败；占用系统盘空间。 |
| 仓库内 `playground/`、`tmp/` | 与主树同一卷但混在仓库目录内，`git status` 与构建扫描会穿透；`.gitignore` 只是忽略，不移除落盘风险。 |

允许的例外：仅当用户显式指定其他绝对路径时才可偏离；该偏离必须在任务记录里写明原因。

## 验证方式

```sh
mount | grep '/Volumes/extension'
df -h /Volumes/extension
cd /Volumes/extension/code/zterm
. scripts/worktree-root.sh
echo "$ZTERM_WORKTREE_ROOT"
git worktree add "$(zterm_worktree_path _verify-tmp)" "$(git rev-parse HEAD)" --detach
git worktree list --porcelain | grep -F '/Volumes/extension/worktrees/zterm/_verify-tmp'
git -C /Volumes/extension/worktrees/zterm/_verify-tmp status --porcelain
git worktree remove --force /Volumes/extension/worktrees/zterm/_verify-tmp
```

实测证据见 `android/evidence/worktree-migration/path-governance.md`。

## 已知边界

仓库内没有任何自动化创建 worktree 的脚本；worktree 目前由宿主 agent 手工执行 `git worktree add`。因此本决策只能约束**仓库内可见的约定与 helper**。若宿主工具（codex 全局配置、HumanAgent 配置）自带默认 worktree 根，它不由本仓库控制；此时必须显式传入 `$(zterm_worktree_path <name>)`，而不能依赖工具默认值。详见 `android/evidence/worktree-migration/path-governance.md` 的结论节。
