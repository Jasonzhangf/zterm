# Traversal config policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/traversal_config.rs` 是 traversal 配置纯策略的唯一运行期真源，
经零 host import 的 `network_wasm` 导出八条 2-chip 电路：

- `traversal_config.resolve_path_order`：`auto` 返回默认路径优先级；显式模式下过滤未知路径、
  去重并补齐默认路径（`lan`, `rtc-direct`, `tailscale`, `rtc-relay`, `ipv4`, `ipv6`）。
- `traversal_config.normalize_transport_mode`：target 优先、settings 次之、最终回落 `auto`。
- `traversal_config.infer_direct_path`：按 tailscale → lan(private/loopback) → ipv6 → ipv4
  顺序推断直连路径，空 host 返回无路径。
- `traversal_config.is_likely_tailscale`：`.ts.net` / `tailnet` / `100.64.0.0/10` 分类。
- `traversal_config.endpoint_matches_daemon`：trim 后按 target relay/daemon hostId 与
  endpoint relayHostId 做 scope 兼容匹配。
- `traversal_config.allowed_auto_ws_candidate`：`lan`/`tailscale` 路径直接放行，其余仅允许
  `wss` 或私网/loopback/明文本地主机。
- `traversal_config.turn_ice_servers` / `direct_ice_servers`：TURN 凭据回退、TURN→STUN URL
  派生（去 query）与公共 Cloudflare STUN 注入。
- 全部模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/traversal_config.rs`；复用
  `endpoint_host.rs` 的 host 解析/私网/loopback 纯 helper（改为 `pub(crate)`）。
  cold 表登记在 `rust/bins/zterm-media-rs/src/ontology.rs`
  （`TraversalPathRule`, `TraversalStunHostRule`）与 `ChipRegistryRow`。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增八条 `traversal_config_*`。
- TS 薄壳：
  - `packages/shared/src/connection/traversal/config.ts` 删除 path order、transport mode、
    direct path、IPv6/tailscale 推断、daemon scope 匹配、auto WS allowlist、ICE server
    构造等手写分支，改经 `evalNetworkWasm`；URL 对象规范化、候选组装、缓存与错误抛出保留。
  - `packages/shared/src/connection/network-target.ts` 的 `isLikelyTailscaleHost` 改为
    WASM 薄壳，`formatTargetBadge` 保持展示映射。
- 新增 `packages/shared/src/connection/traversal/traversal-config-chips.test.ts` 覆盖
  tailscale 分类、TURN/direct ICE、路径优先级与 auto WS allowlist。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
