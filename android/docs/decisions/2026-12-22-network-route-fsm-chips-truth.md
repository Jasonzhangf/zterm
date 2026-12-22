# Network route FSM cold-slot projection chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/remote-window/network-route-fsm-chips.ts` 原先的四个 TS `bindTypedChips`
冷槽投影壳已全部移除，直接以对象薄壳调用既有 Rust `zterm-network::client_route` WASM
单真源；并新增编译期 2-chip 电路：

- `net.client_route.candidate_selection`：`client_filter_available_candidates` +
  `client_select_best_scored_client_candidate`，将 EWMA 候选筛选/打分纳入
  `#[compile_chips(typed)]` + `StaticChain::bind_chips`，WASM `route_select_best_candidate`
  改为通过该电路执行。
- 既有 Rust 电路继续作为唯一真源：`net.client_route.ice_policy`（`route_ice_policy`）、
  `net.client_route.path_classify`（`route_path_classify`）、
  `net.client_route.transition`（`route_transition_plan`）。
- TS 侧四个 `NETWORK_ROUTE_*_CHIPS` 仅保留 `{ run }` 直接 `evalNetworkWasm` 薄壳，
  保留自定义 cold-table 替换语义；删除重复的 TS chip 定义与四条
  `network_route.*.chips` 旧登记，消除同一策略双份芯片图。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/client_route.rs`；新增芯片登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）。
- Cold-table 数据/类型继续由 `network-route-fsm-chips.ts` 导出并保留 `@table:decisions`；
  `network-route-fsm.ts` 的 FSM 状态机编排保持 TS shell，不扩权、不改 terminal
  buffer/renderer 真源。
- 迁除 4 个 TS 投影电路、新增 1 个 Rust 编译期电路，strict netlist 变为
  481 circuits / 1003 chips / 53 circuit-pure files。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`（101 passed）
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`（128 passed, 3 ignored）
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files src/diagnostics src/remote-window`（403 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
