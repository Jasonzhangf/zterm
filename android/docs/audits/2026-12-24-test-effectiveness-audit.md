# 测试有效性与实证验证审计（2026-12-24）

本次从零审计仓库测试：不先看“写了多少测试”，而是逐项核对 **测试是否被执行、执行结果是否真实、断言是否触及生产行为、实证 proof 是否真的能防止伪证**。前一轮实证流程收尾见 `2026-12-24-empirical-verification-audit.md`，本文聚焦测试本身的有效性与 CI 覆盖。

## 结论

1. **主要问题不是测试数量不足，而是大量测试从未执行。** Harmony、Rust workspace、Android Java/Java Script、CLI script 测试都有现成用例，但 CI 只跑了其中一小部分；未执行区域已经出现真实漂移（3 个 Harmony 测试失效、1 个 Rust 测试无法编译、1 个 Android fixture 缺文件）。
2. **存在伪测试与占位跳过。** Android 有测试文件完全不 import 生产代码，只断言本地字面量；另有整文件 `it.skip` 的 TODO 占位和历史 localStorage 模型报废后残留的 skipped 套件。
3. **Empirical proof 校验此前只校验元数据。** 构造一个只有 `schemaVersion/feature/ok/evidenceKinds` 的空 proof 即可通过 `validate_evidence_dir`，没有验证 action/response/readback 的实际字段和值；`daemon-app-lease` 也没有在 heartbeat 后读回 `appsCount`。
4. **本轮已补齐执行链路并加固门禁。** 新增 `test:harmony`、`test:android-scripts`、全量 CLI script 测试、Rust workspace CI 测试、完整 Gradle Java 单测，以及 `check-test-effectiveness.mjs` 静态测试有效性门禁；empirical validator 增加 5 个 feature 的语义断言和 10 个 mutation 负向测试。

## 审计方法与范围

- 扫描 678 个 JS/TS 测试文件；逐一对照 `.github/workflows/ci.yml`、`.github/workflows/cli-platform.yml`、各包 `package.json`、Android Gradle 脚本与 Rust workspace。
- 对每个测试套件分别执行“本地不带过滤运行”，确认它在干净 checkout 下真实结果，而不是只看 CI 配置。
- 对 empirical harness 同时做正向执行（真实 daemon + 隔离 tmux）和 proof 篡改负向验证。
- 扫描测试代码中的 `.only`、直接 `.skip/.todo`、恒真断言以及仅依赖测试框架的“自指测试”。

## 发现与修复

