# Connection recovery preflight policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/recovery_policy.rs` 是连接恢复 preflight 的唯一运行期策略真源，
经零 host import 的 `network_wasm` 导出三条 2-chip 电路：

- `recovery.prepare_preflight`：direct base URL 规范化（trim + 去尾斜杠）、timeout 下限 150ms /
  默认 800ms、默认 `networkKind='unknown'`。
- `recovery.filter_endpoints`：按 `RecoveryEndpointFilter` 有序表过滤空 URL、cellular 下的 LAN
  路径及私有/loopback URL，复用 `route_auth` 主机分类真源。
- `recovery.resolve_outcome`：按 direct fast-ping 成功、Relay 缺失不可达/目标离线、Relay 成功
  的优先级输出 winner 与完整 fallback/detail 字段。
- 三条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{logic, lut}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/recovery_policy.rs`
  （`RecoveryEndpointFilter` 与 `RecoveryColdPolicy` 默认值登记在
  `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo governance compile-time /
  zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增三条
  `recovery_*` 分发。
- TS 薄壳：`packages/shared/src/connection/traversal/recovery-coordinator.ts` 保留并发
  fetch/abort/Relay negotiation 编排、默认 fetch 错误处理与 direct 成功时立即返回（不等待
  Relay）的异步控制流；timeout/endpoint 过滤/winner 与错误文案决策全部经 `evalNetworkWasm`
  调用 Rust 真源。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
