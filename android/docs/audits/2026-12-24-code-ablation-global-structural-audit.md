# 2026-12-24 全局结构性代码消融审计

目标：停止 100–200 行级小修小补，找出能带来千行级/万行级收益、且不破坏行为和治理门禁的结构性目标。

## 当前基线

- 工作区：`code-ablation-50x-20261224`，分支 `feat/code-ablation-50x-20261224`。
- AppSDK reuse baseline：root `544`、rust `230`（与上轮相比已收敛）。
- 源码规模（git tracked）：
  - TS/TSX 约 49.8 万行，Rust 约 16.5 万行，Java 约 2.1 万行。
  - 其中自动化测试约 22.3 万行（约 31%），654 个测试文件。
- `@table:*` 声明：815 处、209 个文件、约 12.0 万行含表源码；表体约 3.0 万行、758 个表块。
- 主要领域规模（生产源码近似）：remote-window 约 4.5 万行/94 文件；session 约 4.1 万行/101 文件；table/policy 相关约 6.8 万行/180 文件；capture 约 1.4 万行/14 文件。

## P0：测试资产结构性消融（最大单项行数收益）

证据：

- 654 个测试文件约 22.3 万行（规整化后约 20.2 万行）。
- 以 12 行滑动窗口统计，测试内部重复窗口折算约 9.8 万行（约 49%，含重叠冗余，实际可删量低于该上界）。
- 仅 Top 5 Android 测试文件约 3.4 万行，内部重复窗口约 5.0 万：
  - `android/src/contexts/SessionContext.ws-refresh.test.tsx`（8.3k 行）
  - `android/src/components/terminal/RemoteWindowOverlay.test.tsx`（8.1k 行）
  - `android/src/contexts/session-context-buffer-runtime.test.ts`（6.7k 行）
  - `android/src/components/TerminalView.dynamic-refresh.test.tsx`（6.4k 行）
  - `android/native/android/app/src/test/java/com/zterm/android/AndroidConnectionServiceTransportTest.java`（4.4k 行）

方案：

1. 先抽取公共 harness/fixture：transport mock、session 构造、buffer 事件序列、remote-window overlay mount 矩阵。
2. 把重复的场景块改为表驱动 case（输入序列/期望状态），保留断言而非删断言。
3. 白盒测试只保留对行为的黑盒等价验证；删掉锁定私有实现细节的重复用例。
4. 用 mutation/关键路径测试确认覆盖不降级。

预计：第一阶段可稳定减少 3–5 万行测试代码（Top 5 + 20 个重复大户），全量目标 5–8 万行；不影响产品二进制和行为。

## P1：媒体串流启动单体去重（Rust 千行级）

证据：

- `rust/bins/zterm-media-rs/src/stream_start.rs` 5,738 行，是单个巨型流程文件。
- 同文件 15 行窗口内部重复折算约 990–1,515 行；重复集中在 stream start / shared capture 绑定 / ownership 清理 / audio subscriber 注册 / encoder priority 更新等片段（如 1947–2024、2748–2770、4592–4632）。
- 同文件有 92 处 `lock().await`，启动/绑定路径状态访问分散在巨型闭包中，既重复又影响并发收敛。

方案：

1. 抽出 `start_stream_session`（capture + WebRTC session 创建 + owner 替换 + audio guard 注册）。
2. 抽出 `bind_shared_capture_and_audio`、`release_previous_owners`、`apply_encoder_priority_hint`。
3. 把重复的 error payload 构造统一为 helper，保持 wire JSON 字段不变。
4. 以现有 stream-start / WebRTC / remote-window 黑盒测试和 `cargo test` 为红线。

预计：首波减少 800–1,200 行，后续可继续压到 1,500 行级；同时缩短持锁区间，便于性能审计。

## P1：Mac/Android 设置面板数据驱动化（前端千行级）

证据：

- `android/src/components/terminal/RemoteWindowMorePanel.tsx` 1,340 行，内部 15 行重复覆盖约 95%（设置分类、开关、下拉、输入行反复复制的 JSX）。
- `android/src/components/terminal/SessionScheduleSheet.tsx` 727 行，内部重复约 43%。
- `android/src/components/terminal/FileTransferSheet.tsx` 1,212 行，内部重复约 17%。
- 典型重复：`<label style={styles.moreField}><span>...</span><AmbientSelect .../></label>`、toggle 行、draft/apply/cancel 逻辑。

方案：

1. 在 `RemoteWindowMorePanel` 引入声明式 `FIELD/KIND/STATE` 表，统一渲染 toggle/select/input/action 行。
2. 抽出 `useDraftQualitySettings` 处理 draft/apply/cancel，删除重复的 state/reset 逻辑。
3. `SessionScheduleSheet` 表单行与 `FileTransferSheet` 传输操作行采用同一 `SettingsRow`/`ActionRow` 适配器。
4. 保留现有 `data-testid`、ARIA、回调时序与默认值。

预计：先减 700–1,000 行 JSX/状态代码，并降低后续新增设置项成本。

## P2：跨端共享语义与布局单源化（500–1,000 行）

