# Bridge endpoint policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/connection/bridge-endpoint.ts` 的 bridge host/port 归一化策略已迁入
`rust/crates/zterm-network/src/bridge_endpoint.rs`，经零 host import 的 `network_wasm`
导出两条 2-chip 电路：

- `bridge_endpoint.normalize_port`：有效正数向下取整，其余（0/负数/NaN/缺失）回退
  cold policy 默认端口 `3333`。
- `bridge_endpoint.resolve_plain`：裁剪 host、解析 `[ipv6]:port` / 单冒号 `host:port`
  内嵌端口并归一化、组装 `displayEndpoint` 与小写 `key`；空 host 输出 `:port`。
- 模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/bridge_endpoint.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `bridge_endpoint_normalize_port` / `bridge_endpoint_resolve_plain`。
- `bridge-endpoint.ts` 只保留 `ws://` / `wss://` 显式 URL 的 WHATWG `URL` 解析、
  pathname 拼装与 parseError 文本捕获壳；普通 host/port 解析与归一化禁止恢复 JS 侧
  第二套逻辑。`resolveEffectiveBridgePort` / `resolveNormalizedBridgeHost` /
  `formatBridgeEndpointLabel` / `buildBridgeEndpointKey` 公共 API 不变。
- 新增 `packages/shared/src/connection/bridge-endpoint-chips.test.ts` 覆盖普通 host、
  ipv6、空 host 与 URL branch；Android `bridge-settings.test.ts` 23 项回归通过。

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