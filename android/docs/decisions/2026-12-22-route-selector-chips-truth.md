# Traversal route selector policy chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/connection/traversal/route-selector.ts` 的 traversal 候选评分、
健康成本、同层排序与 cellular LAN 回避策略已迁入
`rust/crates/zterm-network/src/route_selector.rs`，经零 host import 的 `network_wasm`
导出 2-chip 电路 `route_selector.select_route`：

- `route_selector.select_route`：在唯一 Rust 真源中完成路径优先级规范化（委托
  `traversal_config` 默认优先级表）、路径 tier（`ipv4`/`ipv6` 同家族取最小编号）、
  route-health 成本（unknown 20 / success -1000 + floor(rtt/10) 封顶 100 /
  failure 500 / auth-failure 900）、`selectable` 判定（无健康记录或 success）、
  `networkKind === 'cellular'` 时优先回避 LAN、以及
  `(tierCost, healthCost, priorityIndex, endpoint)` 的最小候选选择。
- 模块顶部 `// @chip:circuit-pure`，生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/route_selector.rs`；芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）与 repo governance
  compile-time / zero-branch circuit 清单。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增
  `route_selector_select_route`。
- TS 薄壳：`packages/shared/src/connection/traversal/route-selector.ts` 只保留
  `healthCache.get()` 查询、候选/健康记录序列化、WASM 调用以及按 `selectedIndex`
  回填原始 `TraversalPlanCandidate` 引用与 health record 身份；禁止恢复 JS 侧第二套
  评分、tier、health-cost 或选择排序逻辑。
- `packages/shared/src/connection/traversal/policy.ts` 的
  `normalizeTraversalPathPriority` 改为调用 `traversal_config_resolve_path_order`
  WASM 薄壳；`DEFAULT_TRAVERSAL_PATH_PRIORITY` 仅保留兼容导出数据。
- 新增 `packages/shared/src/connection/traversal/route-selector-chips.test.ts` 覆盖
  默认优先级、WASM health cost/identity 保留与 cellular LAN 回避；既有 Android
  `src/lib/traversal/route-selector.test.ts` 14 项回归保持通过。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir android exec vitest run src/lib/traversal/route-selector.test.ts`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`