| 区域 | 审计发现 | 风险 | 修复与结果 |
| --- | --- | --- | --- |
| Harmony | CI 只跑 `version-linkage.test.mjs`；其余 5 个 Node 测试文件、`theme-bridge.test.tsx`、`tsc` 均未执行；`container.test.mjs` 3 个 KeyboardBridge 断言仍按旧 `showRemoteIme` 流程编写，与当前“优先进 ArkWeb `showTextInput`、失败再 fallback native attach”不一致 | Harmony 输入法/主题/Web 资源回归无法被 CI 发现 | 重写 `KeyboardBridge` 测试覆盖当前 `showTextInput` 优先、`attachWithUIContext`/`attach` fallback、generation 过期清理、流式预览与 shadow cursor；`theme-bridge` 改为基于 `import.meta.url` 定位并移除脆弱源码计数；新增根脚本 `test:harmony`，CI `mobile` job 构建 Harmony Web 后执行 25 个 Node + 5 个 Vitest 测试和 `tsc`，全部通过 |
| Harmony 版本 | `platform.test.mjs` 暴露 tracked `harmony/AppScope/app.json5` 仍是 `0.1.6.3720`，而 `android/.build-meta.json` 已到 `3762` | 测试此前未执行，版本漂移长期隐藏；不改版本则 Harmony 构建本身也会失败 | 执行 `sync-version.mjs` 同步为 `0.1.6.3762 / 1100037620`，纳入测试先行修复 |
| Rust workspace | CI `rust` job 只跑 `zterm-core`；Mac job 仅跑 `zterm-webrtc`、`zterm-media-rs` 的 `--lib --bins`，workspace 其他 crate 与 `tests/` 集成测试未跑；`zterm-input` macOS 测试调用 `point_in_rect` 未导入，实际无法编译 | 测试编译错误与集成测试回归可在 CI 外长期存在 | `rust/crates/zterm-input/src/macos/ax_window.rs` 补 `point_in_rect` 导入；CI `rust` job 增加 `zterm-protocol`、`zterm-input`、`zterm-network`、`zterm-terminal`、`zterm-capture-vt` 的 lib/bins 测试；Mac job 改为全量 `rust/Cargo.toml --lib --bins --tests`；本地全量 478 passed / 5 ignored（首次运行时暴露 `zterm-media-rs --test registration` 8s 启动等待偶发超时，已提高到 30s 并把子进程退出状态写入失败信息） |
| 平台矩阵执行缺口 | `packages/daemon-lite` 的 `cargo test` 只在 macOS job 执行，Linux `rust` job 完全遗漏该包；Windows job 不运行 Rust，`packages/daemon-lite` 的 `#[cfg(windows)]` 用例以及 `zterm-input` / `zterm-capture-vt` / `zterm-clipboard` 的 Windows 平台分支从未在 CI 执行；`handles_mux_hello_and_ping_and_list_sessions` 依赖宿主机既有 tmux `main` 会话，干净 Linux runner 必然失败 | Linux/Windows 平台回归可长期存在；daemon-lite 与 Windows 原生策略只有在 macOS 上通过，不能证明目标平台行为；测试本身依赖外部 tmux 状态 | `ci.yml` 的 Linux `rust` job 增加 `cargo test --locked --manifest-path packages/daemon-lite/Cargo.toml`；新增 `Windows native operator tests` job（`windows-latest`，Rust + dagpipe-sdk）执行 daemon-lite 与 `zterm-input` / `zterm-capture-vt` / `zterm-clipboard` 的 lib/bins 测试，并把结果纳入 `CI Gate`；`PtyManager` 增加仅测试可见的 `new_native_for_test()` 隔离宿主 tmux，mux 协议测试改为使用它；Windows job 启用 `CARGO_NET_GIT_FETCH_WITH_CLI` + `core.longpaths` 以绕开 Cargo libgit2 的 260 字符路径限制；Windows runner 首次编译即暴露 `#[cfg(windows)]` 的 `remote_window_catalog` 测试仍把 `RelaySignalPayload` 当 JSON 索引，改为解析 `Value`/`RawJson` 后通过；macOS job 继续保留 macOS 专属测试。本地 macOS `cargo test packages/daemon-lite`：62 passed |
| Android Java | `src/test/java/com/zterm/android/` 有 13 个测试类，但 CI 的 native gate 只跑其中 3 个，file-transfer gate 只跑 1 个，9 个类从未执行 | 连接、策略表、IME anchor、存储读写等 Java 逻辑失去回归保护 | `run-android-connection-service-native-gate.sh` 去掉 `--tests` 过滤，执行完整 `app:testDebugUnitTest assembleDebug`；本地 13 个测试类全部通过，`BUILD SUCCESSFUL` |
| Android scripts | 10 个 `.test.mjs` 中 `verify-web-assets-version.test.mjs` 走 Vitest，其余 9 个 Node 测试基本未接入；`prepare-daemon-npm-package.test.mjs` fixture 缺 `support/zterm-media-rs` 导致真实失败 | 打包/版本/预构建脚本回归只能等发布时才暴露 | fixture 补 `support/zterm-media-rs`；新增 `test:android-scripts` 覆盖 7 个可通过的门禁脚本测试（28 tests pass，含 legacy release fail-closed 与生产树拒绝测试），接入 Android CI job |
| Android 遗留 release 测试 | `prepare-global-daemon-release.test.mjs` 仍指向已删除的 `android/src/server/terminal-config-command.ts` 与 legacy Node daemon `src/server/server.ts` | 遗留 release 脚本与测试不可运行；同时 `prepare-daemon-platform-release.test.mjs` 自行创建 `src/server/*.ts` fixture，掩盖了生产脚本真实输入不存在的事实 | 2026-12-25 增加 legacy source fail-closed guard 与真实生产树拒绝测试，并把测试接入 `test:android-scripts`；Rust daemon 打包迁移仍为后续债务，详见“剩余 Gap” |
| CLI scripts | `packages/cli/package.json` 的 `test` 只显式跑 `scripts/independent-release.test.mjs`，其余 9 个 script 测试（99 tests）完全未执行；`rtc-fixture.test.mjs` 在 Windows 上断言 POSIX `0600` mode 会误报 | CLI 黑盒/安装/平台脚本回归无法进 CI；跨平台测试本身脆弱 | `test` 改为 `node --test "scripts/*.test.mjs"`（Node 22 内部展开 glob），一次覆盖全部 99 tests；为 POSIX mode 断言加 `process.platform !== 'win32'` 保护；`cli-platform.yml` 的三平台矩阵会执行，本地 99 passed |
| 伪测试/跳过占位 | `terminal-header-pane-menu.test.tsx` 完全不 import 生产代码，4 个测试只断言本地数组/对象/字符串字面量；`terminal-pane-error-scope.test.tsx` 整文件 3 个 `it.skip` TODO 占位；`App.android-ime-input-loop.test.tsx` 仅剩 2 个 skipped 测试且依赖已移除的 localStorage open-tab 模型；`node-contract.test.ts` 有 `expect(true).toBe(true)` 占位 | 绿灯数字虚高，实际零行为验证；长期 skipped 掩盖已废弃模型 | 删除前三个无生产价值的测试文件（约 700 行）；`node-contract.test.ts` 保留 `@ts-expect-error` 编译期契约并移除恒真断言；新增 `scripts/check-test-effectiveness.mjs` 及 6 个自测，禁止直接 `.only/.skip/.todo`、恒真断言和“只 import 测试框架”的自指测试文件，并接入 `verify:local` |
| Empirical proof | `validate_evidence_dir` 只检查 proof 顶层元数据；`daemon-app-lease` heartbeat 后没有再次读 `health.appsCount`；`verify-zterm-harness.test.mjs` 只有一个最小 proof 正例和一个 evidenceKinds 负例 | 任何伪造/残缺 proof 都能通过 cleanup/smoke 校验；heartbeat 重复注册无读回验证 | 增加 `validate_feature_proof` 对 5 个 feature 校验响应字段、状态码、数量变化和 readback 值；daemon-app-lease driver 增加 `healthAfterHeartbeat` 读回断言；harness 测试扩展到全量 5 proof 正例 + 10 个 mutation 负例；真实 `pnpm run verify:empirical` 跑通，cleanup 返回 `proofCount: 5`、`orphansRemaining: 0`、`portReleased: true`、`evidenceSurvived: true` |