证据与候选：

1. `packages/shared/src/react/pane-profile.ts` 与 `packages/shared/src/workspace/terminal-layout-profile.ts`：约 99 行精确重复；phone split/single 的 header/stage token 两套维护，且 stage 覆盖值存在漂移。
   - 目标：`PROFILE_SPECS` 作为唯一 token 表，`terminal-layout-profile` 只保留 stage override 和 session-group 轴选择。
2. Android remote-window 本地几何/quality 语义与 shared 重复：`RemoteWindowResizePolicy`、`resolveZoomedContentRect`、`resolveRemoteWindowQualityStreamSize`、`getRemoteWindowAppGroupId`/`buildRemoteWindowAppTargetGroups` 存在双份实现。
   - 目标：shared 为唯一 owner；Android 只保留 UI viewport/容器换算。
3. `rust/crates/zterm-capture-vt/src/linux.rs` vs `windows.rs`：15 行以上精确重复约 122 行（capture 启动/状态/回收片段）。
   - 目标：下沉平台无关 capture session helper。
4. `rust/crates/zterm-network/src/lib.rs` vs `zterm-terminal/src/lib.rs` 及 wasm examples：重复 wasm 绑定样板约 110 行。
   - 目标：共享 wasm bridge 宏/适配器。

预计：合计 500–1,000 行；重点是消除多 owner 和漂移风险，而不是省行数本身。

## P2：SessionContext 组装层去重（250–400 行）

证据：

- `session-context-core.ts` + `session-context-public-facade-runtime.ts` + `SessionContext.tsx` + `session-context-provider-runtime.ts` + `session-context-provider-facade-assemblies.ts` 之间存在约 180 行精确重复（选项接口、refs 列表、facade 字段装配）。
- 同一个 50+ 项 refs/facade 列表在 provider、runtime、assemblies 间反复展开。

方案：

1. 抽出统一的 `SessionProviderRuntimeBundle`/`SessionFacadeAssemblies` 类型与装配函数。
2. `SessionContext.tsx` 只持有 bundle 引用并解构一次，避免逐字段重复传递。
3. 用 `SessionContext` 现有集成测试验证 context value identity/回调稳定性。

预计：减少 250–400 行，同时降低新增 session 能力时要改 4 个文件的耦合。

## P3：表/本体治理专项（最大结构面，需按 AppSDK 规范分批）

证据：

- 815 个 `@table:*` 声明分布 209 文件、约 12 万行；表体约 3 万行、758 个表块。
- `@table:chips` 注册表 3 份（media ontology 489 条、dagpipe 28 条、daemon-lite 16 条），共 533 条记录，大多已是单行；注册表格式本身不构成大收益。
- 大量 `*_chips.ts` / `*_policy.rs` 文件既含表又含 resolver/adapter，存在同构 resolver 重复。

原则（不做小修小补）：

1. 先跑最新版 AppSDK `table_tool check-standard --strict` 和 reuse gate，按“单点表/共享表”重新归类；合并语义相同或 Jaccard 高的表。
2. 优先把单表多拷贝、手写 resolver 改为 `FlagRow`/`RangeBucketRow`/`lut`/`table_engine` 标准求值器，表数据保留语义。
3. 对 533 条 chip registry 不做换行压缩（已经是单行记录，继续压只属于格式伪消融）；只有在 AppSDK 允许生成器且不破坏 `@table:chips` 抽取时，才考虑单源自动登记。
4. 每批必须附 fingerprint 差集 added=0、verify/table-standard 全绿。

预计：需要在审计后按表簇拆分；优先目标 5–10k 行 resolver/包装壳，而非改表格式。

## P4：性能专项（面向 100x 目标，先 profiling 再改）

证据：

- Rust 中约 179 个 `decide_*` 函数走 `serde_json::Value`/`json!` 适配；每次决策构造/克隆 DOM 值。
- `stream_start.rs` 有 92 处 `lock().await`，热路径锁粒度和 repeated `Value` 组装需要 profile。
- 现有 `Value` decisions 多集中在 network/traversal/media policy；先定位 per-frame/per-offer/per-request 调用频率，再替换为 typed facts + static table engine。

要求：

- 任何“100x”结论必须包含 profiling、调用频次、分配统计、>=5 轮交替 A/B；无证据前只报 hypothesis。

## 执行顺序建议

1. 测试资产消融第一批（Top 5 测试 + 公共 harness）——行数收益最大。
2. `stream_start.rs` 抽取启动/绑定/owner 辅助函数——单文件千行级。
3. `RemoteWindowMorePanel` 声明式字段表 + draft hook——前端千行级。
4. 跨端 layout/remote-window shared 语义单源化。
5. SessionContext bundle 去重。
6. 表/本体治理专项与 typed Value 性能专项并行做 profiling/规范审计后进入。

## 明确停止项

- 不再提交 100–200 行级单点 helper/宏化作为独立波次。
- 不做仅改格式/换行的“表压缩”。
- 不删除功能子系统、不绕开 AppSDK verify/table-standard/reuse baseline。
