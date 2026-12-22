import { spawnSync } from 'node:child_process';
import process from 'node:process';

const files = [
  // 已知环境级 flake（单独跑 138 全绿、串行 54 文件时偶发 4538/4599 时序断言失败）：
  // 置于数组首位，避开前置文件进程内状态干扰
  'src/contexts/SessionContext.ws-refresh.test.tsx',
  'src/lib/buffer-frame-assembly/session-buffer-frame-assembly.test.ts',
  'src/lib/wire-ingress/buffer-wire-normalize.test.ts',
  'src/contexts/session-context-buffer-runtime.test.ts',
  'src/contexts/session-context-lifecycle.test.tsx',
  'src/components/TerminalView.test.tsx',
  'src/components/TerminalView.dynamic-refresh.test.tsx',
  'src/components/terminal/FileTransferSheet.test.tsx',
  'src/pages/TerminalPage.android-ime.test.tsx',
  'src/pages/TerminalPage.render-scope.test.tsx',
  'src/hooks/useTerminalWorkspace.test.tsx',
  'src/lib/workspace-persistence.test.ts',
  'src/lib/protocol-truth.test.ts',
  'src/lib/feature-registry-truth.test.ts',
  'src/lib/session-transport-runtime.test.ts',
  'src/lib/terminal-buffer-replay.evidence.test.ts',
  'src/lib/android-apk-smoke-runtime-verifier.test.ts',
  'src/lib/android-apk-smoke-device-bridge-target.test.ts',
  'src/lib/android-apk-smoke-leveldb-files.test.ts',
  'src/lib/android-apk-smoke-printable-dump.test.ts',
  'src/lib/android-apk-smoke-webview-leveldb-path.test.ts',
  'src/App.dynamic-refresh.test.tsx',
  'src/App.first-paint.test.tsx',
  'src/App.first-paint.real-terminal.test.tsx',
  'src/contexts/multi-pane-refresh.test.ts',
  'src/contexts/session-context-weak-network-fix.test.ts',
  'src/lib/mobile-config.test.ts',
  'src/lib/session-runtime-cadence.test.ts',
  'src/lib/session-render-gate.test.ts',
  'src/lib/session-render-buffer-store.test.ts',
];

const result = spawnSync(
  'pnpm',
  ['exec', 'vitest', 'run', '--no-file-parallelism', ...files],
  { cwd: process.cwd(), stdio: 'inherit' },
);

process.exit(result.status ?? 1);
