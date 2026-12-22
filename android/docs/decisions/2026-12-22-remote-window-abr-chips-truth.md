# Remote-window ABR & codec negotiation projection chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`packages/shared/src/remote-window/remote-window-abr-chips.ts` 原先的五个 TS
`bindTypedChips` 冷槽投影壳已全部移除，直接以对象薄壳调用既有 Rust
`zterm-network::client_abr` WASM 单真源，对应既有编译期电路：

- `net.client_abr.smooth_scale`（`abr_smooth_scale`）
- `net.client_abr.auto_route_switch`（`abr_auto_route_switch`）
- `net.client_abr.loss_attribution`（`abr_loss_attribution`）
- `net.client_abr.step`（`abr_step_phase_action`）
- `net.client_abr.codec_negotiation`（`abr_codec_negotiation`）

TS 侧五个 `ABR_*_CHIPS` / `CLIENT_CODEC_NEGOTIATION_CHIPS` 仅保留 `{ run }` 直接
`evalNetworkWasm` 薄壳，保留自定义 cold-table / thresholds 替换语义；删除重复的 TS chip
定义与五条 `remote_window_abr.*.chips` 旧登记，消除同一策略双份芯片图。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/client_abr.rs`；芯片登记继续由
  `rust/bins/zterm-media-rs/src/ontology.rs`（`ChipRegistryRow`）持有。
- Cold-table 数据、thresholds 与类型继续由 `remote-window-abr-chips.ts` 导出并保留
  `@table:decisions`；`remote-window-abr.ts` 的 ABR 采样/状态编排保持 TS shell，不扩权、
  不改 terminal buffer/renderer 真源。
- 移除 5 个重复 TS 投影电路后 strict netlist 变为
  476 circuits / 993 chips / 53 circuit-pure files。

## 验证门禁

- `pnpm --dir packages/shared exec vitest run src/remote-window`（23 files / 131 passed）
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`（0 errors, 0 warnings）
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
