# Traversal endpoint host policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/endpoint_host.rs` 是连接遍历 endpoint 主机解析与 LAN/loopback
分类的唯一运行期策略真源，经零 host import 的 `network_wasm` 导出四条 2-chip 电路：

- `endpoint_host.parse`：trim、去 scheme、取 authority（去 userinfo/path/query）、bracketed IPv6
  去括号、单冒号端口剥离、失败时按首个冒号前片段回退并小写。
- `endpoint_host.private_lan`：四段 IPv4 校验后判定 `10/8`、`127/8`、`169.254/16`、
  `172.16/12`、`192.168/16`。
- `endpoint_host.loopback`：`::1`/`[::1]`/全零 IPv6 原始命中，解析后 `localhost`、
  `.localhost` 后缀、`::1` 或 `127.x.x.x` 命中。
- `endpoint_host.split_port`：委托 AppSDK `parse_gate::split_host_port` 严格解析裸 host / `host:port` / `[IPv6]:port` 并校验端口范围，输出去括号 host 与可选 port。
- loopback token/suffix 使用 `@table:decisions` 冷表；四条电路均为 `// @chip:circuit-pure`、
  生产代码零手写 `if` / `match`，使用 `pipeline_runtime::operators::{logic, lut}` 与编译期
  `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/endpoint_host.rs`
  （`EndpointHostLoopbackToken` / `EndpointHostLoopbackSuffix` 登记在
  `rust/bins/zterm-media-rs/src/ontology.rs` 与 repo governance compile-time /
  zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增四条
  `endpoint_host_*` 分发。
- TS 薄壳：`packages/shared/src/connection/traversal/endpoint-host.ts` 仅保留
  `parseEndpointHost` / `isPrivateLanIpv4Host` / `isLoopbackHost` 签名并调用
  `evalNetworkWasm`；平台 WebSocket/fetch 编排仍归 traversal shell。
- 新增 `packages/shared/src/connection/traversal/endpoint-host.test.ts` 覆盖解析、私网 IPv4 与
  loopback 分类。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
