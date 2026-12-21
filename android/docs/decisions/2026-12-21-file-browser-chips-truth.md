# File browser policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/file_browser.rs` 是文件浏览器路径与预览策略的唯一运行期策略真源，
经零 host import 的 `network_wasm` 导出五条 2-chip 电路：

- `file_browser.normalize_path`：POSIX/相对路径分隔符归一化、`.`/`..` 折叠与根路径保持。
- `file_browser.join_path`：仅接受相邻子项名，拒绝空名及包含 `/` 或 `\` 的非法子项名。
- `file_browser.parent_path`：根路径/当前目录/单段相对路径返回 `null`，其余返回父目录。
- `file_browser.extension`：大小写归一化后的末段扩展名；点开头隐藏文件不视为扩展名。
- `file_browser.preview_decision`：目录/二进制/未知类型/大文本确认/文本预览的有序判定表，
  文本扩展名、文本文件名与二进制扩展名事实均来自 `@table:decisions` 冷表。
- 五条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/file_browser.rs`
  （`FileBrowserToken` / `FileBrowserPreview` 对象登记在
  `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo governance compile-time /
  zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增五条
  `file_browser_*` 分发。
- TS 薄壳：`packages/shared/src/files/file-browser-core.ts` 保留类型、默认大文本阈值常量、
  `sortFileBrowserEntries`（依赖宿主 `localeCompare` 排序语义）与
  `projectFileBrowserDirectoryResult`（provider 结果适配）；路径/扩展名/预览决策全部经
  `evalNetworkWasm` 调用 Rust 真源，不再在 JS 中执行扩展名集合、路径折叠或预览分支。
- 平台文件系统读取（Electron IPC / daemon / Android）仍归各平台 IO owner，不进入本芯片模块。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