## 验证记录

- `pnpm run test:harmony`：25 Node tests + 5 Vitest tests passed + `tsc` passed（含 Harmony Web build）。
- `cargo test --locked --offline --manifest-path rust/Cargo.toml --lib --bins --tests`：478 passed，5 ignored（2 个 `zterm-capture-vt`、3 个 `zterm-media-rs`）。
- `cargo test ... -p zterm-protocol -p zterm-input -p zterm-network -p zterm-terminal -p zterm-capture-vt --lib --bins`：267 passed，2 ignored。
- `bash android/scripts/run-android-connection-service-native-gate.sh`：Android `testDebugUnitTest` 全 13 类通过 + `assembleDebug` 成功。
- `pnpm --dir android run test:android-scripts`：28 passed。
- `pnpm --dir packages/cli test`：Vitest 43 files / 400 passed（1 skipped），TSX 22 passed，script tests 99 passed。
- `pnpm --dir android exec vitest run --reporter dot`：386 files passed（1 skipped），4177 tests passed（1 skipped）。
- `pnpm --dir android run type-check`、`pnpm --dir packages/shared exec vitest run src/terminal/node-contract.test.ts`：通过。
- `pnpm run test:repo-layout`：通过。
- `pnpm run test:empirical-verification`：静态门禁通过，`verify-zterm-harness.test.mjs` 8 tests passed。
- `pnpm run test:test-effectiveness`：静态门禁通过（676 files scanned），7 tests passed。
- `pnpm run verify:empirical`：launch/doctor/drive/cleanup 全链路通过，5 个 proof 全部通过语义校验。

## 剩余 Gap（2026-12-25 复核更新）

