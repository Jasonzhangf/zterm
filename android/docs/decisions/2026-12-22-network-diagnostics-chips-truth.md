# Network diagnostics policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/diagnostics/network-diagnostics-chips.ts` 四条纯策略已迁入
`rust/crates/zterm-network/src/network_diagnostics.rs`，经零 host import 的
`network_wasm` 导出四条 2-chip 电路：

- `diagnostics.layer_status_rollup`：聚合 layer 检查计数（passedCount / allSkipped /
  hasFail / hasWarn），查表决定 skipped/fail/warn/pass 并带出 layer title。
- `diagnostics.dns_target_classify`：根据 host 是否有效 / IP literal / custom lookup
  查表决定 DNS probe mode；URL 解析保留在 TS shell 预先产出 host。
- `diagnostics.topology_summary`：推导 relay/direct 可达谓词并查表决定三节点关系 kind，
  同时输出最快直连 probe 索引；中文关系摘要文案拼接保留在 TS 展示壳。
- `diagnostics.report_upload_route`：检查 relay WS 凭据、daemon HTTP 可达性与 HTTP
  base URL，查表决定 relay-ws-first / http-first / http-only / unconfigured。
- 模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/network_diagnostics.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `diagnostics_{layer_status_rollup,dns_target_classify,topology_summary,report_upload_route}`。
- Cold-table 数据/类型继续由 `network-diagnostics-chips.ts` 导出并保留 `@table:decisions`；
  四个 `*_CHIPS.run(...)` 只做对象映射 / URL 解析 / 摘要文案展示 + `evalNetworkWasm` 薄壳，
  保留自定义 cold-table 与 layerTitles 替换语义。移除了
  `packages/shared/src/config/chip-registry.ts` 四条旧 `.chips` 登记。
- `network-diagnostics.ts` 的探测执行与网络 IO 保持 TS shell，不扩权、不改 terminal
  buffer/renderer 真源。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（101 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files src/diagnostics`（272 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`（484 circuits / 1010 chips / 53 circuit-pure files）
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
