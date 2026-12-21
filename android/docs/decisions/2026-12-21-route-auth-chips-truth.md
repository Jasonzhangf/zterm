# Bridge route auth policy chips truth (`zterm-network`)

日期：2026-12-21
状态：active

## 结论

`rust/crates/zterm-network/src/route_auth.rs` 是 bridge 认证失败判定与直连路由主机分类的唯一
运行期策略真源，经零 host import 的 `network_wasm` 导出五条 2-chip 电路：

- `route_auth.normalize_close_code`：数字/数字字符串 close code 归一化，非法值与非安全整数返回 `null`。
- `route_auth.is_auth_failure`：认证 close code 表、错误子串表与独立数字 token（避免 `14001`
  误命中）统一判定。
- `route_auth.extract_host`：去 scheme、取 authority、支持 bracketed IPv6 / 裸 IPv6 / hostname:port
  与可选小写归一化。
- `route_auth.classify_host`：Tailscale CGNAT/ULA/`.ts.net`、私有 LAN IPv4 与 loopback 分类。
- `route_auth.classify_direct_route`：按 `RouteAuthDirectRoute` 有序表输出 `routeKind` 与
  `traversalPath`。
- 五条电路均为 `// @chip:circuit-pure`、生产代码零手写 `if` / `match`，使用
  `pipeline_runtime::operators::{cmp, logic, lut}` 与编译期 `StaticChain`。

## 边界

- 纯策略 owner：`rust/crates/zterm-network/src/route_auth.rs`
  （`RouteAuthCloseCode` / `RouteAuthErrorSubstring` / `RouteAuthScheme` /
  `RouteAuthDirectRoute` 对象登记在 `rust/bins/zterm-media-rs/src/ontology.rs` 与
  repo governance compile-time / zero-branch circuit 清单）。
- WASM 薄壳：`rust/crates/zterm-network/examples/network_wasm.rs` 新增五条
  `route_auth_*` 分发。
- TS 薄壳：`packages/shared/src/connection/bridge-route-auth-table.ts` 仅保留兼容数据表
  （`BRIDGE_AUTH_CLOSE_CODE_TABLE`、`BRIDGE_AUTH_ERROR_SUBSTRING_TABLE`、
  `DIRECT_ENDPOINT_ROUTE_RULE_TABLE`、`ROUTE_KIND_TRAVERSAL_PROTOCOL_SPEC`）、类型与
  `evalNetworkWasm` 调用；认证 close/reason 判定、主机提取与直连路由分类不再在 JS 中执行。

## 验证门禁

- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-network`
- `cargo test --manifest-path rust/Cargo.toml --locked -p zterm-media-rs`
- `node packages/shared/scripts/build-network-wasm.mjs`
- `pnpm --dir packages/shared exec vitest run src/connection src/fsm src/files`
- `pnpm --dir packages/shared exec tsc -p tsconfig.build.json --noEmit`
- `chip-netlist build --root . --strict --require-registry --enforce-reuse --enforce-zero-branch`
- `node ./scripts/check-repo-appsdk-governance.mjs --require-appsdk-cli`
- `node ./scripts/check-v1-appsdk-governance.mjs`
