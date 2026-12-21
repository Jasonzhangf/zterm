# Media encoder and stage FSM chips truth (`zterm-media-rs`)

日期：2026-12-21
状态：active

## 结论

`rust/bins/zterm-media-rs/src/encoder_fsm.rs` 与 `rust/bins/zterm-media-rs/src/stage_fsm.rs`
是编码器生命周期/ROI 策略与桌面舞台 slot 归属/回收策略的唯一真源，均已升级为
`// @chip:circuit-pure`、零 `if`/`match` 的 compile-time 两 chip 电路：

- `media.encoder.lifecycle`：`resolve_encoder_transition` 通过
  `pipeline_runtime::operators::lut::lookup_unique` + `logic::and` 选择唯一转换行，
  `finalize_encoder_transition` 计算实际 ROI bitrate/fps/gop 输出。
- `media.stage.slot_assignment`：`resolve_stage_admission` 通过 `lut::lookup_unique`
  选择 reuse/vacant/reclaim 策略并执行冷表 reclaim 规则，
  `build_stage_registration` 生成下一份 registration 与 sequence。

## 边界

- 编码器表仍由 `ENCODER_TRANSITIONS`（`@table:decisions object=EncoderLifecycle`）持有，
  测试可克隆/改写规则表验证 `TABLE_RULE_AMBIGUOUS`、`unhandled encoder transition`
  与未执行副作用契约；`apply_with` 是调用 chip pipeline 的薄壳。
- 舞台表仍由 `STAGE_ASSIGN_TRANSITIONS`（`@table:decisions object=StageCapacity`）持有，
  `StageMemory` 继续拥有 HashMap 状态与从 legacy 迁移后的写回；
  `StageAssignmentColdPolicy` 允许测试覆写 reclaim rank/eligible。
- 两个文件已加入 `scripts/check-repo-appsdk-governance.mjs` 的
  compile-time chip 与 zero-branch circuit 清单；ChipRegistryRow 登记在
  `rust/bins/zterm-media-rs/src/ontology.rs`。

## 验证门禁

- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`