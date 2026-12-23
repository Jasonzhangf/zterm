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

  it('keeps session transport-mode rebuild lifecycle out of modular shell orchestration', () => {
    const source = read('src/ModularShellHost.tsx');

    expect(source).not.toContain('const handleForceRelaySession = useCallback');
    expect(source).not.toContain('const handleUseAutoSession = useCallback');
    expect(source).not.toContain('app.session.force-relay');
    expect(source).not.toContain('app.session.use-auto');
    expect(source).not.toMatch(/closeSession\(sessionId\)[\s\S]*createSession\([\s\S]*switchSession\(sessionId\)/);
  });

  it('keeps modular TUI adapter from owning relay device stream sockets or reconnect timers', () => {
    const source = stripComments(read('src/LiveTuiRuntimeAdapter.tsx'));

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
      'src/modules/tui/MockTuiViews.tsx',
      'src/modules/stream/MockStreamViews.tsx',
      'src/lib/shell-skeleton/UnifiedFourCornerShell.tsx',
    ];

    for (const relativePath of surfaces) {
      const source = read(relativePath);
      expect(source, relativePath).not.toMatch(/\bcreateSession\s*\(/);
      expect(source, relativePath).not.toMatch(/\bswitchSession\s*\(/);
      expect(source, relativePath).not.toMatch(/\bcloseSession\s*\(/);
    }
  });

  it('keeps modular TUI views free of localStorage session-drawer filters', () => {
    const tuiViewSource = stripComments(read('src/modules/tui/MockTuiViews.tsx'));

    expect(tuiViewSource).not.toContain('SESSION_DRAWER_FILTER_STORAGE_KEY');
    expect(tuiViewSource).not.toContain('localStorage.getItem(\'zterm:session-drawer-filter\')');
  });

  it('keeps daemon width ownership limited to the adaptive subscriber lease owner in Rust daemon', () => {
    const tmuxSource = read('../packages/daemon-lite/src/operators/tmux.rs');
    expect(tmuxSource).toContain('resize-window');
    expect(tmuxSource).not.toContain('@zterm_adaptive_width_');
  });

  it('keeps terminal width mode storage owned by bridge settings only', () => {
    expect(existsSync(join(root, 'src/lib/device/TerminalWidthModeManager.ts'))).toBe(false);
    expect(existsSync(join(root, 'src/lib/terminal-width-mode-manager.ts'))).toBe(false);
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
});
