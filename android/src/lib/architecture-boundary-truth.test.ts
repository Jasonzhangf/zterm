import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

function read(relativePath: string) {
  return readFileSync(join(root, relativePath), 'utf8');
}

function stripComments(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('architecture boundary truth gate', () => {
  it('keeps this architecture gate wired into the feature-registry command', () => {
    const packageJson = read('package.json');

    expect(packageJson).toContain('src/lib/architecture-boundary-truth.test.ts');
  });

  it('keeps open-tab core intent policies explicit instead of fallback-named truth', () => {
    const source = read('src/lib/open-tab-intent.ts');

    expect(source).not.toContain('fallbackActiveSessionId');
    expect(source).not.toContain('fallbackSessionIds');
    expect(source).toContain('preserveActiveSessionId');
    expect(source).toContain('nextActiveCandidateSessionIds');
  });

  it('documents the boundary remediation plan as a required architecture input', () => {
    const agents = read('../AGENTS.md');
    const skill = read('../.agents/skills/terminal-buffer-truth/SKILL.md');
    const memory = read('MEMORY.md');

    const remediationPath = 'android/docs/audits/2026-07-02-architecture-boundary-remediation.md';
    expect(agents).toContain(remediationPath);
    expect(skill).toContain('android/docs/audits/2026-07-02-architecture-boundary-remediation.md');
    expect(memory).toContain('2026-07-02-architecture-boundary-remediation.md');
  });

  it('keeps session transport-mode rebuild lifecycle out of App page orchestration', () => {
    const source = read('src/App.tsx');

    expect(source).not.toContain('const handleForceRelaySession = useCallback');
    expect(source).not.toContain('const handleUseAutoSession = useCallback');
    expect(source).not.toContain('app.session.force-relay');
    expect(source).not.toContain('app.session.use-auto');
    expect(source).not.toMatch(/closeSession\(sessionId\)[\s\S]*createSession\([\s\S]*switchSession\(sessionId\)/);
  });

  it('keeps App from owning relay device stream sockets or reconnect timers', () => {
    const source = stripComments(read('src/App.tsx'));

    expect(source).toContain("from './hooks/useRelayDeviceStream'");
    expect(source).toContain('useRelayDeviceStream(');
    expect(source).not.toContain('new WebSocket');
    expect(source).not.toContain('relayDeviceSocketRef');
    expect(source).not.toContain('relayDeviceReconnectTimerRef');
    expect(source).not.toContain('computeRelayDeviceStreamReconnectDelay');
    expect(source).not.toContain('mergeRelayPresenceWithDirectoryTruth');
    expect(source).not.toContain('connectTraversalRelayDevicesStream');
    expect(source).not.toMatch(/\bsetTimeout\s*\(/);
  });

  it('keeps page and terminal UI components from owning session lifecycle primitives', () => {
    const surfaces = [
      'src/App.tsx',
      'src/pages/TerminalPage.tsx',
    ];

    for (const relativePath of surfaces) {
      const source = read(relativePath);
      expect(source, relativePath).not.toMatch(/\bcreateSession\s*\(/);
      expect(source, relativePath).not.toMatch(/\bswitchSession\s*\(/);
      expect(source, relativePath).not.toMatch(/\bcloseSession\s*\(/);
    }
  });

  it('keeps TerminalPage shell/debug chrome on typed plugin projections instead of inline duplicate owners', () => {
    const terminalPageSource = stripComments(read('src/pages/TerminalPage.tsx'));
    const shellUiSource = stripComments(read('src/pages/terminal-page-shell-ui.tsx'));
    const debugOverlaySource = stripComments(read('src/pages/TerminalPageDebugOverlay.tsx'));

    expect(terminalPageSource).toContain(
      "from '../lib/plugin-terminal-shell/terminal-shell-contract'",
    );
    expect(terminalPageSource).toContain('renderTerminalShell');
    expect(terminalPageSource).not.toContain("from './terminal-page-shell-ui'");
    expect(terminalPageSource).toContain("from '../lib/plugin-debug-console/debug-console-contract'");
    expect(terminalPageSource).not.toMatch(/\bconst\s+TerminalQuickBarShell\s*=/);
    expect(terminalPageSource).not.toMatch(/\bfunction\s+TerminalQuickBarShell\b/);
    expect(terminalPageSource).not.toMatch(/\bexport\s+const\s+TerminalNetworkBanner\s*=/);
    expect(terminalPageSource).not.toMatch(/\bconst\s+TerminalNetworkBanner\s*=/);
    expect(terminalPageSource).not.toContain("from './TerminalPageDebugOverlay'");
    expect(terminalPageSource).not.toMatch(/\bconst\s+TerminalDebugOverlay\s*=/);
    expect(terminalPageSource).not.toMatch(/\bfunction\s+TerminalDebugOverlay\b/);

    expect(shellUiSource).toMatch(/\bconst\s+TerminalQuickBarShell\s*=/);
    expect(shellUiSource).toMatch(/\bconst\s+TerminalNetworkBanner\s*=/);
    expect(debugOverlaySource).toMatch(/\bconst\s+TerminalDebugOverlay\s*=/);
  });

  it('keeps TerminalPage free of localStorage session-drawer filters', () => {
    const terminalPageSource = stripComments(read('src/pages/TerminalPage.tsx'));

    expect(terminalPageSource).not.toContain('SESSION_DRAWER_FILTER_STORAGE_KEY');
    expect(terminalPageSource).not.toContain('localStorage.getItem');
    expect(terminalPageSource).not.toContain('localStorage');
  });

  it('keeps daemon width ownership limited to the adaptive subscriber lease owner in Rust daemon', () => {
    const tmuxSource = read('../packages/daemon-lite/src/operators/tmux.rs');
    expect(tmuxSource).toContain('resize-window');
    expect(tmuxSource).not.toContain('@zterm_adaptive_width_');
  });

  it('keeps terminal width mode storage owned by bridge settings only', () => {
    expect(existsSync(join(root, 'src/lib/device/TerminalWidthModeManager.ts'))).toBe(false);
    expect(read('src/lib/terminal-width-mode-manager.ts')).not.toContain('localStorage');
    expect(read('../packages/shared/src/react/use-bridge-settings-storage.ts')).toContain('STORAGE_KEYS.BRIDGE_SETTINGS');
  });

  it('keeps legacy Node daemon retired from android/src/server', () => {
    expect(existsSync(join(root, 'src/server/server.ts'))).toBe(false);
    expect(existsSync(join(root, '../packages/daemon-lite/src/main.rs'))).toBe(true);
  });

  it('keeps session websocket reconnect decisions centralized in the transport lifecycle owner', () => {
    const inputRuntimeSource = stripComments(read('src/contexts/session-context-input-runtime.ts'));
    const reliableInputQueueSource = stripComments(read('src/lib/reliable-input/reliable-input-queue.ts'));
    const activityRuntimeSource = stripComments(read('src/contexts/session-context-activity-runtime.ts'));
    const sessionRuntimeSource = stripComments(read('src/contexts/session-context-session-runtime.ts'));
    const transportPlannerSource = stripComments(read('src/contexts/session-transport-open-helpers.ts'));
    const orchestrationSource = stripComments(read('src/contexts/session-context-session-orchestration-runtime.ts'));

    expect(existsSync(join(root, 'src/lib/transport/TransportManager.ts'))).toBe(false);
    expect(existsSync(join(root, 'src/lib/session/SessionConnector.ts'))).toBe(false);
    expect(existsSync(join(root, 'src/lib/session/SessionStore.ts'))).toBe(false);

    expect(inputRuntimeSource).not.toContain('reconnectSession');
    expect(inputRuntimeSource).not.toContain('probeOrReconnect');
    expect(inputRuntimeSource).not.toContain('shouldReconnectQueuedActiveInput');
    expect(inputRuntimeSource).not.toMatch(/cleanupSocket\s*\(/);
    expect(inputRuntimeSource).not.toMatch(/ws\.close|close\(4000/);
    expect(reliableInputQueueSource).not.toMatch(/ws\.close|close\(4000/);

    expect(activityRuntimeSource).not.toContain('probeOrReconnect');
    expect(activityRuntimeSource).not.toContain('forceReplaceTransport');
    expect(activityRuntimeSource).not.toContain('active-resume');
    expect(orchestrationSource).not.toContain('probeOrReconnect');
    expect(orchestrationSource).not.toContain('active-resume');

    expect(sessionRuntimeSource).not.toContain('forceReplaceTransport');
    expect(transportPlannerSource).not.toContain('forceReplaceTransport');
    expect(transportPlannerSource).not.toContain('shouldReconnectQueuedActiveInput');
    expect(transportPlannerSource).not.toContain('active-resume');
    expect(transportPlannerSource).not.toContain("'force-replace'");
    expect(transportPlannerSource).toContain("reason: 'pending-open'");
    expect(transportPlannerSource).toContain("reason: 'stale-pending-open'");
    expect(transportPlannerSource).toContain('pendingTransportOpen && options.pendingTransportOpenStale');
    expect(activityRuntimeSource).not.toContain("'stale-pending-open'");
    expect(inputRuntimeSource).not.toContain("'stale-pending-open'");
    expect(orchestrationSource).not.toContain("'stale-pending-open'");
    expect(sessionRuntimeSource).toContain('pendingTransportOpenStale');
    expect(sessionRuntimeSource).toContain('deletePendingSessionTransportOpenIntent');
    expect(sessionRuntimeSource).toContain('cleanupControlSocket?.(options.sessionId, true)');
  });

  it('keeps UI lifecycle refresh data-only instead of owning reconnect or channel reopen', () => {
    const lifecycleSource = stripComments(read('src/contexts/session-context-lifecycle.ts'));
    const activityRuntimeSource = stripComments(read('src/contexts/session-context-activity-runtime.ts'));
    const infraFacadeSource = stripComments(read('src/contexts/session-context-infra-facade-runtime.ts'));
    const orchestrationSource = stripComments(read('src/contexts/session-context-transport-orchestration-runtime.ts'));

    // Foreground/background, tab reentry, and refresh ticks are data-refresh
    // sources. Only an explicit user resume may open or rebuild a transport.
    expect(lifecycleSource).not.toContain('allowReconnectIfUnavailable');
    expect(lifecycleSource).not.toMatch(/\breconnectSession\s*\(/);
    expect(lifecycleSource).not.toContain("source: 'explicit-resume',");
    expect(lifecycleSource).toContain("source: 'foreground-resume'");

    // The refresh runtime may only reach reconnect when the source is the
    // explicit user resume intent, never for lifecycle/tick sources.
    expect(activityRuntimeSource).toContain("options.refreshOptions.source === 'explicit-resume'");
    expect(activityRuntimeSource).not.toContain('allowReconnectIfUnavailable');

    // Body demand reconciliation must not reopen closed channels by itself; it
    // only projects body-subscribed state onto an existing open channel.
    expect(infraFacadeSource).not.toContain('reopenSessionTerminalChannelRef');
    expect(infraFacadeSource).not.toContain("channel?.state === 'closed'");

    // A UI foreground-resume projection is data-only; it may not wake
    // transport scheduled reconnects.
    const foregroundGuardIndex = orchestrationSource.indexOf("options.signal.source === 'foreground-resume'");
    const wakeReconnectsIndex = orchestrationSource.indexOf('const shouldWakeReconnects =');
    expect(foregroundGuardIndex).toBeGreaterThanOrEqual(0);
    expect(wakeReconnectsIndex).toBeGreaterThan(foregroundGuardIndex);
    expect(orchestrationSource).toContain('options.signal.connected === true');
    expect(orchestrationSource).not.toMatch(
      /shouldWakeReconnects\s*=\s*options\.signal\.source\s*===\s*'foreground-resume'/,
    );
  });

  it('keeps traversal sockets from owning a second default reconnect state machine', () => {
    const source = stripComments(read('../packages/shared/src/connection/traversal/socket.ts'));

    expect(source).toContain(
      'this.autoReconnect = !this.boundInitial && options.autoReconnect === true',
    );
    expect(source).not.toContain('this.autoReconnect = options.autoReconnect !== false');
  });

  it('keeps the mainline call map free of force-replace lifecycle semantics', () => {
    const callMap = read('docs/wiki/mainline-call-map.json');

    expect(callMap).not.toContain('force replace');
    expect(callMap).not.toContain('force replacement');
    expect(callMap).not.toContain('stale probe timeout');
    expect(callMap).toContain('same-socket head request');
    expect(callMap).toContain('explicit unavailable reconnect intent');
  });

  it('keeps control and debug planes out of business request/response payload contracts', () => {
    const controlContract = read('../packages/shared/src/terminal/control-contract.ts');
    const debugContract = read('../packages/shared/src/terminal/debug-contract.ts');
    const protocolSource = read('../packages/shared/src/connection/protocol.ts');
    const businessBodyFields = [
      'terminalRow',
      'bufferLines',
      'payloadText',
      'terminalText',
      'mirrorRows',
      'fileChunk',
      'mediaFrame',
      'sessionPayload',
      'sparseRows',
      'terminalBody',
    ];
    const controlDebugFields = [
      'commandId',
      'correlationId',
      'debugEvent',
      'debugSnapshot',
      'dropCount',
      'controlPlaneBrand',
    ];

    for (const field of businessBodyFields) {
      expect(controlContract, `control contract must not carry ${field}`).not.toContain(field);
      expect(debugContract, `debug contract must not carry ${field}`).not.toContain(field);
    }
    for (const field of controlDebugFields) {
      expect(protocolSource, `business protocol must not carry ${field}`).not.toContain(field);
    }

    expect(controlContract).toContain('readonly params: T');
    expect(debugContract).toContain('readonly payload: Readonly<S>');
  });

  it('enforces single-entry typed UI intent channel instead of ad-hoc DOM CustomEvent side-channels', () => {
    const channelSource = stripComments(read('src/pages/terminal-ui-intent-channel.ts'));
    expect(channelSource).toContain('export function emitTerminalUiIntent');
    expect(channelSource).toContain('export function subscribeTerminalUiIntent');

    const forbiddenEvents = [
      'zterm:open-attachment-drawer',
      'zterm:preview-attachment',
      'zterm:open-file-transfer',
      'zterm:terminal-page-visible',
      'zterm:terminal-page-closed',
    ];
    const guardedSurfaces = [
      'src/App.tsx',
      'src/pages/TerminalPage.tsx',
      'src/pages/useTerminalFileAndResourceDomain.ts',
      'src/components/terminal/AttachmentDrawer.tsx',
    ];
    for (const surface of guardedSurfaces) {
      const source = stripComments(read(surface));
      for (const eventName of forbiddenEvents) {
        expect(source, `${surface} must not use DOM side-channel ${eventName}`).not.toContain(eventName);
      }
    }
  });

  it('routes Harmony foreground lifecycle through the typed native lifecycle channel', () => {
    const channelSource = stripComments(read('src/lib/native-lifecycle-channel.ts'));
    const lifecycleSource = stripComments(read('src/hooks/useOpenTabLifecycleEffects.ts'));
    expect(channelSource).toContain('export interface NativeLifecycleChannel');
    expect(channelSource).toContain('notifyForegroundResume(): void');
    expect(channelSource).toContain('export function subscribeNativeForegroundResume');
    expect(channelSource).toContain('window.ZTermNativeLifecycle = channel');
    expect(lifecycleSource).toContain('subscribeNativeForegroundResume(onNativeForegroundResume)');
    expect(lifecycleSource).not.toContain('zterm-native-foreground-resume');
  });

  it('keeps cross-platform remote-window geometry, target grouping, and codec atoms single-owned in @zterm/shared', () => {
    const androidHelpers = stripComments(read('src/components/terminal/remote-window-overlay-helpers.ts'));
    const androidReceiver = stripComments(read('src/lib/remote-window-receiver-runtime.ts'));
    const macClient = stripComments(read('../mac/src/app/remote-window/MacRemoteWindowClient.ts'));

    const sharedOwnedFunctions = [
      'isDesktopDisplayTarget',
      'resolveAspectRect',
      'resolveRenderedMediaContentRect',
      'resolveRemoteWindowCanvasPixelSize',
      'resolveRemoteWindowDisplaySourceSize',
      'resolveRemoteWindowAppName',
      'remoteWindowTargetArea',
    ];
    for (const fnName of sharedOwnedFunctions) {
      expect(
        androidHelpers,
        `remote-window-overlay-helpers.ts must re-export ${fnName} from @zterm/shared instead of redefining it`,
      ).not.toMatch(new RegExp(`\\bfunction\\s+${fnName}\\b`));
    }

    expect(androidReceiver).toContain('negotiateRemoteWindowReceiverOffer');
    expect(androidReceiver).not.toContain('setCodecPreferences');
    expect(macClient).toContain('negotiateRemoteWindowReceiverOffer');
    expect(macClient).not.toContain('setCodecPreferences');
  });

  it('guards against media-catalog disconnect storms, non-RunLoop ObjC autorelease leaks, and hung sidecar deadlocks', () => {
    const streamPane = stripComments(read('src/pages/WorkspaceStreamPane.tsx'));
    expect(streamPane).toContain('NON_TRANSPORT_CATALOG_ERROR_MARKERS');
    expect(streamPane).toContain('无法读取主机的串流窗口列表');
    expect(streamPane).toContain('remote_window_catalog_unavailable');
    expect(streamPane).not.toMatch(/initialTargetsRecoveryAttemptRef\.current\s*=\s*0;?\s*\}\s*,\s*\[\s*connectedId\b/);

    const captureSwift = read('../rust/crates/zterm-capture-vt/native/capture_vt.swift');
    for (const symbol of ['zterm_list_window_targets_json', 'zterm_cu_capture_screenshot_json']) {
      const marker = `@_cdecl("${symbol}")`;
      const idx = captureSwift.indexOf(marker);
      expect(idx, `${symbol} must exist`).toBeGreaterThanOrEqual(0);
      const next = captureSwift.indexOf('@_cdecl(', idx + marker.length);
      const body = captureSwift.slice(idx + marker.length, next === -1 ? undefined : next);
      expect(body, `${symbol} must wrap its body in autoreleasepool`).toContain('autoreleasepool {');
    }

    const mediaBridge = read('../packages/daemon-lite/src/operators/media_bridge.rs');
    expect(mediaBridge).toContain('HUNG_RESTART_FAILURE_THRESHOLD');
    expect(mediaBridge).toContain('HUNG_RESTART_COOLDOWN_MS');
    expect(mediaBridge).toContain('report_catalog_failure_and_recover');
  });
});
