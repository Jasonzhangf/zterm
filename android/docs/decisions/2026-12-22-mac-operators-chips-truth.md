# macOS operator chips truth (`zterm-network`)

日期：2026-12-22
状态：active

## 结论

`mac/src/operators/` 下 11 个 legacy `bindTypedChips` 文件、共 47 条电路已迁入
`rust/crates/zterm-network/src/mac_chips.rs`，由 `network_wasm` 导出 47 个
`mac_*` 句柄（Value 桥接，`MacValueRequest { table, input }`）。冷表（数组或
policy 对象）随请求传入，保留运行时覆盖能力。

- App shell（6）：OTA 进度与检查、布局恢复、host 草稿保存、tab runtime ensure、shared workspace 路由。
- Settings menu（2）：File Hub 视图、Profile 同步视图。
- Quickbar（3）：快捷短语路由、按钮动作、拖拽提交。
- Remote rail（4）：来源 label、动作路由、状态 tone、视频选项 patch。
- Remote window client（7）：ICE candidate allow、ICE path label、transport recovery、stream start mode、silent recovery、targets catalog、stop settlement。
- Remote window stage（4）：viewport 几何、拦截快捷键、菜单 anchor 样式、slot crop。
- UI hierarchy（4）：pane micro-header、dual switcher route、四角胶囊、input corner tab。
- Workbench model（8）：tab close/connection open/tiled sync/target resolve/app tab lifecycle/pane mutation/pane split/tab move。
- Workspace store（4）：tree upgrade、tab creation/open/close。
- Bridge envelope（1）：bridge frame 准入与 payload 对象回退。

Mac TS 文件仅保留 `evalNetworkWasm` 薄壳与 `WasmMacChip` 接口；React/CSS 之外的宿主状态、
窗口、时钟、存储与鼠标键盘副作用仍留在 Mac 客户端。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/mac_chips.rs`。
- WASM dispatch：`rust/crates/zterm-network/examples/network_wasm.rs`。
- ontology/registry：`rust/bins/zterm-media-rs/src/ontology.rs`、`packages/shared/src/config/chip-registry.ts`。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs --bin zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir mac exec vitest run src/operators`
- `pnpm --dir mac exec tsc --noEmit`
- `python3 ~/.agents/skills/table-driven-architecture/scripts/table_tool.py audit --root packages/shared/src --live --check-code --strict`
- `~/.local/bin/chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-v1-appsdk-governance.mjs`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `pnpm run verify:ci`
