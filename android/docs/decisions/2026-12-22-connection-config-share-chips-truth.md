# Connection config share policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/connection/connection-config-share.ts` 的分享配置字段校验与动作列表
归一化策略已迁入 `rust/crates/zterm-network/src/connection_config_share.rs`，经零
host import 的 `network_wasm` 导出两条 2-chip 电路：

- `connection_share.normalize_actions`：过滤 malformed quick/shortcut action、裁剪 id/label、
  保留原始 sequence、校验 finite order 与 shortcut row (`top-scroll`/`bottom-scroll`)、
  并按 `order` 稳定排序。
- `connection_share.normalize_host`：校验 host identity（name + resolved bridgeHost），
  归一化 daemonHostId 回退 relayHostId、session/auth/relay/tailscale/ipv4/ipv6/signal/
  autoCommand trim、tags 清洗、transportMode 枚举回退 `auto`、`authType: password`、
  `pinned` 布尔化，并丢弃 password/privateKey/lastConnected 等敏感/瞬时字段。
- 模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::logic` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/connection_config_share.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `connection_share_normalize_actions` / `connection_share_normalize_host_fields`。
- `connection-config-share.ts` 只保留 URL 提取、base64url/UTF-8 编解码、JSON
  `JSON.parse` 错误文本、bridge endpoint URL 解析（调用 `bridge-endpoint.ts`）以及
  将 Rust outcome 映射回 `EditableHost` 显式 undefined 字段的编解码壳；禁止恢复 JS 侧
  第二套 action 过滤/排序或 host 字段归一化逻辑。
- 新增 `packages/shared/src/connection/connection-config-share-chips.test.ts` 覆盖 WASM
  动作过滤/排序与 host 校验/裁剪；既有 `connection-config-share.test.ts` 5 项回归通过。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`