import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- Governance script is an untyped ESM module shared with Node tests.
import { collectBlockingTableAuditIssues } from '../../../scripts/check-repo-appsdk-governance.mjs';

const REPO_ROOT = resolve(__dirname, '../../..');

function collectProdTsFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'protected') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectProdTsFiles(full, acc);
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))
      && !entry.name.endsWith('.d.ts')
      && !entry.name.includes('.test.')
      && !entry.name.includes('.spec.')
      && entry.name !== 'vitest.setup.ts'
      && !full.includes('/__tests__/')
      && !full.includes('/tests/')
    ) {
      acc.push(full);
    }
  }
  return acc;
}

const ACTIVE_PROD_DIRS = [
  join(REPO_ROOT, 'packages/shared/src'),
  join(REPO_ROOT, 'packages/cli/src'),
  join(REPO_ROOT, 'android/src'),
  join(REPO_ROOT, 'android/scripts'),
  join(REPO_ROOT, 'mac/src'),
  join(REPO_ROOT, 'mac/electron'),
  join(REPO_ROOT, 'win/src'),
  join(REPO_ROOT, 'win/electron'),
];

const RUNTIME_STORAGE_GATE_DIRS = [
  join(REPO_ROOT, 'packages/shared/src'),
  join(REPO_ROOT, 'android/src'),
  join(REPO_ROOT, 'mac/src'),
  join(REPO_ROOT, 'win/src'),
];

const ALL_PROD_FILES = ACTIVE_PROD_DIRS.flatMap((dir) => collectProdTsFiles(dir));
const ALL_PROD_CORPUS = ALL_PROD_FILES.map((file) => ({
  file,
  content: readFileSync(file, 'utf8'),
}));

