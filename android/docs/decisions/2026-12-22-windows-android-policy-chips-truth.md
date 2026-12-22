# Windows host / Android connection policy chips truth

日期：2026-12-22
状态：active

## 结论

- Windows host 纯策略迁入 `zterm-network::host_chips` 的 5 个受治理 Rust/WASM 芯片：
  - `windows.profile.normalize`（`windows_profile_normalize`）：profile id fallback、name trim/默认 `local`、
    host trim、端口 `1..=65535` floor 或默认 `3333`、可选 `authToken`、session trim。
  - `windows.profile.validate`（`windows_profile_validate`）：host/port/session 错误码与文案表。
  - `windows.workspace.open_plan`（`windows_workspace_open_plan`）：单空 tab 替换 vs 追加。
  - `windows.workspace.close_plan`（`windows_workspace_close_plan`）：单 tab 关闭 pane、关闭活动 tab 后的 next 索引。
  - `windows.workspace.move_plan`（`windows_workspace_move_plan`）：同 pane/缺失/无 target 拒绝、源 tab 空位补空 tab、
    目标空 tab 替换决策。
  - `win/src/windows-profile-store.ts` 与 `win/src/windows-workspace.ts` 改为调用这些 WASM 芯片；
    `win/src/operators/workspace-target-chips.ts` 提供类型薄壳与策略常量。React/树结构写回仍留在 TS owner。
- Android `AndroidRouteDecisionEngine` 与 `AndroidConnectionStateMachine` 的纯策略表/判定在
  `android/native/dagpipe/src/phase2_core.rs` 中提供受治理的 4-slot Rust 编译期电路：
  - `android.connection_service.foreground_resume.chips`（5 行前台恢复表）
  - `android.connection_service.mux_error_disposition.chips`（6 条 mux 错误码分派表）
  - `android.route.bandwidth_rank.chips`（7 条路径带宽 rank 表）
  - `android.route.probe_upgrade.chips`（升级探测 rank/RTT/recent-failure 判定）
  - `android.route.fast_path_relay.chips`（relay fast-path 条件判定）
  - `android.route.host_resolve.chips`（lan/tailscale/ipv6/ipv4/rtc-direct/rtc-relay 解析表与 LAN/Tailscale/IPv4/IPv6 判定）
  - `android.connection_service.state_transition.chips`（18 条 state/event/guard 迁移表，含心跳阈值、generation active 与 retire 决策）
  - `ontology.rs` 新增 7 条 registry 与 4 条 object 规则；既有 `inspect_phase2_chips` 从 6 扩展到 13，
    compile-time graphs 断言同步为 27。
- 既有 Java `AndroidConnectionStateMachine` / `AndroidRouteDecisionEngine` 继续承担
  Android 运行态 snapshot 写回、listener 发布与 JNI 边界；Rust 电路作为其纯策略真源的受治理镜像与测试锁。

## 边界

- Windows：纯判定由 Rust/WASM owner 提供；文件存储、crypto id 生成、React 状态和 split-tree 写回仍由 TS 壳层持有。
- Android：Java 运行态 reducer 与 JNI listener 留在 Android 端；纯策略表/判定在 `phase2_core.rs` 受治理电路中维护。

## 验证门禁

- `node packages/shared/scripts/build-network-wasm.mjs`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network --lib`
- `pnpm --dir win test`
- `pnpm --dir win run type-check`
- `cargo test --manifest-path android/native/dagpipe/Cargo.toml --lib`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
