# Desktop-stage pack policy chips truth (`zterm-media-rs`)

日期：2026-12-21
状态：active

## 结论

`rust/bins/zterm-media-rs/src/stage_pack_chips.rs` 是桌面舞台非重叠窗口排布策略的唯一真源：
`media.stage.pack_row_major`（严格行优先、按实际窗口尺寸推进 cursor 并在越界时转入 overflow）与
`media.stage.pack_fixed_slots`（按历史固定 slot 排序、只对右/下邻居做最小 nudging、保留空槽不回收）。
`virtual_stage.rs` 的 `pack_non_overlapping_row_major` / `pack_fixed_slots_non_overlapping`
保留为类型转换与结果投影的薄壳。

## 边界

- 纯策略 owner：`rust/bins/zterm-media-rs/src/stage_pack_chips.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`，2 条 2-chip 电路；
  `STAGE_PACK_RULES` 以 `@table:decisions` 声明并在
  `rust/bins/zterm-media-rs/src/ontology.rs` 注册对象与 ChipRegistryRow；
  Windows 的 `top_menu_margin=0` 通过 `WINDOWS_STAGE_PACK_RULES` 冷表由壳层选择）。
- 薄壳：`virtual_stage.rs` 的 `to_stage_pack_layout` / 两个 pack wrapper 只做输入组装与结果映射。
- 暂留 shell：`compute_slot_rect` 与 `virtual_stage.rs` 中其它舞台编排、
  `workspace_atlas.rs` 的 primary/uniform tile 几何仍待后续批次迁移。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-media-rs`
