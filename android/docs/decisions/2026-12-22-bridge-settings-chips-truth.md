# Bridge settings policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/connection/bridge-settings-chips.ts` 的四条 BridgeSettings 纯策略已迁入
`rust/crates/zterm-network/src/bridge_settings.rs`，经零 host import 的 `network_wasm`
导出四条 2-chip 电路：

- `bridge_settings.server_name_normalize`：识别 endpoint-like 名称，按 stable daemon
  name / explicit name / target host / fallback 决定 server 显示名。
- `bridge_settings.server_canonical_score`：按 relay device id、host/device 匹配与
  daemon name 匹配计算 canonical score，并输出 `shouldStoreCandidate`。
- `bridge_settings.drawer_filter_mode`：session drawer filter 旧模式迁移
  (`hide-subagent → hide-worker`) 与对象/非对象输入过滤模式判定。
- `bridge_settings.default_server_resolve`：按 canonical alias / direct id /
  unique legacy endpoint / active target endpoint 优先级解析 `defaultServerId`。
- 模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/bridge_settings.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- Cold-table 数据与类型仍由 `packages/shared/src/connection/bridge-settings-chips.ts`
  导出并保留 `@table:decisions` 注解；四条 `BRIDGE_*_CHIPS.run(table, input)` 只做
  序列化 + `evalNetworkWasm` 薄壳，禁止恢复 JS 侧决策逻辑。自定义 cold-table 替换语义
  由 Rust 电路按请求内表行判定，并由 Rust 单测覆盖。
- `packages/shared/src/connection/bridge-settings.ts` / `bridge-endpoint.ts` 的
  URL/端口解析、canonical preset 合并、存储与展示逻辑继续留在 TS 壳；本次不改其公共
  API。移除了 `packages/shared/src/config/chip-registry.ts` 中已无对应实现的四条
  `.chips` 旧登记，改由 `zterm-media-rs` Rust ontology 登记新电路。
- 既有 `bridge-settings-chips.test.ts` 覆盖默认表与 cold-table 替换；Android
  `src/lib/bridge-settings.test.ts` 23 项回归保持通过。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir android exec vitest run src/lib/bridge-settings.test.ts`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`