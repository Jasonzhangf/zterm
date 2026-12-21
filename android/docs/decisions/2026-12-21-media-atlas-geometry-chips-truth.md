# Workspace Atlas geometry chips truth (`zterm-media-rs`)

日期：2026-12-21
状态：active

## 结论

`rust/bins/zterm-media-rs/src/workspace_atlas_chips.rs` 是 Workspace Atlas 瓦片几何的唯一真源：
`media.atlas.primary_secondary_tiles`（1+4 主窗全分辨率 + 四分之一预览条带、even 对齐、
4K 包络降采样与中心对齐归一化 slot）与 `media.atlas.uniform_native_tiles`
（按成员数评估候选网格、选最大 uniform fit scale、降采样适配包络）。
`workspace_atlas.rs` 的 `compute_primary_secondary_tiles` / `compute_uniform_native_tiles`
保留为输入组装与 Atlas 投影薄壳。

## 边界

- 纯策略 owner：`rust/bins/zterm-media-rs/src/workspace_atlas_chips.rs`
  （`// @chip:circuit-pure`，零 `if`/`match`，2 条 2-chip 电路；
  `ATLAS_SECONDARY_GRID_RULES` / `ATLAS_UNIFORM_GRID_RULES` / `ATLAS_ENVELOPE_RULES`
  以 `@table:decisions` 声明并在 `rust/bins/zterm-media-rs/src/ontology.rs` 注册对象与
  ChipRegistryRow）。
- 薄壳：`workspace_atlas.rs` 的 `atlas_from_layout` 与两个 compute wrapper。
- 暂留 shell：`decide_atlas_packing_mode`（已有声明式规则表）、`catalog_grant`（JSON IO 解析）、
  `prepare` / focus / encoder key 编排。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-media-rs`