describe('tabular architecture truth gate (structural invariants & live table_tool.py audit)', () => {
  it('ensures every shared FSM apply*Event and enabled*Operations operator has real production runtime callers', () => {
    const requiredOperators = [
      { fn: 'applyAppPageNavEvent', defSuffix: 'app-page-navigation-fsm.ts' },
      { fn: 'applyAppUpdateOtaEvent', defSuffix: 'app-update-ota-fsm.ts' },
      { fn: 'applyAtlasViewSwitchEvent', defSuffix: 'atlas-view-switch-fsm.ts' },
      { fn: 'applyClientTransportMuxEvent', defSuffix: 'client-transport-mux-fsm.ts' },
      { fn: 'applyFileTransferEvent', defSuffix: 'file-transfer-fsm.ts' },
      { fn: 'applyNetworkRouteEvent', defSuffix: 'network-route-fsm.ts' },
      { fn: 'applyNetworkTransportPlaneEvent', defSuffix: 'network-transport-plane-fsm.ts' },
      { fn: 'applyRemoteWindowStreamEvent', defSuffix: 'remote-window-stream-fsm.ts' },
      { fn: 'applyTerminalFollowScrollEvent', defSuffix: 'terminal-follow-scroll-fsm.ts' },
      { fn: 'applyVideoRenderPipelineEvent', defSuffix: 'video-render-pipeline-fsm.ts' },
      { fn: 'applyViewportZoomPanEvent', defSuffix: 'viewport-zoom-pan-fsm.ts' },
      { fn: 'applyWorkspaceUiShellEvent', defSuffix: 'workspace-ui-shell-fsm.ts' },
      { fn: 'enabledAppPageNavOperations', defSuffix: 'app-page-navigation-fsm.ts' },
      { fn: 'enabledAppUpdateOtaOperations', defSuffix: 'app-update-ota-fsm.ts' },
      { fn: 'enabledClientTransportMuxOperations', defSuffix: 'client-transport-mux-fsm.ts' },
      { fn: 'enabledFileTransferOperations', defSuffix: 'file-transfer-fsm.ts' },
      { fn: 'enabledNetworkRouteOperations', defSuffix: 'network-route-fsm.ts' },
      { fn: 'enabledNetworkTransportPlaneOperations', defSuffix: 'network-transport-plane-fsm.ts' },
      { fn: 'enabledRemoteWindowStreamOperations', defSuffix: 'remote-window-stream-fsm.ts' },
      { fn: 'enabledTerminalFollowScrollOperations', defSuffix: 'terminal-follow-scroll-fsm.ts' },
      { fn: 'enabledVideoRenderPipelineOperations', defSuffix: 'video-render-pipeline-fsm.ts' },
      { fn: 'enabledViewportZoomPanOperations', defSuffix: 'viewport-zoom-pan-fsm.ts' },
      { fn: 'enabledWorkspaceUiShellOperations', defSuffix: 'workspace-ui-shell-fsm.ts' },
    ];

    for (const { fn, defSuffix } of requiredOperators) {
      const callers = ALL_PROD_CORPUS.filter(
        ({ file, content }) =>
          !file.endsWith(defSuffix)
          && !file.endsWith('packages/shared/src/fsm/index.ts')
          && !file.endsWith('packages/shared/src/index.ts')
          && content.includes(`${fn}(`),
      );
      expect(callers.length, `Expected >0 active production callers for ${fn}`).toBeGreaterThan(0);
    }
  });

  it('ensures shared UI & session capability projection tables have real production callers', () => {
    const requiredProjections = [
      'projectOtaButtonView',
      'projectNetworkRouteView',
      'projectStreamLifecycleView',
      'projectViewportZoomView',
      'projectTransferRowView',
      'projectFileTransferView',
      'projectTransportSessionStatusView',
      'canSessionSyncBufferOverTransport',
      'selectBestRouteCandidate',
    ];
    for (const fn of requiredProjections) {
      const callers = ALL_PROD_CORPUS.filter(
        ({ file, content }) =>
          !file.endsWith('ui-projection-tables.ts')
          && !file.endsWith('network-route-fsm.ts')
          && !file.endsWith('packages/shared/src/fsm/index.ts')
          && !file.endsWith('packages/shared/src/index.ts')
          && content.includes(`${fn}(`),
      );
      expect(callers.length, `Expected >0 active production callers for ${fn}`).toBeGreaterThan(0);
    }
  });

  it('forbids view-layer createInitial*Memory() snapshot fabrication, raw ipcMain.handle, and global DOM CustomEvent buses', () => {
    const viewFiles = [
      join(REPO_ROOT, 'android/src/components/terminal/RemoteWindowLockedToolbar.tsx'),
      join(REPO_ROOT, 'android/src/components/terminal/FileTransferSheet.tsx'),
      join(REPO_ROOT, 'mac/src/components/FileTransferSheet.tsx'),
      join(REPO_ROOT, 'mac/src/app/remote-window/MacRemoteWindowStage.tsx'),
    ];
    for (const viewFile of viewFiles) {
      const src = readFileSync(viewFile, 'utf8');
      expect(src, `${viewFile} must not fabricate fake initial FSM memory`).not.toMatch(/createInitial[A-Za-z]+Memory\s*\(/);
    }

    const mainSrc = readFileSync(join(REPO_ROOT, 'mac/electron/main.ts'), 'utf8');
    expect(mainSrc).not.toContain('ipcMain.handle(');
    expect(mainSrc).not.toContain('desktopCommandHandler.register(');

    for (const { file, content } of ALL_PROD_CORPUS) {
      const codeOnly = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(codeOnly, `${file} must not use new CustomEvent`).not.toContain('new CustomEvent(');
      expect(codeOnly, `${file} must not call window.dispatchEvent`).not.toContain('window.dispatchEvent(');
    }
  });

  it('enforces canonical storage schema boundary across active runtime workspaces (no raw localStorage/sessionStorage bypasses)', () => {

    const allowedStorageAdapterSuffixes = [
      'packages/shared/src/fsm/storage-schema-table.ts',
      'android/src/lib/browser-storage.ts',
      'android/src/traversal-relay/auth-page.ts',
      'android/src/traversal-relay/console-page.ts',
    ];
    const runtimeFiles = RUNTIME_STORAGE_GATE_DIRS.flatMap((dir) => collectProdTsFiles(dir));
    const storageOffenders: string[] = [];
    for (const file of runtimeFiles) {
      const rel = file.slice(REPO_ROOT.length + 1);
      if (allowedStorageAdapterSuffixes.includes(rel)) continue;
      const codeOnly = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      if (/\b(localStorage|sessionStorage)\s*(?:\?\.|\.)/.test(codeOnly) || /window\.(localStorage|sessionStorage)\b/.test(codeOnly)) {
        storageOffenders.push(rel);
      }
    }
    expect(storageOffenders, 'Zero raw localStorage/sessionStorage accesses permitted outside canonical storage operators').toEqual([]);
  });

  it('keeps historical snapshot, dead packages, pre-FSM prototypes, orphan scripts, and dead Java stubs physically deleted', () => {
    const IGNORED_RESIDUAL_DIRS = new Set(['node_modules', 'dist', 'playground', 'evidence']);
    const hasResidualTrackedLikeFiles = (target: string): boolean => {
      if (!existsSync(target)) return false;
      for (const entry of readdirSync(target, { withFileTypes: true })) {
        if (entry.name === '.DS_Store' || IGNORED_RESIDUAL_DIRS.has(entry.name)) continue;
        const full = join(target, entry.name);
        if (entry.isDirectory()) {
          if (hasResidualTrackedLikeFiles(full)) return true;
        } else {
          return true;
        }
      }
      return false;
    };

    const deletedDirs = [
      'android/protected',
      'packages/kernel',
      'packages/ui-contract',
      'packages/ui-react',
      'packages/shared/src/harness',
      'android/native/android/app/src/test/java/com/getcapacitor',
      'android/native/android/app/src/androidTest/java/com/getcapacitor',
    ];
    for (const relDir of deletedDirs) {
      expect(hasResidualTrackedLikeFiles(join(REPO_ROOT, relDir)), `${relDir} must stay deleted`).toBe(false);
    }

    const deletedFiles = [
      'v2/evidence/README.md',
      'mac/src/components/file-transfer-resume.ts',
      'packages/shared/src/interaction/event.ts',
      'packages/shared/src/interaction/operation.ts',
      'mac/src/pages/TerminalSlot.tsx',
      'android/scripts/remote-window-perf-baseline.mjs',
      'scripts/setup/deploy-linux-streaming.sh',
      'mac/scripts/daemon-throughput-bench.ts',
      'android/scripts/daemon-attach-lease-smoke.mjs',
      'mac/scripts/mac-e2e-smoke.mjs',
      'packages/daemon-lite/scripts/package-macos-daemon-app.sh',
      'android/scripts/remote-window-node-stream-probe.mjs',
      'android/native/android/app/src/main/java/com/zterm/android/AndroidConnectionCommandReceiver.java',
    ];
    for (const relFile of deletedFiles) {
      expect(existsSync(join(REPO_ROOT, relFile)), `${relFile} must stay deleted`).toBe(false);
    }
  });

  it('passes live table_tool.py --check-code --strict audit across all active TypeScript and Rust sub-roots', () => {
    const tableToolPath = join(homedir(), '.agents/skills/table-driven-architecture/scripts/table_tool.py');
    if (!existsSync(tableToolPath)) {
      return;
    }
    const auditedRoots = [
      'packages/shared/src',
      'packages/cli/src',
      'android/src',
      'mac/src',
      'mac/electron',
      'win/src',
      'rust',
    ];
    for (const subRoot of auditedRoots) {
      const subRootPath = join(REPO_ROOT, subRoot);
      if (subRoot === 'rust') {
        const extractRaw = execFileSync(
          'python3',
          [tableToolPath, 'extract', '--root', subRootPath, '--strict', '--json'],
          { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
        );
        const extractReport = JSON.parse(extractRaw) as { ok?: boolean; parseErrors?: unknown[] };
        expect(extractReport.ok, 'rust table_tool.py extract --strict must succeed').toBe(true);
        expect(extractReport.parseErrors ?? [], 'rust table_tool.py extract must have zero parseErrors').toEqual([]);

        const auditRaw = execFileSync(
          'python3',
          [tableToolPath, 'audit', '--root', subRootPath, '--live', '--check-code', '--json'],
          { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
        );
        const auditReport = JSON.parse(auditRaw) as { errors?: unknown[]; warnings?: unknown[] };
        const blocking = collectBlockingTableAuditIssues(auditReport);
        expect(blocking, 'rust table_tool.py audit must have zero blocking issues').toEqual([]);
        continue;
      }
      const output = execFileSync(
        'python3',
        [tableToolPath, 'audit', '--root', subRootPath, '--live', '--check-code', '--strict'],
        { encoding: 'utf8' },
      );
      expect(output, `${subRoot} must pass table_tool.py strict live audit`).toContain('0 errors, 0 warnings');
    }
  });
});
