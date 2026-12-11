import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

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
      && !entry.name.includes('.test.')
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
  join(REPO_ROOT, 'android/src'),
  join(REPO_ROOT, 'mac/src'),
  join(REPO_ROOT, 'mac/electron'),
  join(REPO_ROOT, 'win/src'),
];

const ALL_PROD_FILES = ACTIVE_PROD_DIRS.flatMap((dir) => collectProdTsFiles(dir));
const ALL_PROD_CORPUS = ALL_PROD_FILES.map((file) => ({
  file,
  content: readFileSync(file, 'utf8'),
}));

describe('tabular architecture truth gate (Wave 7 + Wave 8 full ablation)', () => {
  it('ensures every shared FSM apply*Event transition operator has real production runtime callers', () => {
    const requiredApplyOperators = [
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
    ];

    for (const { fn, defSuffix } of requiredApplyOperators) {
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

  it('ensures all 6 UI projection tables and route candidate selector have real production callers', () => {
    const requiredProjections = [
      'projectOtaButtonView',
      'projectNetworkRouteView',
      'projectStreamLifecycleView',
      'projectViewportZoomView',
      'projectTransferRowView',
      'projectFileTransferView',
      'projectTransportSessionStatusView',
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

  it('forbids fake view-layer createInitial*Memory() snapshot fabrication in view components', () => {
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
  });

  it('enforces declarative endpoint tables in mac/electron/main.ts with zero raw ipcMain.handle', () => {
    const mainSrc = readFileSync(join(REPO_ROOT, 'mac/electron/main.ts'), 'utf8');
    expect(mainSrc).not.toContain('ipcMain.handle(');
    expect(mainSrc).not.toContain('desktopCommandHandler.register(');
    expect(mainSrc).toContain('registerIpcEndpointTable(');
    expect(mainSrc).toContain('registerDesktopGatewayCommandTable(');
  });

  it('enforces declarative RPC & frame dispatch tables across Android and Mac remote-window runtimes', () => {
    const androidMsgSrc = readFileSync(join(REPO_ROOT, 'android/src/lib/remote-window-message-runtime.ts'), 'utf8');
    expect(androidMsgSrc).toContain('createRpcTransactionTable');
    expect(androidMsgSrc).toContain('evaluateFrameDispatchTable');

    const macClientSrc = readFileSync(join(REPO_ROOT, 'mac/src/app/remote-window/MacRemoteWindowClient.ts'), 'utf8');
    expect(macClientSrc).toContain('evaluateFrameDispatchTable');
    expect(macClientSrc).toContain('ICE_CANDIDATE_IP_CLASSIFICATION_TABLE');
  });

  it('locks ZT-A02 single-exit background stream lease table and ZT-A04 pure generation snapshot table', () => {
    const lifecycleSrc = readFileSync(
      join(REPO_ROOT, 'android/src/components/terminal/useRemoteWindowLifecycleEffects.ts'),
      'utf8',
    );
    expect(lifecycleSrc).toContain('createDeadlineLeaseTable');
    expect(lifecycleSrc).toContain('settleStreamLocalTeardown');

    const relayClientSrc = readFileSync(join(REPO_ROOT, 'android/src/lib/traversal-relay-client.ts'), 'utf8');
    expect(relayClientSrc).toContain('createGenerationSnapshotTable');
    expect(relayClientSrc).not.toContain('traversal-relay-account-change');
    const readFnBody = relayClientSrc.split('export function readTraversalRelayAccountState')[1]?.split('export function')[0] ?? '';
    expect(readFnBody).not.toContain('setItem(');
  });

  it('enforces declarative form schema table in SettingsPage and declarative HTTP route table in traversal-relay server', () => {
    const settingsSrc = readFileSync(join(REPO_ROOT, 'android/src/pages/SettingsPage.tsx'), 'utf8');
    expect(settingsSrc).toContain('SETTINGS_FORM_SCHEMA_TABLE');
    expect(settingsSrc).toContain('evaluateVisibleFormSections');

    const relayServerSrc = readFileSync(join(REPO_ROOT, 'android/src/traversal-relay/server.ts'), 'utf8');
    expect(relayServerSrc).toContain('RELAY_HTTP_ROUTE_TABLE');
    expect(relayServerSrc).toContain('dispatchRelayHttpRouteTable');
    expect(relayServerSrc).not.toContain("if (request.method === 'POST' && pathname ===");
  });

  it('keeps historical snapshot & evidence archive bloat physically deleted', () => {
    expect(existsSync(join(REPO_ROOT, 'android/protected'))).toBe(false);
    expect(existsSync(join(REPO_ROOT, 'v2/evidence'))).toBe(false);
  });

  it('ensures every shared FSM enabled*Operations gate has real production callers (Wave 9)', () => {
    const requiredEnabledOps = [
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
    for (const { fn, defSuffix } of requiredEnabledOps) {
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

  it('forbids pure-TS global DOM CustomEvent / window.dispatchEvent buses (Wave 9 ZT-A04 complete lock)', () => {
    for (const { file, content } of ALL_PROD_CORPUS) {
      const codeOnly = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(codeOnly, `${file} must use createTypedSignalChannel instead of new CustomEvent`).not.toContain('new CustomEvent(');
      expect(codeOnly, `${file} must not call window.dispatchEvent`).not.toContain('window.dispatchEvent(');
    }
  });

  it('enforces declarative frame, storage, WS, and CLI command tables across Wave 9 targets', () => {
    const ftSrc = readFileSync(join(REPO_ROOT, 'android/src/lib/file-transfer-session-runtime.ts'), 'utf8');
    expect(ftSrc).toContain('FILE_TRANSFER_FRAME_DISPATCH_TABLE');
    expect(ftSrc).toContain('evaluateFrameDispatchTable');
    expect(ftSrc).not.toContain('switch (msg.type)');

    const overlayStorageSrc = readFileSync(join(REPO_ROOT, 'android/src/components/terminal/remote-window-overlay-storage.ts'), 'utf8');
    expect(overlayStorageSrc).toContain('createStorageSchemaTable');
    expect(overlayStorageSrc).not.toContain('localStorage.getItem');

    const qbStorageSrc = readFileSync(join(REPO_ROOT, 'android/src/lib/terminal-quickbar-storage.ts'), 'utf8');
    expect(qbStorageSrc).toContain('createStorageSchemaTable');
    expect(qbStorageSrc).not.toContain('localStorage.getItem');

    const relayServerSrc = readFileSync(join(REPO_ROOT, 'android/src/traversal-relay/server.ts'), 'utf8');
    expect(relayServerSrc).toContain('RELAY_DEVICE_WS_FRAME_TABLE');
    expect(relayServerSrc).toContain('RELAY_WS_UPGRADE_ROUTE_TABLE');

    const cliMainSrc = readFileSync(join(REPO_ROOT, 'packages/cli/src/main.ts'), 'utf8');
    expect(cliMainSrc).toContain('CLI_COMMAND_SPEC_TABLE');
    expect(cliMainSrc).not.toContain('switch (command)');
  });
});
