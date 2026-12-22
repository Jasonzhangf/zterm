# Harmony governance and iOS host contract chips truth

日期：2026-12-22
状态：active

## 结论

- HarmonyOS 正式纳入全仓 AppSDK 治理：新增 `harmony/.appsdk/project.json`（`project_id = zterm-harmony`）、
  `harmony/.appsdk/requirements.json`、`harmony/src/{skeleton,operators,config}`，并加入
  `scripts/check-repo-appsdk-governance.mjs` 的 `ALL_GOVERNED_APPSDK_UNITS` 与 `REPO_SOURCE_TREES`。
- HarmonyOS 运行态仍由 `harmony/entry/src/main/ets/pages/Index.ets` 的 ArkWeb Stage 壳持有（本地源拦截、SuperHub
  拖拽资源与 `KeyboardBridge`）；`harmony/src` 只登记已治理的 shell 契约与 Ontology（`HarmonyStageShell` / `HarmonyDropEntry`）。
- iOS host 纯策略迁入 `zterm-network::host_chips` 的 5 个受治理 Rust/WASM 芯片：
  - `ios.host.lifecycle_signal`（`ios_host_lifecycle_signal`）：按冷表检验 host/device 生命周期信号；
  - `ios.device.app_state`（`ios_device_app_state`）：AppState 缺失、前后台与低电量阈值投影；
  - `ios.ime.project_context`（`ios_ime_project_context`）：`keyboardHeight` 非负安全整数校验与输入模式映射；
  - `ios.permissions.validate`（`ios_permissions_validate`）：permission kind/state 表校验；
  - `ios.host.control_payload`（`ios_host_control_payload`）：递归扫描业务 payload 中的 control metadata key 及路径。
  - `packages/ios-host/src/operators/host-validation-chips.ts` 提供 6 个带冷表的类型薄壳常量；
    `ios-device-lifecycle.ts`、`ios-permissions.ts`、`ios-ime.ts`、`ios-host-contract.ts` 调用 WASM 芯片，
    TypeScript 只保留 JSON 解析、必填字段存在性与错误抛出边界。
- `rust/bins/zterm-media-rs/src/ontology.rs` 新增 5 条 iOS registry；`network_wasm.rs` 新增 5 个 op dispatch。

## 边界

- iOS host：JSON wire 解码仍在 TS 边界，所有可枚举枚举/阈值/键集判定归 `host_chips.rs`。
- Harmony：ArkTS 模块不直接加载 WASM；ArkWeb 壳的输入/资源通路仍是其唯一运行态 owner，治理单元只锁定边界与契约。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network --lib`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/ios-host run test:all`
- `pnpm --dir packages/ios-host run type-check`
- `appsdk verify harmony` 与 `appsdk requirements verify harmony`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
