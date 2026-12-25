# 2026-12-25 生产代码消融宏观账本

## 基线重算（仅生产源码，不含任何 `*.test.*` / `*_test.rs`）

- TS/TSX + Rust + Java 生产代码：`442,114` 行。
- 自动化测试代码：`204,827` 行（单独统计，不计入生产目标）。
- 对比 T30 前序审计：生产目标 50% 需要净删除约 `221,057` 行生产代码。

## 关键结论：为什么局部 helper/格式压缩无法达标

1. 已对生产 TS/TSX 做静态 token 引用扫描：仅 `48` 个导出符号在整个仓库（含测试）只出现一次，总声明跨度约 `113` 行；无顶层私有死函数。说明仓库经过多轮清理后不存在“大块无人引用死代码”。
2. 已做跨文件精确重复扫描（>=12 行窗口）：全仓跨文件仅 `17` 组，合计可回收不足 `300` 行。
3. 已对 `stream_start.rs` 复核：T29 之后仅剩 `6` 组 10 行级重复，原审计估计的 990–1515 行已不成立。
4. `@table:*` 声明覆盖 209 个文件、约 12 万行含表源码；`table_tool.py check-standard --root . --strict` 通过（717 个 tag / 0 findings），表体属于行为真源，不能靠删数据换行数。
5. `appsdk verify`：`reuse_status=clean`（baseline 544 条，本次新增 findings 0）。

因此：**在不删除产品能力、不改变行为、不把声明表移出源码统计口径的前提下，50% 生产削减不可达**；继续提交几十到几百行 helper 只会消耗 review 带宽。

## 可行的宏观路径（必须按“整能力/整层”选择）

| 路径 | 目标 | 预估可减生产行 | 风险/前置 |
| --- | --- | --- | --- |
| A. Remote-window 客户端单源化 | 把 Android `remote-window-message/receiver/overlay/touch` 与 Mac `MacRemoteWindowClient` 的协议会话/接收/统计状态机收敛到 `packages/shared/src/remote-window` 一个 owner，平台壳只保留 WebRTC/Canvas/IME 适配 | 8,000–15,000 | 需双端真机 + L5 实证；WebRTC/音频平台差异大 |
| B. Session transport/runtime 装配收口 | `android/src/contexts`（17.7k 行）内 30+ runtime/facade 文件改为单一 provider bundle + 领域切片，删除重复 interface/ref/facade 装配 | 3,000–6,000 | 需保持 SessionContext 现有黑盒行为与回调稳定性 |
| C. 双端 UI 业务层共享 | Mac/Android 的 FileHub/TransferSheet/Settings/HostDirectory 等共享 workspace hooks/纯逻辑，UI 壳保留平台实现 | 4,000–8,000 | 需逐项对齐交互与 testid |
| D. 声明表编译化/生成化 | 将 758 个 `@table:*` 表块中的纯数据表统一生成到单源 schema，再由构建期生成 TS/Rust 常量 | 20,000–40,000（口径变更） | 会改变源码统计口径，需 AppSDK 治理确认，不能算纯手写代码消融 |
| E. 删除兼容域/旧端能力 | 移除旧 legacy 存储迁移、旧协议兼容分支、低使用率子系统 | 10,000–30,000 | 明确改变产品兼容性，需要产品决策，不能默认为纯重构 |

## 建议执行顺序

1. 先做 A（能力所有权收敛、整段物理删除，不动产品行为），按 Mac/Android 共用协议客户端 → transport/receiver 状态机 → 平台 adapter 的顺序分 3–4 个 PR。
2. 并行做 B 的 provider bundle 类型/装配收口，释放 SessionContext 行数。
3. 若目标必须是 50%，必须由产品确认 D 或 E 的口径/范围；否则只能把 50% 目标修订为“生产手写逻辑削减 X%”（需先约定是否排除表数据与生成代码）。