1. **Legacy Node daemon release 路径已 fail-closed，但仍待 Rust daemon 打包迁移**：`prepare-global-daemon-release.sh` 与 `prepare-daemon-platform-release.mjs` 在检测到 #244 已删除的 `src/server/server.ts` / `src/server/terminal-config-command.ts` 时，立即报明确错误并拒绝产出伪 release；`prepare-global-daemon-release.test.mjs` 已加入 `test:android-scripts` 并在全平台执行，断言 fail-closed（同时保留 macOS 15.0 deployment target 的源级约束检查）。等 Rust daemon 打包链路上线后应删除该 guard 并替换为真实入口测试。
2. **Release fixture 掩盖问题已收敛**：`prepare-daemon-platform-release.test.mjs` 新增真实生产树测试，断言当前缺失 legacy 源时必须拒绝 staging，且不能留下输出目录；fixture 用例继续覆盖平台内各目标产物的逻辑。生产输入缺失不再静默通过。
3. **Rust ignored 测试原因已强制门禁**：当前 5 个 ignored 测试（`zterm-capture-vt` 2 个、`zterm-media-rs` 3 个）均已带非空 `#[ignore = "原因"]`；`scripts/check-test-effectiveness.mjs` 现在扫描全部 `.rs`，任何裸 `#[ignore]` 或空原因都会失败，并增加自测；live repository 检查返回 `rustIgnoredTests >= 5`。
4. **iOS 视觉测试仍是手工脚本**：`ios/tests/home.sh` 依赖外部截屏 + `tesseract` OCR，没有自动截图夹具，不属于可自动执行的测试门禁；保持为手工设备/模拟器验收项，不计入自动覆盖。
5. **环境门控用例依赖外部环境**：`android/src/components/tmux/TmuxSessionPickerSheet.loopback.test.tsx` 需要本机已安装的 Herdr 与 `ZTERM_HERDR_LOOPBACK_TOKEN`；默认 Vitest 跳过是合理的环境门控，但共享 CI/当前 nightly 不提供 Herdr，需在具备真实环境的机器上单独执行并留存证据。报告中旧的 `application-liveconsumer.test.ts` 引用已不存在，应忽略。
6. **Windows CLI script tests 已通过真实 runner 验证**：后续 `CLI Platform` 全绿（含 win32-x64、windows remote CLI、三平台安装矩阵），`CI` 全绿（含 macOS desktop、Android、Rust/DAGpipe/Empirical），PR #883 已合并 `main`；该项不再作为 Gap。
7. **L5 真机/打包验收**：继续由 `zterm-mobile-dev`、`zterm-mac-dev`、`zterm-windows-dev` 与 `verify:l5` 负责，daemon smoke 与单测不能替代。

## 2026-12-25 后续关闭记录

- `pnpm --dir android run test:android-scripts`：28 passed，新增 legacy release fail-closed 测试已接入 Android script gate。
- `node --test android/scripts/prepare-global-daemon-release.test.mjs android/scripts/prepare-daemon-platform-release.test.mjs`：13 passed。
- `node --test scripts/check-test-effectiveness.test.mjs`：7 passed；`node scripts/check-test-effectiveness.mjs`：676 test files scanned，0 errors，Rust ignored 测试全部记录原因。

## CI 回验补记（合并 main 后）

- 合并最新 `main` 后 `android/.build-meta.json` 为 `3776`，再次执行 `sync-version.mjs`，Harmony 版本同步为 `0.1.6.3776 / 1100037760`。
- Android 的 `test:android-scripts` 没有直接写进 workflow，而是纳入 `run-prebuild-gates` 的 grouped gate，保持 CI Android 测试入口单一；Rust CI job 补齐 `dagpipe-sdk` 链接；CLI Linux job 显式重建 `node-pty`，staging 时兜底复制 native 文件。
- CI 全量 Android Vitest 暴露 `standby-mux` 在释放仍在 CONNECTING 的 WebSocket 时移除 `onerror` 导致 Node/ws 异步 error 未捕获；已保留 no-op error sink，并增加确定性回归测试。
- CLI Windows runner 首次真正执行 99 个 script tests，暴露 4 个失败并已修复：`protectWindowsPrivateFile` 的 PowerShell `Set-Acl` 在 Windows runner 上失败，改为 `whoami /user` 读取当前 SID 后调用 `icacls /inheritance:r /grant:r` 仅授权当前用户、SYSTEM、Administrators，并在失败信息中保留诊断输出；`installedCliBin/installedCliPackageRoot` 按目标 platform 使用 `win32.join`/`posix.join`，不再受运行机路径分隔符影响；Windows 上 `node-pty` 原生模块加载后无法删除其临时副本，与生产逻辑一致改为不加载 staged 副本、单独用 `stageNodePty` 验证 staging 成功；隔离环境 `XDG_CONFIG_HOME` 断言改为 `join()` 比较。
- 修复上述 4 个失败后 Windows runner 再次暴露：`remote-cli-blackbox.test.mjs` 全部用例通过后，node-pty 的 ConPTY drain worker 在自然退出后未释放，导致 `node --test` 子进程无法退出、整步挂起。`InteractivePtyShell.close()` 现会释放 `_conoutSocketWorker`，避免 Windows 测试进程残留句柄。
- 新一轮 Windows runner 确认测试进程正常退出，同时继续暴露 2 个平台问题并修复：`readWindowsReceiptAcl` 改用 .NET `File.GetAccessControl`/`GetOwner`/`GetAccessRules(..., SecurityIdentifier)` 直接读 SID，完全绕开 Windows PowerShell 模块加载，并在失败信息中输出 stderr；`rtc-fixture-helper` 的 `0o600` 模式断言按平台跳过 Windows（与其余 CLI 测试一致）。
