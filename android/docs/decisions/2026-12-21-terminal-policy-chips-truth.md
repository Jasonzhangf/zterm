# Terminal buffer policy chips truth (`zterm-terminal`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-terminal` 是终端 buffer 纯策略（gap merge/intersect、请求窗口、follow/catch-up 判定、
visible/reading gap repair、pull state 匹配、buffer head 边界、foreground resume/mark、frame assembly
校验/去重/连续性判定与过期判定）的唯一真源，通过零 host import 的 `terminal_wasm`
（`wasm32-unknown-unknown`）导出给 `packages/shared`。
对应 TypeScript 模块只保留类型声明与 `evalTerminalWasm` 薄包装，不再持有分支逻辑。

## 边界

- 纯策略 owner：
  - `rust/crates/zterm-terminal/src/terminal_planner.rs`（`// @chip:circuit-pure`，
    零 `if`/`match`，使用 `pipeline_runtime::operators::{flag_lut, lut, logic}`，冷表以
    `@table:decisions` 声明并在 `rust/bins/zterm-media-rs/src/ontology.rs` 注册）。
  - `rust/crates/zterm-terminal/src/frame_assembly.rs`（`// @chip:circuit-pure`，零 `if`/`match`，
    导出 `terminal.frame.assemble` / `terminal.frame.expire` 两条 2-chip 电路，覆盖 frame 元数据校验、
    frameKey/签名、resource limit、dense-line 校验、重复 chunk 等值比较、complete frame 连续性校验、
    expire 判定与 repair range/revision 选择）。
- WASM host：`packages/shared/src/terminal/zterm-terminal-wasm.ts`（ABI v1，零 host import，
  `packages/shared/scripts/build-terminal-wasm.mjs` 生成 gitignored base64 产物）。
- TS 薄壳：`gap-utils.ts`、`buffer-sync-planner.ts`、`gap-repair-planner.ts`、
  `buffer-sync-request-planner.ts`、`pull-state-planner.ts`、`buffer-head-state.ts`、
  `foreground-resume.ts`、`buffer-frame-assembly/session-buffer-frame-assembly.ts`
  （仅保留 `Map<number, TerminalBufferPayload>` 状态容器、chunk payload 字段投影、payload 字节统计与
  `receivedAt` 输入契约校验；所有判定走 `terminal_frame_assemble` / `terminal_frame_expire`）。
- 暂留 shell（有状态/IO 编排，不迁入零 IO crate）：
  - `buffer-frame-assembly/session-buffer-frame-assembly-state.ts` 的 ledger/epoch 容器操作；
  - `renderer/follow.ts` 的 timer/DOM scroll guard 编排；
  - `reliable-input-queue.ts` 的 timer/回调队列壳（策略已由 `reliable_input.*` chip 表持有）。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml -p zterm-terminal -p zterm-network`
- `packages/shared` terminal/connection vitest 与各端 `type-check`