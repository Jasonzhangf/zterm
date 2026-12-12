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

describe('tabular architecture truth gate (Wave 7–14 full-stack tabularization & ablation)', () => {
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

  it('keeps historical snapshot, evidence archive, dead packages, pre-FSM prototypes, orphan scripts, and dead Java stubs physically deleted', () => {
    const IGNORED_RESIDUAL_DIRS = new Set(['node_modules', 'dist', 'playground', 'evidence']);
    const hasResidualTrackedLikeFiles = (target: string): boolean => {
      if (!existsSync(target)) return false;
      const entries = readdirSync(target, { withFileTypes: true });
      for (const entry of entries) {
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
      expect(
        hasResidualTrackedLikeFiles(join(REPO_ROOT, relDir)),
        `${relDir} must have zero active files outside gitignored residuals`,
      ).toBe(false);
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
      'android/native/android/app/src/test/java/com/getcapacitor/myapp/ExampleUnitTest.java',
      'android/native/android/app/src/androidTest/java/com/getcapacitor/myapp/ExampleInstrumentedTest.java',
    ];
    for (const relFile of deletedFiles) {
      expect(existsSync(join(REPO_ROOT, relFile)), `${relFile} must stay deleted`).toBe(false);
    }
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

  it('enforces Wave 10 cross-platform file-transfer, workbench tab codec, storage, and four-layer diagnostics tables', () => {
    const sharedResumeSrc = readFileSync(join(REPO_ROOT, 'packages/shared/src/files/file-transfer-resume.ts'), 'utf8');
    expect(sharedResumeSrc).toContain('TRANSFER_ROW_STATUS_FOLD_TABLE');
    expect(sharedResumeSrc).toContain('formatTransferBytes');

    const macFtSrc = readFileSync(join(REPO_ROOT, 'mac/src/components/FileTransferSheet.tsx'), 'utf8');
    expect(macFtSrc).toContain('MAC_FILE_TRANSFER_FRAME_DISPATCH_TABLE');
    expect(macFtSrc).toContain('evaluateFrameDispatchTable');
    expect(macFtSrc).not.toContain("if (m.type === 'file-list-result')");

    const workbenchSrc = readFileSync(join(REPO_ROOT, 'mac/src/app/workspace/workbench-model.ts'), 'utf8');
    expect(workbenchSrc).toContain('WORKBENCH_TAB_KIND_CODEC_TABLE');

    const videoQualitySrc = readFileSync(join(REPO_ROOT, 'android/src/lib/remote-window-video-quality.ts'), 'utf8');
    expect(videoQualitySrc).toContain('createStorageSchemaTable');
    expect(videoQualitySrc).not.toContain('createEnumStorageCell');

    const runtimeDebugSrc = readFileSync(join(REPO_ROOT, 'android/src/lib/runtime-debug.ts'), 'utf8');
    expect(runtimeDebugSrc).toContain('RUNTIME_DEBUG_STORAGE_SCHEMA_TABLE');
    expect(runtimeDebugSrc).toContain('createStorageSchemaTable');

    const settingsSrc = readFileSync(join(REPO_ROOT, 'android/src/pages/SettingsPage.tsx'), 'utf8');
    expect(settingsSrc).not.toContain('zterm:remote-window:touch-scroll');

    const diagSrc = readFileSync(join(REPO_ROOT, 'packages/shared/src/diagnostics/network-diagnostics.ts'), 'utf8');
    expect(diagSrc).toContain('DIAGNOSTIC_ENDPOINT_KIND_TABLE');
    expect(diagSrc).toContain('TOPOLOGY_RELATIONSHIP_RULE_TABLE');
  });

  it('enforces Wave 10 declarative CLI subcommand tables across all 6 command trees', () => {
    const cliExpectations: Array<[string, string]> = [
      ['packages/cli/src/commands/cli-context.ts', 'evaluateCliSubcommandTable'],
      ['packages/cli/src/commands/system.ts', 'DAEMON_SUBCOMMAND_TABLE'],
      ['packages/cli/src/commands/system.ts', 'SKILL_SUBCOMMAND_TABLE'],
      ['packages/cli/src/commands/remote-ops.ts', 'SESSION_SUBCOMMAND_SPEC_TABLE'],
      ['packages/cli/src/commands/slot-cli.ts', 'SLOT_SUBCOMMAND_TABLE'],
      ['packages/cli/src/commands/app-messaging.ts', 'APP_SUBCOMMAND_TABLE'],
      ['packages/cli/src/commands/sync.ts', 'SYNC_SUBCOMMAND_TABLE'],
      ['packages/cli/src/commands/deliver.ts', 'DELIVER_SUBCOMMAND_TABLE'],
    ];
    for (const [relPath, expectedSymbol] of cliExpectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define/use ${expectedSymbol}`).toContain(expectedSymbol);
    }
  });

  it('enforces Wave 10 Android TS <-> Capacitor <-> Native Java control-plane command & event tables', () => {
    const tsCmdSrc = readFileSync(join(REPO_ROOT, 'android/src/lib/android-connection-service-commands.ts'), 'utf8');
    expect(tsCmdSrc).toContain('ANDROID_CONNECTION_COMMAND_PARSER_TABLE');
    expect(tsCmdSrc).not.toContain('switch (value.type)');

    const tsPluginSrc = readFileSync(join(REPO_ROOT, 'android/src/plugins/AndroidConnectionServicePlugin.ts'), 'utf8');
    expect(tsPluginSrc).toContain('ANDROID_CONNECTION_PLUGIN_DISPATCH_TABLE');
    expect(tsPluginSrc).not.toContain('switch (parsed.type)');

    const javaDir = join(REPO_ROOT, 'android/native/android/app/src/main/java/com/zterm/android');
    const javaCmdSrc = readFileSync(join(javaDir, 'AndroidConnectionCommand.java'), 'utf8');
    expect(javaCmdSrc).toContain('COMMAND_CODEC_TABLE');
    expect(javaCmdSrc).toContain('PULSE_SESSION_NOTIFICATION');

    const javaEnvSrc = readFileSync(join(javaDir, 'AndroidConnectionServiceEventEnvelope.java'), 'utf8');
    expect(javaEnvSrc).toContain('EVENT_ENVELOPE_SCHEMA_TABLE');

    const javaPluginSrc = readFileSync(join(javaDir, 'AndroidConnectionServicePlugin.java'), 'utf8');
    expect(javaPluginSrc).toContain('SERVICE_EVENT_PROJECTION_TABLE');
    expect(javaPluginSrc).toContain('pulseSessionNotification(PluginCall call)');

    const javaSvcSrc = readFileSync(join(javaDir, 'AndroidConnectionService.java'), 'utf8');
    expect(javaSvcSrc).toContain('SERVICE_INTENT_ACTION_TABLE');
    expect(javaSvcSrc).toContain('COMMAND_DISPATCH_TABLE');
    expect(javaSvcSrc).toContain('MUX_SERVER_FRAME_DISPATCH_TABLE');
    expect(javaSvcSrc).toContain('handlePulseSessionNotification');
    expect(javaSvcSrc).not.toContain('handleCommandIntent');
  });

  it('enforces Wave 11 full-stack socket/mux frame, permission, route projection, module intent, and Java IME/route tables', () => {
    const wave11Expectations: Array<[string, string, string?]> = [
      ['android/src/contexts/session-context-socket-message-runtime.ts', 'SESSION_SOCKET_FRAME_DISPATCH_TABLE', 'switch (msg.type)'],
      ['android/src/contexts/session-context-socket-message-runtime.ts', 'SESSION_ERROR_DISPATCH_TABLE'],
      ['android/src/lib/file-transfer-message-runtime.ts', 'FILE_TRANSFER_DISPATCH_TABLE', 'switch (msg.type)'],
      ['android/src/lib/page-state.ts', 'PAGE_KIND_TO_NAV_MEMORY_TABLE', 'switch ('],
      ['android/src/lib/android-permission-checklist.ts', 'ANDROID_PERMISSION_SPEC_TABLE', 'switch ('],
      ['mac/electron/permissions.ts', 'MAC_PERMISSION_SPEC_TABLE', 'switch ('],
      ['packages/shared/src/connection/traversal/socket-helpers.ts', 'INITIAL_FAILURE_SPEC_TABLE', 'switch (failure.kind)'],
      ['packages/shared/src/connection/bridge-connection.ts', 'BRIDGE_INNER_MESSAGE_CALLBACK_TABLE', 'switch (msg.type)'],
      ['packages/shared/src/domain/session-route-projection.ts', 'SESSION_CONNECTION_STATE_PROJECTION_TABLE', 'switch ('],
      ['packages/shared/src/workspace/session-group-viewport.ts', 'SESSION_GROUP_BOUNDARY_PROJECTION_TABLE', 'switch ('],
      ['android/src/components/terminal/terminal-session-drawer-helpers.ts', 'AGENT_STATE_DESCRIPTOR_TABLE', 'switch ('],
      ['android/src/pages/terminal-page-debug-helpers.ts', 'REMOTE_WINDOW_INPUT_DEBUG_SPEC_TABLE', 'switch ('],
      ['android/src/modules/tui/manifest.ts', 'TUI_INTENT_HANDLER_TABLE', 'switch (intent.type)'],
      ['android/src/modules/stream/manifest.ts', 'STREAM_INTENT_HANDLER_TABLE', 'switch (intent.type)'],
      ['packages/cli/src/connection.ts', 'CLI_ATTEMPT_FAILURE_ERROR_TABLE', 'switch ('],
      ['android/native/android/app/src/main/java/com/zterm/android/AndroidConnectionServiceRoutePolicy.java', 'BY_WIRE_TABLE', 'switch ('],
      ['android/native/android/app/src/main/java/com/zterm/android/ImeAnchorPlugin.java', 'SPECIAL_KEY_SPEC_TABLE', 'switch ('],
    ];

    for (const [relPath, expectedTable, forbiddenSwitch] of wave11Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define ${expectedTable}`).toContain(expectedTable);
      if (forbiddenSwitch) {
        expect(src, `${relPath} must eliminate ${forbiddenSwitch}`).not.toContain(forbiddenSwitch);
      }
    }
  });

  it('enforces Wave 12 wire-protocol validator, session/persistence domain, UI variant, CLI settlement, and storage schema tables', () => {
    const wave12Expectations: Array<[string, string, string?]> = [
      ['packages/shared/src/connection/protocol.ts', 'TERMINAL_MUX_CLIENT_FRAME_VALIDATOR_TABLE', 'switch ('],
      ['packages/shared/src/connection/protocol.ts', 'TERMINAL_MUX_SERVER_FRAME_VALIDATOR_TABLE'],
      ['packages/shared/src/connection/protocol.ts', 'TERMINAL_SNAPSHOT_RESULT_VALIDATOR_TABLE'],
      ['packages/shared/src/connection/app-protocol.ts', 'APP_CLIENT_FRAME_VALIDATOR_TABLE', 'switch ('],
      ['packages/shared/src/connection/app-protocol.ts', 'APP_SERVER_FRAME_VALIDATOR_TABLE'],
      ['packages/shared/src/connection/mux-framing.ts', 'MUX_SERVER_FRAME_UNWRAP_TABLE', 'switch ('],
      ['packages/shared/src/domain/session-domain.ts', 'SESSION_DOMAIN_TRANSITION_TABLE', 'switch ('],
      ['packages/shared/src/domain/permission-checklist.ts', 'PERMISSION_STATUS_LABEL_TABLE', 'switch ('],
      ['packages/shared/src/domain/persistence-settings-projection.ts', 'PERSISTENCE_MUTATION_CODEC_TABLE', 'switch ('],
      ['packages/shared/src/terminal/performance-trace.ts', 'TERMINAL_PERFORMANCE_TRACE_STAGE_SET', 'switch ('],
      ['packages/shared/src/remote-window/stage-layout-config.ts', 'STAGE_FONT_TIER_STORAGE_TABLE', 'localStorage.'],
      ['packages/cli/src/app-connection.ts', 'APP_CLIENT_SETTLEMENT_TABLE', 'switch ('],
      ['android/src/modules/monitor/manifest.ts', 'MONITOR_INTENT_HANDLER_TABLE', 'switch (intent.type)'],
      ['android/src/pages/terminal-page-status-helpers.ts', 'CONNECTION_ROUTE_LABEL_TABLE', 'switch ('],
      ['android/src/lib/terminal-mirror-fixed-pan-storage.ts', 'MIRROR_FIXED_HORIZONTAL_OFFSET_STORAGE_TABLE', 'localStorage.'],
      ['android/src/components/ambient/AmbientButton.tsx', 'AMBIENT_BUTTON_VARIANT_SPEC_TABLE', 'switch ('],
      ['android/src/contexts/session-context-core.ts', 'SESSION_MANAGER_ACTION_REDUCER_TABLE', 'switch ('],
      ['android/src/components/terminal/remote-window-overlay-helpers.ts', 'REMOTE_WINDOW_RESOLVED_ROUTE_LABEL_TABLE', 'switch ('],
      ['android/src/components/terminal/remote-window-overlay-geometry.ts', 'REMEMBERED_REMOTE_WINDOW_TARGET_STORAGE_TABLE', 'localStorage.'],
      ['android/src/components/terminal/remote-window-canvas-profile.ts', 'REMOTE_WINDOW_FONT_SCALE_STORAGE_TABLE', 'localStorage.'],
      ['mac/src/app/workspace/pane-dock-operator.ts', 'PANE_DROP_ZONE_PREVIEW_STYLE_TABLE', 'switch ('],
      ['mac/src/app/server-directory/MacRelayAccount.ts', 'MAC_RELAY_ACCOUNT_STORAGE_TABLE', 'localStorage.'],
      ['mac/src/app/server-directory/MacServerDirectory.ts', 'MAC_SERVER_DIRECTORY_STORAGE_TABLE', 'localStorage.'],
    ];

    for (const [relPath, expectedTable, forbiddenToken] of wave12Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define ${expectedTable}`).toContain(expectedTable);
      if (forbiddenToken) {
        expect(src, `${relPath} must eliminate ${forbiddenToken}`).not.toContain(forbiddenToken);
      }
    }
  });

  it('enforces Wave 13 ABR codec/congestion, ambient field variants, mux codec, route diagnostics, and React storage schema tables', () => {
    const wave13Expectations: Array<[string, string, string?]> = [
      ['packages/shared/src/remote-window/remote-window-abr.ts', 'PREFERRED_VIDEO_CODEC_ORDER_TABLE', 'switch ('],
      ['packages/shared/src/remote-window/remote-window-abr.ts', 'ABR_PREFERENCE_CONGESTION_SPEC_TABLE'],
      ['packages/shared/src/connection/traversal/route-diagnostics.ts', 'ENDPOINT_CANDIDATE_PROJECTION_TABLE', 'switch ('],
      ['packages/shared/src/remote-window/last-stream-target.ts', 'LAST_STREAM_TARGET_STORAGE_TABLE', 'localStorage.'],
      ['packages/shared/src/react/use-host-storage.ts', 'HOST_STORAGE_SCHEMA_TABLE', 'localStorage.'],
      ['packages/shared/src/react/use-bridge-settings-storage.ts', 'BRIDGE_SETTINGS_STORAGE_SCHEMA_TABLE', 'localStorage.'],
      ['packages/shared/src/react/use-permission-checklist.ts', 'createPermissionChecklistStorageCell', 'localStorage.'],
      ['packages/cli/src/app-target-resolution.ts', 'DIRECT_APP_ENDPOINT_PRIORITY_TABLE', 'switch ('],
      ['android/src/pages/connections-page-helpers.tsx', 'CONNECTIONS_PAGE_STORAGE_TABLE', 'localStorage.'],
      ['android/src/pages/connections-page-helpers.tsx', 'CONNECTIONS_SESSION_STATE_META_TABLE'],
      ['android/src/lib/connection-service/mux-frame-codec.ts', 'MUX_FRAME_TO_SERVICE_COMMAND_TABLE', 'switch ('],
      ['android/src/lib/client-daemon-connection.ts', 'SOCKET_READY_STATE_LABEL_TABLE', 'switch ('],
      ['android/src/lib/mobile-ui.ts', 'MOBILE_UI_STORAGE_SCHEMA_TABLE', 'localStorage.'],
      ['android/src/lib/junction-preview-lattice.ts', 'JUNCTION_PREVIEW_FOCUS_DELTA_TABLE', 'switch ('],
      ['android/src/lib/file-transfer-local-edit-copy-storage.ts', 'createLocalEditCopyStorageCell', 'localStorage.'],
      ['android/src/lib/open-tab-persistence.ts', 'LEGACY_TAB_STORAGE_KEYS_TO_CLEAR'],
      ['android/src/hooks/useAppPageState.ts', 'APP_PAGE_STATE_STORAGE_TABLE', 'localStorage.'],
      ['android/src/hooks/useQuickActionStorage.ts', 'QUICK_ACTION_STORAGE_TABLE', 'localStorage.'],
      ['android/src/hooks/useShortcutActionStorage.ts', 'SHORTCUT_ACTION_STORAGE_TABLE', 'localStorage.'],
      ['android/src/hooks/useRemoteWindowShortcutStorage.ts', 'REMOTE_WINDOW_SHORTCUT_STORAGE_TABLE', 'localStorage.'],
      ['android/src/hooks/useSessionDraftStorage.ts', 'SESSION_DRAFT_STORAGE_TABLE', 'localStorage.'],
      ['android/src/hooks/useShortcutFrequencyStorage.ts', 'SHORTCUT_FREQUENCY_STORAGE_TABLE', 'localStorage.'],
      ['android/src/components/terminal/useRemoteWindowScreenshot.ts', 'REMOTE_WINDOW_SCREENSHOT_FEEDBACK_TABLE', 'switch ('],
      ['android/src/components/terminal/TabManagerSheet.tsx', 'TAB_MANAGER_RESOLVED_PATH_LABEL_TABLE', 'switch ('],
      ['android/src/components/terminal/TerminalHeader.tsx', 'TERMINAL_HEADER_RESOLVED_PATH_LABEL_TABLE', 'switch ('],
      ['android/src/components/ambient/ambient-field-style.ts', 'AMBIENT_FIELD_MATERIAL_STYLE_KEYS'],
      ['android/src/components/ambient/AmbientTextarea.tsx', 'AMBIENT_TEXTAREA_VARIANT_STYLE_TABLE', 'switch ('],
      ['android/src/components/ambient/AmbientInput.tsx', 'AMBIENT_INPUT_VARIANT_STYLE_TABLE', 'switch ('],
      ['android/src/components/ambient/AmbientSelect.tsx', 'AMBIENT_SELECT_VARIANT_STYLE_TABLE', 'switch ('],
      ['mac/src/lib/local-tmux-transport.ts', 'LOCAL_TMUX_SERVER_MESSAGE_REDUCER_TABLE', 'switch ('],
    ];

    for (const [relPath, expectedTable, forbiddenToken] of wave13Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define ${expectedTable}`).toContain(expectedTable);
      if (forbiddenToken) {
        expect(src, `${relPath} must eliminate ${forbiddenToken}`).not.toContain(forbiddenToken);
      }
    }
  });

  it('enforces Wave 14 final deep-water block-element, key-sequence, mux/overlay/route, and cross-platform storage schema tables', () => {
    const wave14Expectations: Array<[string, string, string?]> = [
      ['packages/shared/src/terminal/cell-render.ts', 'UNICODE_BLOCK_ELEMENT_SPEC_TABLE', 'switch ('],
      ['packages/shared/src/terminal/renderer.ts', 'TERMINAL_SPECIAL_KEY_SEQUENCE_TABLE', 'switch ('],
      ['packages/shared/src/remote-window/remote-audio-playback.ts', 'REMOTE_AUDIO_PLAYBACK_STORAGE_TABLE', 'localStorage.'],
      ['packages/shared/src/remote-window/stream-capability.ts', 'REMOTE_STREAM_HISTORY_STORAGE_TABLE', 'localStorage.'],
      ['android/src/lib/session-transport-runtime.ts', 'TRANSPORT_SOCKET_STATE_BY_READY_STATE_TABLE', 'switch ('],
      ['android/src/lib/traversal-relay-client.ts', 'RELAY_PLATFORM_DETECTION_RULE_TABLE', 'switch ('],
      ['android/src/lib/traversal-relay-client.ts', 'DEFAULT_RELAY_DEVICE_NAME_BY_PLATFORM_TABLE'],
      ['android/src/lib/mobile-ui.ts', 'SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE', 'sessionStorage.'],
      ['android/src/lib/mobile-ui.ts', 'NETWORK_POLICY_TRANSFORM_TABLE'],
      ['android/src/lib/remote-window-message-runtime.ts', 'RELAY_ANDROID_DEVICE_ID_STORAGE_TABLE', 'localStorage.'],
      ['android/src/main.tsx', 'SHELL_MODE_STORAGE_TABLE', 'localStorage.'],
      ['android/src/LiveTuiRuntimeAdapter.tsx', 'toolActionHandlerTable', 'switch ('],
      ['android/src/hooks/useSessionOpenActions.ts', 'fallbackHandlers', 'switch ('],
      ['android/src/hooks/useSessionHistoryStorage.ts', 'SESSION_HISTORY_STORAGE_TABLE', 'localStorage.'],
      ['android/src/contexts/session-context-transport-runtime.ts', 'SESSION_MUX_OPEN_INTENT_ERROR_MESSAGE_TABLE', 'switch ('],
      ['android/src/contexts/session-context-transport-orchestration-runtime.ts', 'TARGET_NETWORK_PROBE_FAILURE_MESSAGE_TABLE', 'switch ('],
      ['android/src/components/terminal/remote-window-overlay-projection.ts', 'REMOTE_WINDOW_CLOSE_DIALOG_PROJECTION_TABLE', 'switch ('],
      ['android/src/components/terminal/remote-window-overlay-projection.ts', 'REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE', 'localStorage.'],
      ['android/src/components/terminal/RemoteWindowBottomDocks.tsx', 'PC_KEYBOARD_LAYOUT_TABLE', 'localStorage.'],
      ['android/src/components/terminal/useRemoteWindowBackNavigation.ts', 'REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE', 'localStorage.'],
      ['android/src/components/terminal/TerminalQuickBar.tsx', 'REMOTE_SCREENSHOT_STATUS_LABEL_TABLE', 'switch ('],
      ['android/scripts/runtime-debug-remote.ts', 'RUNTIME_DEBUG_COMMAND_REQUEST_TABLE', 'switch ('],
      ['mac/src/app/MacAppShell.tsx', 'createMacAppTabsLayoutCell', 'localStorage.'],
      ['mac/src/app/workspace/layout-profile-operator.ts', 'MAC_WORKSPACE_LAYOUT_STORAGE_TABLE', 'localStorage.'],
      ['mac/src/app/remote-window/MacRemoteWindowClient.ts', 'MAC_REMOTE_WINDOW_ROUTE_POLICY_MATCHER_TABLE', 'switch ('],
      ['mac/src/app/remote-window/MacRemoteWindowClient.ts', 'MAC_REMOTE_WINDOW_STORAGE_TABLE', 'localStorage.'],
      ['mac/src/app/remote-window/MacFloatingQuickBar.tsx', 'MAC_FLOATING_QUICKBAR_STORAGE_TABLE', 'localStorage.'],
      ['mac/src/app/remote-window/mac-remote-window-stage-helpers.ts', 'MAC_CLIPBOARD_SYNC_STORAGE_TABLE', 'localStorage.'],
      ['mac/src/app/remote-window/MacNetworkDiagnostics.ts', 'MAC_NETWORK_DIAGNOSTICS_STORAGE_TABLE', 'localStorage.'],
      ['mac/src/app/remote-window/MacRemoteWindowStage.tsx', 'MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE', 'localStorage.'],
      ['win/src/windows-profile-store.ts', 'WINDOWS_PROFILE_STORAGE_TABLE', 'localStorage.'],
    ];

    for (const [relPath, expectedTable, forbiddenToken] of wave14Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define/use ${expectedTable}`).toContain(expectedTable);
      if (forbiddenToken) {
        expect(src, `${relPath} must eliminate ${forbiddenToken}`).not.toContain(forbiddenToken);
      }
    }
  });

  it('locks 100% zero switch statements across all active product TypeScript/TSX production files (Wave 14 invariant)', () => {
    const switchOffenders: string[] = [];
    for (const { file, content } of ALL_PROD_CORPUS) {
      const codeOnly = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      if (/\bswitch\s*\(/.test(codeOnly)) {
        switchOffenders.push(file.slice(REPO_ROOT.length + 1));
      }
    }
    expect(switchOffenders, 'Zero switch statements permitted across active TS/TSX production workspaces').toEqual([]);
  });

  it('locks 100% zero raw localStorage/sessionStorage accesses across all runtime TS/TSX modules outside canonical storage operators (Wave 14 invariant)', () => {
    const allowedStorageAdapterSuffixes = [
      'packages/shared/src/fsm/storage-schema-table.ts',
      'android/src/lib/browser-storage.ts',
      'android/src/traversal-relay/auth-page.ts',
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

  it('enforces Wave 15 cross-platform WebRTC diagnostics/DC/PC tables, touch gesture/effect tables, locked slice projection, Mac OTA phase table, and file entry open decision table', () => {
    const wave15Expectations: Array<[string, string, string?]> = [
      ['packages/shared/src/remote-window/webrtc-diagnostics-table.ts', 'WEBRTC_DATA_CHANNEL_ROLE_TABLE', 'switch ('],
      ['packages/shared/src/remote-window/webrtc-diagnostics-table.ts', 'WEBRTC_STATS_REPORT_EXTRACT_TABLE'],
      ['packages/shared/src/remote-window/webrtc-diagnostics-table.ts', 'WEBRTC_PEER_CONNECTION_STATE_ACTION_TABLE'],
      ['packages/shared/src/remote-window/stage-layout-config.ts', 'SAME_APP_PLACEMENT_STRATEGY_TABLE', 'switch ('],
      ['mac/src/app/remote-window/MacRemoteWindowClient.ts', 'MAC_STREAM_PHASE_TO_FSM_SYNC_TABLE', 'switch ('],
      ['mac/src/app/remote-window/MacRemoteWindowClient.ts', 'MAC_TRANSPORT_ON_CONNECTED_RECOVERY_TABLE'],
      ['mac/src/app/remote-window/MacRemoteWindowClient.ts', 'extractWebRtcStatsSnapshot'],
      ['android/src/lib/remote-window-receiver-runtime.ts', 'extractWebRtcStatsSnapshot', 'switch ('],
      ['android/src/lib/remote-window-receiver-runtime.ts', 'resolveWebRtcDataChannelRole'],
      ['android/src/lib/remote-window-touch-action-types.ts', 'TOUCH_GESTURE_MODE_TRAITS_TABLE', 'switch ('],
      ['android/src/components/terminal/useRemoteWindowSurfaceInput.ts', 'TOUCH_LOCAL_EFFECT_DISPATCH_TABLE', 'switch ('],
      ['android/src/components/terminal/remote-window-overlay-projection.ts', 'REMOTE_WINDOW_PHASE_META_TABLE', 'switch ('],
      ['mac/src/app/MacAppShell.tsx', 'MAC_OTA_INSTALL_PHASE_TABLE', 'switch ('],
      ['android/src/components/terminal/FileTransferSheet.tsx', 'FILE_ENTRY_OPEN_DECISION_TABLE', 'switch ('],
    ];

    for (const [relPath, expectedTable, forbiddenToken] of wave15Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define/use ${expectedTable}`).toContain(expectedTable);
      if (forbiddenToken) {
        expect(src, `${relPath} must eliminate ${forbiddenToken}`).not.toContain(forbiddenToken);
      }
    }
  });

  it('enforces Wave 16 cross-platform route/auth tables, Mac bridge transport dispatch table, session drawer tables, preview cell geometry table, Mac stage tables, and ConnectionsPage activation tables', () => {
    const wave16Expectations: Array<[string, string, string?]> = [
      ['packages/shared/src/connection/bridge-route-auth-table.ts', 'BRIDGE_AUTH_CLOSE_CODE_TABLE', 'switch ('],
      ['packages/shared/src/connection/bridge-route-auth-table.ts', 'DIRECT_ENDPOINT_ROUTE_RULE_TABLE'],
      ['packages/shared/src/connection/bridge-connection.ts', 'isBridgeAuthFailure'],
      ['packages/shared/src/connection/traversal/socket-helpers.ts', 'isTailscaleEndpointHost'],
      ['packages/shared/src/connection/traversal/recovery-coordinator.ts', 'isPrivateLanIpv4EndpointHost'],
      ['win/src/windows-terminal-session.ts', 'isBridgeAuthFailure'],
      ['mac/src/lib/bridge-transport-table.ts', 'MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE', 'switch ('],
      ['mac/src/lib/bridge-transport-table.ts', 'BRIDGE_SIBLING_SERVER_MATCH_TABLE'],
      ['mac/src/lib/bridge-transport.ts', 'dispatchMacBridgeServerMessage', 'else if'],
      ['android/src/lib/terminal-session-drawer-table.ts', 'DRAWER_EFFECTIVE_HOST_RESOLUTION_TABLE', 'switch ('],
      ['android/src/lib/terminal-session-drawer-table.ts', 'DRAWER_SCALAR_PROP_EQUALITY_TABLE'],
      ['android/src/lib/terminal-session-drawer-table.ts', 'DRAWER_ARRAY_PROP_EQUALITY_TABLE'],
      ['android/src/components/terminal/useTerminalSessionDrawerGroups.ts', 'collectTerminalSessionDrawerPropMismatches'],
      ['android/src/lib/terminal-preview-cell-geometry-table.ts', 'PREVIEW_CELL_EDGE_GEOMETRY_TABLE', 'switch ('],
      ['android/src/components/terminal/TerminalPreviewGrid.tsx', 'projectJunctionPreviewCellRects', 'else if'],
      ['mac/src/app/remote-window/mac-remote-window-stage-helpers.ts', 'DEDICATED_STREAM_AUTO_START_TABLE', 'switch ('],
      ['mac/src/app/remote-window/mac-remote-window-stage-helpers.ts', 'MAC_LOCAL_CLIPBOARD_WRITE_TABLE'],
      ['mac/src/app/remote-window/MacRemoteWindowStage.tsx', 'resolveDedicatedStreamAutoStart', 'else if'],
      ['android/src/pages/connections-page-helpers.tsx', 'STREAM_MACHINE_ACTIVATION_TABLE', 'switch ('],
      ['android/src/pages/connections-page-helpers.tsx', 'STREAM_CATALOG_POST_LOAD_LAUNCH_TABLE'],
      ['android/src/pages/ConnectionsPage.tsx', 'resolveStreamMachineActivationAction', 'else if'],
    ];

    for (const [relPath, expectedTable, forbiddenToken] of wave16Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define/use ${expectedTable}`).toContain(expectedTable);
      if (forbiddenToken) {
        expect(src, `${relPath} must eliminate ${forbiddenToken}`).not.toContain(forbiddenToken);
      }
    }
  });

  it('enforces Wave 17 terminal buffer window tables, video render mode tables, receiver track lane & media plan tables, file download integrity table, and MacTerminalPane interaction tables', () => {
    const wave17Expectations: Array<[string, string, string?]> = [
      ['packages/shared/src/connection/terminal-buffer-window-table.ts', 'TERMINAL_CACHE_TRIM_ANCHOR_TABLE', 'switch ('],
      ['packages/shared/src/connection/terminal-buffer-window-table.ts', 'TERMINAL_LOCAL_WINDOW_ALIGNMENT_TABLE'],
      ['packages/shared/src/connection/terminal-buffer-window-table.ts', 'TERMINAL_BUFFER_UPDATE_KIND_TABLE'],
      ['packages/shared/src/connection/terminal-buffer.ts', 'resolveUnclampedDesiredLocalWindow', 'else if'],
      ['android/src/lib/remote-window-overlay-runtime.ts', 'VIDEO_RENDER_PRIMARY_MODE_TABLE', 'else if'],
      ['android/src/lib/remote-window-overlay-runtime.ts', 'VIDEO_RENDER_ACTIVE_FRAME_STEP_TABLE'],
      ['android/src/lib/remote-window-receiver-runtime.ts', 'RECEIVER_TRACK_LANE_ADAPTER_TABLE', 'else if'],
      ['android/src/lib/remote-window-receiver-runtime.ts', 'RECEIVER_MEDIA_PLAN_RECONCILE_TABLE'],
      ['android/src/lib/file-transfer-session-runtime.ts', 'FILE_DOWNLOAD_COMPLETION_VALIDATION_TABLE', 'else if'],
      ['mac/src/app/MacTerminalPane.tsx', 'MAC_TAB_RENAME_KEY_ACTION_TABLE', 'else if'],
      ['mac/src/app/MacTerminalPane.tsx', 'MAC_PANE_DRAG_HIT_TRANSITION_TABLE'],
    ];

    for (const [relPath, expectedTable, forbiddenToken] of wave17Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define/use ${expectedTable}`).toContain(expectedTable);
      if (forbiddenToken) {
        expect(src, `${relPath} must eliminate ${forbiddenToken}`).not.toContain(forbiddenToken);
      }
    }
  });

  it('enforces Wave 18 image viewer touch table, reliable input telemetry tables, surface input & mirror zoom tables, viewport/buffer/panel/monitor tables, and locks 0 multi-branch else-if cascades (elseIf >= 2) across 100% of active production TS/TSX workspaces', () => {
    const wave18Expectations: Array<[string, string, string?]> = [
      ['android/src/lib/image-viewer-touch-table.ts', 'IMAGE_VIEWER_TOUCH_START_TABLE', 'switch ('],
      ['android/src/lib/image-viewer-touch-table.ts', 'ATTACHMENT_BATCH_DOWNLOAD_ACTION_TABLE'],
      ['android/src/components/terminal/AttachmentDrawer.tsx', 'resolveImageViewerTouchMove', 'else if'],
      ['android/src/components/terminal/RemoteScreenshotSheet.tsx', 'resolveImageViewerTouchMove', 'else if'],
      ['packages/shared/src/terminal/buffer-head-state.ts', 'BUFFER_HEAD_AVAILABLE_END_INDEX_TABLE', 'else if'],
      ['android/src/lib/shell-skeleton/viewport-profile.ts', 'SHELL_VIEWPORT_MODE_SPEC_TABLE', 'else if'],
      ['mac/src/app/remote-window/panel-screenshot-app-regions.ts', 'PANEL_SCREENSHOT_REGION_SOURCE_TABLE', 'else if'],
      ['android/src/lib/reliable-input/reliable-input-queue.ts', 'RELIABLE_WAIT_REASON_EVENT_NAME_TABLE', 'else if'],
      ['android/src/components/terminal/useRemoteWindowSurfaceInput.ts', 'SURFACE_LONG_PRESS_MODE_TABLE', 'else if'],
      ['android/src/components/useMirrorFixedZoomPan.ts', 'TWO_FINGER_LOCK_DECISION_TABLE', 'else if'],
      ['mac/src/app/server-directory/MacServerDirectoryRail.tsx', 'SERVER_DIRECTORY_LAUNCH_ACTION_TABLE', 'else if'],
      ['android/src/lib/monitor-probe/mock-monitor-probe.ts', 'MOCK_MONITOR_SCENARIO_ALERT_SPEC_TABLE', 'else if'],
      ['mac/electron/local-tmux.ts', 'ANSI_SGR_SET_FLAG_TABLE', 'else if'],
      ['mac/electron/local-tmux.ts', 'ANSI_SGR_COLOR_RANGE_TABLE'],
      ['mac/electron/ipc-rate-guard.ts', 'IPC_PARAM_FIELD_VALIDATOR_TABLE', 'else if'],
      ['packages/cli/src/terminal-session.ts', 'viewportCommandTable', 'else if'],
      ['packages/cli/src/connection.ts', 'responseSettlementTable', 'else if'],
    ];

    for (const [relPath, expectedTable, forbiddenToken] of wave18Expectations) {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(src, `${relPath} must define/use ${expectedTable}`).toContain(expectedTable);
      if (forbiddenToken) {
        expect(src, `${relPath} must eliminate ${forbiddenToken}`).not.toContain(forbiddenToken);
      }
    }

    const multiCascadeOffenders: string[] = [];
    for (const { file, content } of ALL_PROD_CORPUS) {
      const codeOnly = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const count = (codeOnly.match(/\belse\s+if\b/g) ?? []).length;
      if (count >= 2) {
        multiCascadeOffenders.push(`${file.slice(REPO_ROOT.length + 1)} (${count})`);
      }
    }
    expect(
      multiCascadeOffenders,
      'Zero production TS/TSX files across shared, android, mac, and win may contain multi-branch else-if cascades (elseIf >= 2)',
    ).toEqual([]);
  });
});
