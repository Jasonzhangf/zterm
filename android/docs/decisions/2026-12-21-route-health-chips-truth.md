# Traversal route-health cache policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/route_health.rs` 是 traversal route-health 缓存策略的唯一运行期
真源，经零 host import 的 `network_wasm` 导出五条 2-chip 电路：

- `route_health.build_key`：scope/candidate key 构造，保留 legacy 三段 key，显式
  `networkGeneration` 追加 `g<max(0, floor(gen))>` 隔离桶。
- `route_health.is_expired`：普通失败使用 `min(ttlMs, 1000)` 短熔断 TTL，`auth-failure` 与
  `success` 使用完整 TTL，严格 `>` 判定。
- `route_health.matches_scope`：按 key 前两段与规范化 account/daemon scope 匹配。
- `route_health.smooth_rtt`：仅对未过期 success 的历史 RTT 做 `0.7*prev + 0.3*next` 平滑并
  floor/clamp，无新样本时继承旧值。
- `route_health.failure_status`：`authFailure` 选择 `auth-failure` / `failure`。
- 五条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/route_health.rs`
  （`RouteHealthColdPolicy` 默认常量与芯片登记在 `rust/bins/zterm-media-rs/src/ontology.rs`
  与 repo governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增五条
  `route_health_*` 分发。
- TS 薄壳：`packages/shared/src/connection/traversal/route-health-cache.ts` 保留 Map
  storage、localStorage 持久化/恢复校验、locale 排序与时钟注入；key、过期、scope 匹配、
  RTT 平滑与失败状态全部经 `evalNetworkWasm` 调用 Rust 真源。
- 新增 `packages/shared/src/connection/traversal/route-health-cache.test.ts` 覆盖 legacy /
  generation key、RTT 平滑、失败短 TTL、auth-failure 长 TTL 与 scope 过滤。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
