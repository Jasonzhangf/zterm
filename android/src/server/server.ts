/**
 * zterm Android WebSocket 服务端
 *
 * 目标：tmux/daemon 作为 authoritative terminal truth，移动端只接收 mirror。
 * daemon 只维护每个 tmux session 的 canonical buffer，并向客户端发送最新连续 buffer-sync。
 *
 * 修正：buffer 真源按 tmux session mirror 维护，而不是按 websocket/tab 各自维护。
 */

import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import { execFileSync, spawn } from 'child_process';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { homedir } from 'os';
import type {
  BridgeServerMessage as ServerMessage,
  TerminalSessionCatalogEntry,
} from '@zterm/shared/protocol';
import {
  buildDaemonSessionName,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_SESSION_NAME,
  WTERM_CONFIG_DISPLAY_PATH,
} from '@zterm/shared/mobile-config';
import { getWtermHomeDir, getWtermUpdatesDir, resolveDaemonRuntimeConfig } from './daemon-config';
import {
  buildDaemonConnectionEndpointCandidates,
  resolveDaemonTailscaleUpdateManifestUrl,
} from './daemon-connection-endpoint-runtime';
import { createTraversalRelayHostClient } from './relay-client';
import { buildBufferHeadPayload, buildChangedRangesBufferSyncPayload } from './buffer-sync-contract';
import { DEFAULT_TERMINAL_SESSION_VIEWPORT, resolveAttachGeometry } from './mirror-geometry';
import { createTerminalMirrorCaptureRuntime } from './terminal-mirror-capture';
import { revealFileOnHost } from './reveal-file-on-host';
import { dispatchScheduledJob } from './schedule-dispatch';
import { createRuntimeDebugStore, resolveDebugRouteLimit } from './runtime-debug-store';
import { DebugPermissionService } from '@zterm/shared/terminal/debug-contract';
import { loadScheduleStore, saveScheduleStore } from './schedule-store';
import {
  createTerminalRuntime,
  type TerminalTransportSubscriber,
  type SessionMirror,
} from './terminal-runtime';
import { createTerminalFileTransferRuntime } from './terminal-file-transfer-runtime';
import { createTerminalFileTransferMessageRuntime } from './terminal-file-transfer-message-runtime';
import { createTerminalMessageRuntime } from './terminal-message-runtime';
import { sendRustMediaClipboardAndPaste } from './rust-media-bridge';
import { createDaemonSessionCatalogRuntime } from './daemon-session-catalog-runtime';
import { createTerminalAttachmentMessageRuntime } from './terminal-attachment-message-runtime';
import { createTerminalChannelMuxRuntime } from './terminal-channel-mux-runtime';
import { createDaemonInputQueueRuntime } from './daemon-input-queue-runtime';
import { createTerminalHttpRuntime } from './terminal-http-runtime';
import { createDaemonPublicV1Runtime } from './daemon-public-v1-runtime';
import { resolveFileTransferListPath } from './file-transfer-path';
import { createAttachmentDeliveryRuntime } from './attachment-delivery-runtime';
import {
  createTerminalScheduleRuntime,
  type TerminalScheduleRuntime,
} from './terminal-schedule-runtime';
import {
  createTerminalControlRuntime,
  discoverTmuxSocketPaths,
  type TerminalControlRuntime,
} from './terminal-control-runtime';
import {
  createWezTermBackendRuntime,
  createWezTermCommandRunner,
} from './wezterm-backend';
import { createWindowsMirrorBackendRuntime } from './windows-mirror-backend';
import { createHerdrBackendRuntime } from './herdr-backend-runtime';
import { createRexBackendRuntime } from './rex-backend';
import {
  isHerdrExecutableAvailable,
  isRexExecutableAvailable,
  resolveTerminalBackendKind,
  resolveHerdrExecutable,
  resolveRexExecutable,
  resolveWezTermExecutable,
} from './terminal-backend-selection';
import {
  createTerminalTransportRuntime,
  type DaemonTransportConnection,
} from './terminal-transport-runtime';
import { createTerminalDebugRuntime } from './terminal-debug-runtime';
import { createTerminalCoreSupport } from './terminal-core-support';
import {
  createTerminalDaemonRuntime,
  resolveTmuxBinary,
} from './terminal-daemon-runtime';
import { createTerminalBridgeRuntime } from './terminal-bridge-runtime';
import { createTerminalAttachTokenRuntime } from './terminal-attach-token-runtime';
import { createDaemonAppMessagingRuntime } from './daemon-app-messaging-runtime';
import { createDaemonAppGateway } from './daemon-app-websocket-runtime';
import { captureRemoteScreenshotWithDaemon } from './remote-screenshot-daemon';
import { createDefaultRemoteWindowCatalogRuntime } from './remote-window-catalog-runtime';
import { createTerminalPerformanceTraceStore } from '@zterm/shared/terminal/performance-trace';
import { resolveStandardTmuxRunRoot } from '@zterm/shared/terminal/tmux-socket-path';
import { createAdaptiveWidthOwnershipStore } from './adaptive-width-ownership-store';
import {
  compileAllDagpipePhases,
  DEFAULT_MIRROR_NO_HOLE_DIFF_POLICY,
  mirrorPublishChangedRanges,
  runControlDispatch,
} from './dagpipe-bridge';

const DAEMON_CONFIG = resolveDaemonRuntimeConfig();
const PORT = DAEMON_CONFIG.port || DEFAULT_BRIDGE_PORT;
const HOST = DAEMON_CONFIG.host || DEFAULT_DAEMON_HOST;

const TERMINAL_BACKEND_KIND = resolveTerminalBackendKind();
const TMUX_BINARY = resolveTmuxBinary();
let wakeHerdrMirror: (sessionName: string) => void = () => undefined;
const createConfiguredHerdrBackendRuntime = () => createHerdrBackendRuntime({
  executable: resolveHerdrExecutable(),
  maxMirrorLines: DAEMON_CONFIG.terminalCacheLines,
  onLiveActivity: (sessionName) => wakeHerdrMirror(sessionName),
});
const createConfiguredRexBackendRuntime = () => createRexBackendRuntime({
  executable: resolveRexExecutable(),
  maxMirrorLines: DAEMON_CONFIG.terminalCacheLines,
  defaultCols: DEFAULT_TERMINAL_SESSION_VIEWPORT.cols,
  defaultRows: DEFAULT_TERMINAL_SESSION_VIEWPORT.rows,
});
const TERMINAL_BACKEND_RUNTIME = TERMINAL_BACKEND_KIND === 'wezterm'
  ? ((process.env.ZTERM_TERMINAL_BACKEND || '').trim().toLowerCase() === 'wezterm'
    ? createWezTermBackendRuntime({
        runner: createWezTermCommandRunner(resolveWezTermExecutable()),
        maxMirrorLines: DAEMON_CONFIG.terminalCacheLines,
      })
    : createWindowsMirrorBackendRuntime({
        defaultCols: DEFAULT_TERMINAL_SESSION_VIEWPORT.cols,
        defaultRows: DEFAULT_TERMINAL_SESSION_VIEWPORT.rows,
      }))
  : TERMINAL_BACKEND_KIND === 'herdr'
    ? createConfiguredHerdrBackendRuntime()
    : TERMINAL_BACKEND_KIND === 'rex'
      ? createConfiguredRexBackendRuntime()
    : null;
const HERDR_BACKEND_RUNTIME = TERMINAL_BACKEND_RUNTIME && TERMINAL_BACKEND_KIND === 'herdr'
  ? TERMINAL_BACKEND_RUNTIME
  : isHerdrExecutableAvailable()
    ? createConfiguredHerdrBackendRuntime()
    : null;
const REX_BACKEND_RUNTIME = TERMINAL_BACKEND_RUNTIME && TERMINAL_BACKEND_KIND === 'rex'
  ? TERMINAL_BACKEND_RUNTIME
  : isRexExecutableAvailable(resolveRexExecutable())
    ? createConfiguredRexBackendRuntime()
    : null;
const TERMINAL_BACKEND_RUNTIMES = {
  ...(HERDR_BACKEND_RUNTIME ? { herdr: HERDR_BACKEND_RUNTIME } : {}),
  ...(REX_BACKEND_RUNTIME ? { rex: REX_BACKEND_RUNTIME } : {}),
  ...(TERMINAL_BACKEND_KIND === 'wezterm' && TERMINAL_BACKEND_RUNTIME ? { wezterm: TERMINAL_BACKEND_RUNTIME } : {}),
};
const DEFAULT_SESSION_NAME = process.env.ZTERM_DEFAULT_SESSION || 'zterm';
const DAEMON_SESSION_NAME = DAEMON_CONFIG.sessionName || buildDaemonSessionName(PORT);
const HIDDEN_TMUX_SESSIONS = new Set([DAEMON_SESSION_NAME, DEFAULT_DAEMON_SESSION_NAME, 'zterm-daemon-keepalive']);
const AUTO_COMMAND_DELAY_MS = 180;
const REQUIRED_AUTH_TOKEN = DAEMON_CONFIG.authToken;
const MAX_CAPTURED_SCROLLBACK_LINES = DAEMON_CONFIG.terminalCacheLines;
const WTERM_HOME_DIR = getWtermHomeDir(homedir());
const UPDATES_DIR = getWtermUpdatesDir(homedir());
const UPLOAD_DIR = join(WTERM_HOME_DIR, 'uploads');
const DOWNLOADS_DIR = join(homedir(), 'Downloads', 'zterm');
const LOG_DIR = join(WTERM_HOME_DIR, 'logs');
const ATTACHMENTS_DIR = join(WTERM_HOME_DIR, 'attachments');
const ADAPTIVE_WIDTH_OWNERSHIP_STORE = createAdaptiveWidthOwnershipStore();
const APP_UPDATE_VERSION_CODE = Number.parseInt(process.env.ZTERM_APP_UPDATE_VERSION_CODE || '', 10);
const APP_UPDATE_VERSION_NAME = (process.env.ZTERM_APP_UPDATE_VERSION_NAME || '').trim();
const APP_UPDATE_MANIFEST_URL = (process.env.ZTERM_APP_UPDATE_MANIFEST_URL || '').trim();
const DAEMON_TAILSCALE_UPDATE_MANIFEST_URL = resolveDaemonTailscaleUpdateManifestUrl({ bridgePort: PORT });
const WS_HEARTBEAT_INTERVAL_MS = 2000;
const STARTUP_PORT_CONFLICT_EXIT_CODE = 78;
const DAEMON_RUNTIME_DEBUG = process.env.ZTERM_DAEMON_DEBUG_LOG === '1';
const MAX_CLIENT_DEBUG_BATCH_LOG_ENTRIES = 8;
const MAX_CLIENT_DEBUG_LOG_PAYLOAD_CHARS = 900;
const daemonDebugPermissionService = new DebugPermissionService();
const MEMORY_GUARD_INTERVAL_MS = 30_000;
const daemonSessionObservationHistory = new Map<string, {
  processName?: string;
  processId?: string;
  processGroupId: string;
  firstSeenAt: number;
  lastFingerprint: string;
  candidateStatus: import('@zterm/shared/protocol').TerminalSessionAgentStatus;
  candidateSince: number;
  idleConfirmations: number;
  lastPublishedAt?: number;
}>();
const readDaemonProcessGroup = (pid: string) => new Promise<{
  groupId: string;
  alive: boolean;
} | undefined>((resolve) => {
  const child = spawn('ps', ['-o', 'pgid=,stat=', '-p', pid], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.on('error', () => resolve(undefined));
  child.on('close', () => {
    const [groupId, state] = stdout.trim().split(/\s+/u);
    resolve(groupId && state ? { groupId, alive: !state.includes('Z') } : undefined);
  });
});
const MEMORY_GUARD_MAX_RSS_BYTES = 2.5 * 1024 * 1024 * 1024;
const MEMORY_GUARD_MAX_HEAP_USED_BYTES = 1.5 * 1024 * 1024 * 1024;
const MEMORY_GUARD_MAX_EXTERNAL_BYTES = 1 * 1024 * 1024 * 1024;
const MIRROR_NO_HOLE_DIFF_POLICY = DEFAULT_MIRROR_NO_HOLE_DIFF_POLICY;

const DAGPIPE_COMPILE_RESULT = compileAllDagpipePhases();
if (!DAGPIPE_COMPILE_RESULT.ok) {
  throw new Error(`DAGpipe all-phase compile failed: ${DAGPIPE_COMPILE_RESULT.error}`);
}
console.log('[server] DAGpipe all-phase operators compiled: native runtime active');

function dispatchControlRequest(request: {
  commandType: string;
  commandId: string;
  correlationId: string;
  subject: string;
  capabilities: readonly string[];
  params: unknown;
  ownerByCommand: Record<string, string>;
}): { ok: true; ownerId: string } | { ok: false; code: string; message: string } {
  const result = runControlDispatch({
    execution_id: `control-dispatch:${request.commandType}:${Date.now()}`,
    attempt_id: '1',
    inputs: {
      'arc.control_ingress': {
        commandId: request.commandId,
        correlationId: request.correlationId,
        commandType: request.commandType,
        subject: request.subject,
        capabilities: request.capabilities,
        params: request.params,
      },
      'arc.capability_policy': {
        ownerByCommand: request.ownerByCommand,
      },
    },
  });
  if (!result.ok) {
    return { ok: false, code: 'dagpipe_control_failed', message: result.error };
  }
  const output = result.outputs['arc.control_result'] as { ok: boolean; ownerId?: string };
  if (!output?.ok || !output.ownerId) {
    return { ok: false, code: 'dagpipe_control_route_failed', message: 'control dispatch did not produce an owner' };
  }
  return { ok: true, ownerId: output.ownerId };
}

const sessions = new Map<string, TerminalTransportSubscriber>();
const connections = new Map<string, DaemonTransportConnection>();
const mirrors = new Map<string, SessionMirror>();
const scheduleStore = loadScheduleStore();
const clientRuntimeDebugStore = createRuntimeDebugStore();
const daemonRuntimeDebugStore = createRuntimeDebugStore();
const performanceTraceStore = createTerminalPerformanceTraceStore({ limit: 5000 });
const attachmentDeliveryRuntime = createAttachmentDeliveryRuntime({ rootDir: ATTACHMENTS_DIR });
const terminalAttachTokenRuntime = createTerminalAttachTokenRuntime();
let terminalScheduleRuntime: TerminalScheduleRuntime;
let terminalControlRuntime: TerminalControlRuntime;
let daemonInputQueueRuntime!: ReturnType<typeof createDaemonInputQueueRuntime>;
const daemonInputQueueRuntimeProxy: ReturnType<typeof createDaemonInputQueueRuntime> = {
  handleInputMessage: (connection, payload) =>
    daemonInputQueueRuntime.handleInputMessage(connection, payload),
  enqueueBackendInput: (sessionName, payload, appendEnter, backendKind) =>
    daemonInputQueueRuntime.enqueueBackendInput(sessionName, payload, appendEnter, backendKind),
  enqueueLiveMirrorInput: (sessionName, payload, appendEnter, shouldWrite, backendKind) =>
    daemonInputQueueRuntime.enqueueLiveMirrorInput(
      sessionName,
      payload,
      appendEnter,
      shouldWrite,
      backendKind,
    ),
  disposeLiveMirrorInputBatch: (sessionName, reason, backendKind) =>
    daemonInputQueueRuntime.disposeLiveMirrorInputBatch(sessionName, reason, backendKind),
};
let terminalTransportRuntimeSendMessage: (session: TerminalTransportSubscriber, message: ServerMessage) => void;
let remoteWindowCatalogRuntime: ReturnType<typeof createDefaultRemoteWindowCatalogRuntime>;
const terminalDebugRuntime = createTerminalDebugRuntime({
  daemonRuntimeDebugEnabled: DAEMON_RUNTIME_DEBUG,
  maxClientDebugBatchLogEntries: MAX_CLIENT_DEBUG_BATCH_LOG_ENTRIES,
  maxClientDebugLogPayloadChars: MAX_CLIENT_DEBUG_LOG_PAYLOAD_CHARS,
  clientRuntimeDebugStore,
  daemonRuntimeDebugStore,
  debugPermissionService: daemonDebugPermissionService,
});
const terminalCoreSupport = createTerminalCoreSupport({
  defaultSessionName: DEFAULT_SESSION_NAME,
  maxCapturedScrollbackLines: MAX_CAPTURED_SCROLLBACK_LINES,
});
const {
  logTimePrefix,
  daemonRuntimeDebug,
  setDaemonRuntimeDebugEnabled,
  setDaemonRuntimeDebugLease,
  summarizePayload,
  handleClientDebugLog,
  handleClientDebugSnapshot,
} = terminalDebugRuntime;
const {
  resolveMirrorCacheLines,
  sanitizeSessionName,
  getMirrorKey,
  mirrorCursorEqual,
  normalizeTerminalCols,
  normalizeTerminalRows,
  normalizeBufferSyncRequestPayload,
} = terminalCoreSupport;
const terminalMirrorCapture = createTerminalMirrorCaptureRuntime({
  resolveMirrorCacheLines,
  runTmux: (args) => terminalControlRuntime.runTmux(args),
  runTmuxForSession: (args, sessionName) => terminalControlRuntime.runTmuxForSession(args, sessionName),
  runTmuxAsyncForSession: (args, sessionName) => terminalControlRuntime.runTmuxAsyncForSession(args, sessionName),
  runTmuxAsyncForTarget: (args, target) => terminalControlRuntime.runTmuxAsyncForTarget(args, target),
  buildExactTmuxPaneTarget: (sessionName) => terminalControlRuntime.buildExactTmuxPaneTarget(sessionName),
  logTimePrefix,
  wezTermBackend: TERMINAL_BACKEND_RUNTIME,
  terminalBackendKind: TERMINAL_BACKEND_KIND,
  backendRuntimes: TERMINAL_BACKEND_RUNTIMES,
});
const terminalRuntime = createTerminalRuntime({
  defaultSessionName: DEFAULT_SESSION_NAME,
  defaultViewport: DEFAULT_TERMINAL_SESSION_VIEWPORT,
  sessions,
  mirrors,
  sendMessage: (session, message) => terminalTransportRuntimeSendMessage(session, message),
  sendText: (transport, text) => terminalTransportRuntime.sendText(transport, text),
  recordPerformanceTrace: (record) => performanceTraceStore.record(record),
  sendScheduleStateToSession: (session, sessionName) =>
    terminalScheduleRuntime.sendScheduleStateToSession(session, sessionName),
  buildConnectedPayload: (sessionId, requestOrigin) => terminalHttpRuntime.buildConnectedPayload(sessionId, requestOrigin),
  buildBufferHeadPayload: (sessionId, mirror) => buildBufferHeadPayload(sessionId, mirror),
  buildChangedRangesBufferSyncPayload: (mirror, changedRanges) => buildChangedRangesBufferSyncPayload(mirror, changedRanges),
  sanitizeSessionName,
  getMirrorKey,
  resolveMirrorSessionProvenance: (sessionName, backend) => {
    try {
      const identity = terminalControlRuntime.readSessionIdentity({ backend, sessionName });
      if (!identity) {
        return null;
      }
      const resolution = terminalControlRuntime.resolveExistingSession(
        identity.stableId,
        backend,
        sessionName,
      );
      return resolution.ok ? resolution.session : null;
    } catch (error) {
      console.warn(
        `[server] mirror session provenance unavailable for ${sessionName}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  },
  normalizeTerminalCols,
  normalizeTerminalRows,
  resolveAttachGeometry,
  readTmuxPaneMetrics: (sessionName, backend) => terminalMirrorCapture.readTmuxPaneMetrics(sessionName, backend),
  resizeBackendSession: (sessionName, geometry, backend, operation) => {
    if ((backend || 'tmux') === 'tmux' && TERMINAL_BACKEND_KIND !== 'wezterm') {
      terminalControlRuntime.runTmuxForSession([
        'resize-window',
        '-t',
        terminalControlRuntime.buildExactTmuxSessionTarget(sessionName),
        '-x',
        String(geometry.cols),
        ...(operation === 'release' ? ['-y', String(geometry.rows)] : []),
      ], sessionName);
      return;
    }
    const externalBackend = backend === 'herdr'
      ? HERDR_BACKEND_RUNTIME
      : backend === 'rex'
        ? REX_BACKEND_RUNTIME
        : TERMINAL_BACKEND_RUNTIMES.wezterm;
    if (!externalBackend?.resizeSession) {
      throw new Error(`${backend || 'unknown'} backend does not support resize`);
    }
    externalBackend.resizeSession(sessionName, geometry);
  },
  assertTmuxSessionExists: (sessionName, backend, stableId) => {
    if (stableId && (backend === 'tmux' || backend === 'herdr' || backend === 'rex')) {
      const resolution = terminalControlRuntime.resolveExistingSession(
        stableId,
        backend,
        sessionName,
      );
      if (!resolution.ok) {
        throw new Error(`${resolution.code}: ${resolution.message}`);
      }
      return;
    }
    if (backend === 'herdr') {
      if (!HERDR_BACKEND_RUNTIME) {
        throw new Error('herdr backend is not available on this daemon');
      }
      if (!HERDR_BACKEND_RUNTIME.listSessions().some((session) => session.sessionName === sessionName)) {
        throw new Error(`herdr session not found: ${sessionName}`);
      }
      return;
    }
    if (backend === 'rex') {
      if (!REX_BACKEND_RUNTIME) {
        throw new Error('rex backend is not available on this daemon');
      }
      if (!REX_BACKEND_RUNTIME.listSessions().some((session) => session.sessionName === sessionName)) {
        throw new Error(`rex session not found: ${sessionName}`);
      }
      return;
    }
    if (TERMINAL_BACKEND_KIND === 'wezterm') {
      if (!TERMINAL_BACKEND_RUNTIMES.wezterm?.listSessions().some((session) => session.sessionName === sessionName)) {
        throw new Error(`wezterm session not found: ${sessionName}`);
      }
      return;
    }
    terminalControlRuntime.runTmuxForSession([
      'has-session', '-t', terminalControlRuntime.buildExactTmuxSessionTarget(sessionName),
    ], sessionName);
  },
  resolveTerminalSessionBackend: (sessionName) => terminalControlRuntime.resolveTerminalSessionBackend(sessionName),
  captureMirrorAuthoritativeBufferFromTmux: terminalMirrorCapture.captureMirrorAuthoritativeBufferFromTmux,
  mirrorBufferChanged: (mirror, previousStartIndex, previousLines) => {
    const result = mirrorPublishChangedRanges({
      sourceReadback: {
        revision: mirror.revision + 1,
        bufferStartIndex: mirror.bufferStartIndex,
        bufferLines: mirror.bufferLines,
        rows: mirror.rows,
        cols: mirror.cols,
        cursorKeysApp: mirror.cursorKeysApp,
        cursor: mirror.cursor ?? null,
      },
      prevMirrorSnapshot: {
        revision: mirror.revision,
        bufferStartIndex: previousStartIndex,
        bufferLines: previousLines,
      },
      diffPolicy: MIRROR_NO_HOLE_DIFF_POLICY,
    });
    if (!result.ok) {
      throw new Error(`DAGpipe mirror publish failed: ${result.error}`);
    }
    return result.ranges;
  },
  mirrorCursorEqual,
  daemonInputQueue: daemonInputQueueRuntimeProxy,
  autoCommandDelayMs: AUTO_COMMAND_DELAY_MS,
  waitMs: (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)),
  runTmuxForSession: (args, sessionName) => terminalControlRuntime.runTmuxForSession(args, sessionName),
  buildExactTmuxSessionTarget: (sessionName) => terminalControlRuntime.buildExactTmuxSessionTarget(sessionName),
  adaptiveWidthOwnershipStore: ADAPTIVE_WIDTH_OWNERSHIP_STORE,
  daemonRuntimeDebug,
  logTimePrefix,
});
wakeHerdrMirror = (sessionName) => {
  const mirror = mirrors.get(getMirrorKey(sessionName, 'herdr'));
  if (mirror) {
    terminalRuntime.scheduleMirrorLiveSync(mirror, 0);
  }
};
const terminalFileTransferRuntime = createTerminalFileTransferRuntime({
  uploadDir: UPLOAD_DIR,
  downloadsDir: DOWNLOADS_DIR,
  wtermHomeDir: WTERM_HOME_DIR,
  platform: process.platform,
  sendMessage: (session, message) => terminalTransportRuntimeSendMessage(session, message),
  getSessionMirror: terminalRuntime.getSubscriberMirror,
  scheduleMirrorLiveSync: terminalRuntime.scheduleMirrorLiveSync,
  enqueueBackendInput: (sessionName, payload, appendEnter, backend) =>
    daemonInputQueueRuntimeProxy.enqueueBackendInput(sessionName, payload, appendEnter, backend),
  readTmuxPaneCurrentPath: (sessionName, backend) => terminalMirrorCapture.readTmuxPaneCurrentPath(sessionName, backend),
  runCommand: (command, args) => {
    terminalControlRuntime.runCommand(command, args);
  },
  pasteImageToRemoteWindow: async (session, target, image) => {
    const ok = sendRustMediaClipboardAndPaste(session.transportId || '', {
      imagePngBase64: image.imagePngBase64,
      pasteShortcut: target.pasteShortcut,
      streamId: target.streamId,
      targetId: target.targetId,
    });
    if (!ok) {
      throw new Error('zterm-media-rs unavailable for remote window image paste');
    }
  },
  pastePathToRemoteWindow: async (session, target, pathText) => {
    const ok = sendRustMediaClipboardAndPaste(session.transportId || '', {
      text: pathText,
      streamId: target.streamId,
      targetId: target.targetId,
    });
    if (!ok) {
      throw new Error('zterm-media-rs unavailable for remote window path paste');
    }
  },
  captureRemoteScreenshot: captureRemoteScreenshotWithDaemon,
  logTimePrefix,
});

terminalControlRuntime = createTerminalControlRuntime({
  tmuxBinary: TMUX_BINARY,
  defaultSessionName: DEFAULT_SESSION_NAME,
  hiddenTmuxSessions: HIDDEN_TMUX_SESSIONS,
  tmuxSocketDir: join(WTERM_HOME_DIR, 'tmux'),
  tmuxSocketPaths: () => discoverTmuxSocketPaths({
    stableSocketDir: join(WTERM_HOME_DIR, 'tmux'),
    standardRunRoot: resolveStandardTmuxRunRoot(homedir()),
  }),
  sanitizeSessionName,
  daemonRuntimeDebug,
  wezTermBackend: TERMINAL_BACKEND_RUNTIME,
  backendRuntimes: TERMINAL_BACKEND_RUNTIMES,
  defaultBackend: TERMINAL_BACKEND_KIND,
});
const {
  runTmux,
  listTmuxSessions,
  listTerminalSessions,
  listTerminalSessionCatalog: enumerateTerminalSessionCatalog,
  resolveExistingSession,
  bindResolvedSession,
  resolveTerminalSessionBackend,
  createDetachedTmuxSession,
  closeDetachedTerminalSession,
  renameTmuxSession,
} = terminalControlRuntime;
let relayHostClient: ReturnType<typeof createTraversalRelayHostClient> | null = null;
const daemonSessionCatalogRuntime = createDaemonSessionCatalogRuntime({
  listTmuxSessions,
  listTerminalSessions,
  listTerminalSessionCatalog: enumerateTerminalSessionCatalog,
  runTmuxAsyncAcrossSockets: (args) => terminalControlRuntime.runTmuxAsyncAcrossSockets(args),
  runTmuxAsyncForSession: (args, sessionName) => terminalControlRuntime.runTmuxAsyncForSession(args, sessionName),
  readProcessGroup: readDaemonProcessGroup,
  observationHistory: daemonSessionObservationHistory,
  warmBackendMetadata: () => REX_BACKEND_RUNTIME?.warmMetadata?.() ?? Promise.resolve(),
  // The collab-only cadence resample updates the resident snapshot without a
  // membership refresh; republish so phone clients receive in-place role
  // changes through the same relay directory edge.
  onCatalogResampled: () => relayHostClient?.publishDirectoryUpdate(),
});
const listTerminalSessionCatalog = () => daemonSessionCatalogRuntime.read();
const refreshDaemonSessionCatalog = async (detectedEntries?: TerminalSessionCatalogEntry[]) => {
  const catalog = await daemonSessionCatalogRuntime.refresh(undefined, detectedEntries);
  relayHostClient?.publishDirectoryUpdate();
  return catalog;
};
daemonSessionCatalogRuntime.startRefreshLoop(
  undefined,
  refreshDaemonSessionCatalog,
);
remoteWindowCatalogRuntime = createDefaultRemoteWindowCatalogRuntime({
  platform: process.platform,
  warmTargetCatalogOnStart: true,
  runTmux,
});

// Tmux is an optional external backend. Do not initialize or query it when
// the daemon is explicitly serving Herdr/WezTerm only.
if (TERMINAL_BACKEND_KIND === 'tmux') {
  terminalControlRuntime.ensureTmuxServerRunning();
  terminalRuntime.restorePersistedAdaptiveWidthBaselines(listTmuxSessions());
}
void refreshDaemonSessionCatalog().catch((error) => {
  console.error(
    `[${logTimePrefix()}] initial daemon session catalog refresh failed: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
});
const terminalTransportRuntime = createTerminalTransportRuntime({
  sessions,
  connections,
  daemonRuntimeDebug,
  summarizePayload,
  recordPerformanceTrace: (record) => performanceTraceStore.record(record),
});
const {
  createWebSocketSessionTransport,
  createRtcSessionTransport,
  sendText,
  sendTransportMessage,
  sendMessage,
  broadcastRuntimeDebugControl,
  createTransportConnection,
} = terminalTransportRuntime;
terminalTransportRuntimeSendMessage = sendMessage;
const attachmentMessageRuntime = createTerminalAttachmentMessageRuntime({
  attachmentDeliveryRuntime,
  sendTransportMessage,
});
const fileTransferMessageRuntime = createTerminalFileTransferMessageRuntime({
  fileTransferRuntime: terminalFileTransferRuntime,
  sendTransportMessage,
});
const terminalChannelMuxRuntime = createTerminalChannelMuxRuntime({
  sessions,
  sendText,
  defaultSessionName: DEFAULT_SESSION_NAME,
});

daemonInputQueueRuntime = createDaemonInputQueueRuntime({
  sessions,
  mirrors,
  getMirrorKey,
  sendTransportMessage,
  sendMessage,
  handleInput: (session, data, shouldWrite) => terminalRuntime.handleInput(session, data, shouldWrite),
  writeBackendInputGroup: (sessionName, payload, appendEnter, backendKind) =>
    terminalControlRuntime.writeBackendInputGroup(sessionName, payload, appendEnter, backendKind),
  resolveBackendInputMaxChunkBytes: () => terminalControlRuntime.resolveBackendInputMaxChunkBytes(),
  daemonRuntimeDebug,
});

terminalScheduleRuntime = createTerminalScheduleRuntime({
  initialJobs: scheduleStore.jobs,
  saveJobs: (jobs) => {
    saveScheduleStore(jobs);
  },
  executeJob: async (job) =>
    dispatchScheduledJob(
      {
        enqueueBackendInput: (sessionName, payload, appendEnter, backend) =>
          daemonInputQueueRuntimeProxy.enqueueBackendInput(sessionName, payload, appendEnter, backend),
        isHerdrSession: (sessionName, backend = 'tmux') => {
          if (backend !== 'herdr') {
            return false;
          }
          const registered = Array.from(sessions.values()).some((session) =>
            session.sessionName === sessionName && session.backend === 'herdr')
            || Array.from(mirrors.values()).some((mirror) =>
              mirror.sessionName === sessionName && mirror.backend === 'herdr');
          if (registered) return true;
          if (TERMINAL_BACKEND_KIND !== 'herdr') return false;
          if (!HERDR_BACKEND_RUNTIME) return false;
          return HERDR_BACKEND_RUNTIME.listSessions().some((session) => session.sessionName === sessionName);
        },
      },
      job,
    ),
  sessions,
  sendMessage,
});
const { scheduleEngine, sendScheduleStateToSession } = terminalScheduleRuntime;

const daemonPublicV1Runtime = createDaemonPublicV1Runtime({
  baseUrl: `http://127.0.0.1:${PORT}`,
  wsUrl: `ws://127.0.0.1:${PORT}`,
  localToken: REQUIRED_AUTH_TOKEN,
  deviceId: DAEMON_CONFIG.daemonHostId || 'local-daemon',
  daemonHostId: DAEMON_CONFIG.daemonHostId || 'local-daemon',
  deviceName: DAEMON_CONFIG.daemonHostId || 'local-daemon',
  platform: process.platform,
  appVersion: APP_UPDATE_VERSION_NAME || '0.1.6',
});

const terminalHttpRuntime = createTerminalHttpRuntime({
  publicV1Runtime: daemonPublicV1Runtime,
  host: HOST,
  port: PORT,
  daemonHostId: DAEMON_CONFIG.daemonHostId,
  requiredAuthToken: REQUIRED_AUTH_TOKEN,
  updatesDir: UPDATES_DIR,
  appUpdateVersionCode: APP_UPDATE_VERSION_CODE,
  appUpdateVersionName: APP_UPDATE_VERSION_NAME,
  appUpdateManifestUrl: APP_UPDATE_MANIFEST_URL || DAEMON_TAILSCALE_UPDATE_MANIFEST_URL,
  sessions,
  mirrors,
  clientRuntimeDebugStore,
  daemonRuntimeDebugStore,
  performanceTraceStore,
  resolveDebugRouteLimit,
  broadcastRuntimeDebugControl,
  setDaemonRuntimeDebugEnabled,
  setDaemonRuntimeDebugLease,
  debugPermissionService: daemonDebugPermissionService,
  handleClientDebugLog,
  handleClientDebugSnapshot,
  logTimePrefix,
  attachmentDeliveryRuntime,
  resolveFileTransferDownloadPath: (requestedPath) => resolveFileTransferListPath(requestedPath, () => ''),
  handleRemoteTransfer: async (input) => {
    const safeName = basename(input.fileName || 'upload').replace(/[/\\]/g, '_') || 'upload';
    if (input.mode === 'downloads-reveal') {
      mkdirSync(DOWNLOADS_DIR, { recursive: true });
      const targetPath = join(DOWNLOADS_DIR, safeName);
      writeFileSync(targetPath, input.bytes);
      revealFileOnHost(targetPath);
      console.log(`[http-transfer] downloads-reveal bytes=${input.bytes.byteLength} path=${targetPath}`);
      return { path: targetPath, bytes: input.bytes.byteLength };
    }
    if (input.mode === 'attach-file' || input.mode === 'clipboard-image') {
      mkdirSync(DOWNLOADS_DIR, { recursive: true });
      const targetPath = join(DOWNLOADS_DIR, safeName);
      writeFileSync(targetPath, input.bytes);
      sendRustMediaClipboardAndPaste('daemon-http-transfer', {
        text: targetPath,
        streamId: input.streamId,
        targetId: input.targetId,
      });
      console.log(`[http-transfer] ${input.mode} bytes=${input.bytes.byteLength} path=${targetPath}`);
      return { path: targetPath, bytes: input.bytes.byteLength };
    }
    mkdirSync(UPLOAD_DIR, { recursive: true });
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const sourcePath = join(UPLOAD_DIR, `http-${stamp}-${safeName}`);
    const pngPath = join(UPLOAD_DIR, `http-${stamp}.png`);
    writeFileSync(sourcePath, input.bytes);
    try {
      execFileSync('sips', ['-s', 'format', 'png', sourcePath, '--out', pngPath], { timeout: 15_000 });
      const pngBase64 = readFileSync(pngPath).toString('base64');
      sendRustMediaClipboardAndPaste('daemon-http-transfer', {
        imagePngBase64: pngBase64,
        pasteShortcut: input.pasteShortcut,
        streamId: input.streamId,
        targetId: input.targetId,
      });
      console.log(`[http-transfer] paste-image bytes=${input.bytes.byteLength}`);
      return { bytes: input.bytes.byteLength };
    } finally {
      try { unlinkSync(sourcePath); } catch {}
      try { unlinkSync(pngPath); } catch {}
    }
  },
  connections,
  sendTransportMessage,
});

const terminalMessageRuntime = createTerminalMessageRuntime({
  daemonHostId: DAEMON_CONFIG.daemonHostId,
  sessions,
  sendTransportMessage,
  sendMessage,
  normalizeBufferSyncRequestPayload,
  getSessionMirror: terminalRuntime.getSubscriberMirror,
  sendBufferHeadToSession: terminalRuntime.sendBufferHeadToSession,
  enqueueRangeBufferSyncResponse: terminalRuntime.enqueueRangeBufferSyncResponse,
  scheduleMirrorLiveSync: terminalRuntime.scheduleMirrorLiveSync,
  refreshMirrorHeadForSession: terminalRuntime.refreshMirrorHeadForSession,
  releaseMirrorIfNoBodyDemand: terminalRuntime.releaseMirrorIfNoBodyDemand,
  captureSessionSnapshot: (session) => terminalMirrorCapture.captureResolvedSessionSnapshot(session),
  daemonInputQueue: daemonInputQueueRuntime,
  closeSession: terminalRuntime.closeTransportSubscriber,
  fileTransferMessageRuntime,
  attachmentMessageRuntime,
  remoteWindowCatalogRuntime,
  channelMuxRuntime: terminalChannelMuxRuntime,
  controlRuntimeDeps: {
    sessions,
    mirrors,
    issueSessionTransportToken: terminalAttachTokenRuntime.issueSessionTransportToken,
    consumeSessionTransportToken: terminalAttachTokenRuntime.consumeSessionTransportToken,
    scheduleEngine,
    sendTransportMessage,
    sendMessage,
    sendScheduleStateToSession,
    listTmuxSessions,
    listTerminalSessions,
    listTerminalSessionCatalog,
    refreshSessionCatalog: refreshDaemonSessionCatalog,
    resolveTerminalSessionBackend,
    resolveExistingSession,
    bindResolvedSession,
    createDetachedTmuxSession,
    closeDetachedTerminalSession,
    renameTmuxSession,
    sanitizeSessionName,
    createTransportSubscriber: (connection) =>
      terminalRuntime.createTransportSubscriber(connection as DaemonTransportConnection),
    bindConnectionToSubscriber: (connection, subscriber) =>
      terminalRuntime.bindConnectionToSubscriber(connection as DaemonTransportConnection, subscriber),
    getMirrorKey,
    attachTmux: terminalRuntime.attachTmux,
    handleAdaptiveResize: terminalRuntime.handleAdaptiveResize,
    destroyMirror: terminalRuntime.destroyMirror,
    dispatchControl: dispatchControlRequest,
  },
});

const server = createServer((request, response) => terminalHttpRuntime.handleHttpRequest(request, response));

const wss = new WebSocketServer({
  noServer: true,
  perMessageDeflate: {
    threshold: 256,
    clientNoContextTakeover: true,
    serverNoContextTakeover: true,
  },
});

const terminalDaemonRuntime = createTerminalDaemonRuntime({
  host: HOST,
  port: PORT,
  requiredAuthToken: REQUIRED_AUTH_TOKEN,
  updatesDir: UPDATES_DIR,
  tmuxBinary: TMUX_BINARY,
  defaultSessionName: DEFAULT_SESSION_NAME,
  logDir: LOG_DIR,
  configDisplayPath: DAEMON_CONFIG.configFound ? WTERM_CONFIG_DISPLAY_PATH : `${WTERM_CONFIG_DISPLAY_PATH} (not found)`,
  authLabel: REQUIRED_AUTH_TOKEN ? `enabled (${DAEMON_CONFIG.authSource})` : 'disabled',
  relayLabel: DAEMON_CONFIG.relay ? `${DAEMON_CONFIG.relay.relayUrl} (host=${DAEMON_CONFIG.relay.hostId})` : 'disabled',
  terminalCacheLines: MAX_CAPTURED_SCROLLBACK_LINES,
  wsHeartbeatIntervalMs: WS_HEARTBEAT_INTERVAL_MS,
  memoryGuardIntervalMs: MEMORY_GUARD_INTERVAL_MS,
  memoryGuardMaxRssBytes: MEMORY_GUARD_MAX_RSS_BYTES,
  memoryGuardMaxHeapUsedBytes: MEMORY_GUARD_MAX_HEAP_USED_BYTES,
  memoryGuardMaxExternalBytes: MEMORY_GUARD_MAX_EXTERNAL_BYTES,
  startupPortConflictExitCode: STARTUP_PORT_CONFLICT_EXIT_CODE,
  sessions,
  connections,
  mirrors,
  server,
  wss,
  logTimePrefix,
  shutdownTerminalSessions: (sessionsMap, reason) => {
    for (const session of sessionsMap.values()) {
      if (session.transport && session.closeTransport) {
        session.closeTransport(reason);
      }
    }
    sessionsMap.clear();
  },
  detachSubscriberTransportOnly: terminalRuntime.detachSubscriberTransportOnly,
  releaseSessionAttachLease: terminalRuntime.releaseSessionAttachLease,
  listMuxChannelSubscriberIds: terminalChannelMuxRuntime.listMuxChannelSubscriberIds,
  releaseAllMuxChannelSubscribers: terminalChannelMuxRuntime.releaseAllMuxChannelSubscribers,
  destroyMirror: terminalRuntime.destroyMirror,
  disposeScheduleRuntime: () => terminalScheduleRuntime.dispose(),
  disposeSessionCatalogRuntime: () => daemonSessionCatalogRuntime.dispose(),
  startRelayHostClient: () => relayHostClient?.start(),
  disposeRelayHostClient: () => relayHostClient?.dispose(),
  disposeRemoteWindowStreamRuntime: () => { remoteWindowCatalogRuntime?.dispose(); return Promise.resolve(); },
  disposeRtcBridgeServer: () => rtcBridgeServer.dispose(),
  sendTransportMessage,
});
const {
  extractAuthToken,
  startHeartbeatLoop,
  startMemoryGuardLoop,
  shutdownDaemon,
  handleDaemonServerClosed,
  handleDaemonServerError,
  handleDaemonServerListening,
} = terminalDaemonRuntime;

const terminalBridgeRuntime = createTerminalBridgeRuntime({
  requiredAuthToken: REQUIRED_AUTH_TOKEN,
  sessions,
  connections,
  wss,
  logTimePrefix,
  extractAuthToken,
  resolveRequestOrigin: (request) => terminalHttpRuntime.resolveRequestOrigin(request),
  createWebSocketSessionTransport,
  createRtcSessionTransport,
  createTransportConnection,
  detachSubscriberTransportOnly: terminalRuntime.detachSubscriberTransportOnly,
  listMuxChannelSubscriberIds: terminalChannelMuxRuntime.listMuxChannelSubscriberIds,
  releaseAllMuxChannelSubscribers: terminalChannelMuxRuntime.releaseAllMuxChannelSubscribers,
  refreshAdaptiveWidthLeaseHeartbeat: terminalRuntime.refreshAdaptiveWidthLeaseHeartbeat,
  handleMessage: (connection, rawData, isBinary) =>
    terminalMessageRuntime.handleMessage(connection as DaemonTransportConnection, rawData, isBinary),
  handleTransportClosed: (connection) =>
    terminalMessageRuntime.closeConnection(connection as DaemonTransportConnection),
});
const {
  rtcBridgeServer,
  handleWebSocketConnection,
  handleServerUpgrade,
  handleRelaySignal,
  closeRelayPeer,
} = terminalBridgeRuntime;
relayHostClient = createTraversalRelayHostClient({
  config: DAEMON_CONFIG.relay,
  handleRelaySignal,
  closeRelayPeer,
  listEndpointCandidates: (now) => buildDaemonConnectionEndpointCandidates({
    hostId: DAEMON_CONFIG.daemonHostId,
    bridgePort: PORT,
    authToken: REQUIRED_AUTH_TOKEN,
    now,
  }),
  listTerminalSessionCatalog,
});

async function startAppMessagingGateway() {
  const appMessagingRuntime = createDaemonAppMessagingRuntime({
    appRootDir: WTERM_HOME_DIR,
    deviceId: DAEMON_CONFIG.deviceId,
    daemonHostId: DAEMON_CONFIG.daemonHostId,
  });
  await appMessagingRuntime.initialize().catch((error: unknown) => {
    console.error(
      `[${logTimePrefix()}] app messaging initialization failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  let appGateway: ReturnType<typeof createDaemonAppGateway> | null = null;
  try {
    appGateway = createDaemonAppGateway({
      requiredAuthToken: REQUIRED_AUTH_TOKEN,
      daemonHostId: DAEMON_CONFIG.daemonHostId,
      deviceId: DAEMON_CONFIG.deviceId,
      messaging: appMessagingRuntime,
      log: (message) => console.warn(`[${logTimePrefix()}] ${message}`),
    });
  } catch (error: unknown) {
    console.error(
      `[${logTimePrefix()}] app messaging gateway unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  server.on('upgrade', (request, socket, head) => {
    if (appGateway?.handleServerUpgrade(request, socket, head)) return;
    handleServerUpgrade(request, socket, head);
  });
  server.on('close', () => {
    appGateway?.dispose();
    appMessagingRuntime.dispose();
  });
  server.listen(PORT, HOST, () => {
    handleDaemonServerListening();
  });
}
void startAppMessagingGateway().catch((error: unknown) => {
  console.error(
    `[${logTimePrefix()}] app messaging gateway startup failed: ${error instanceof Error ? error.message : String(error)}`,
  );
});

wss.on('connection', handleWebSocketConnection);
startHeartbeatLoop();
startMemoryGuardLoop();
void attachmentDeliveryRuntime.cleanup().catch((error) => {
  console.error(`[${logTimePrefix()}] attachment cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
});
const attachmentCleanupTimer = setInterval(() => {
  void attachmentDeliveryRuntime.cleanup().catch((error) => {
    console.error(`[${logTimePrefix()}] attachment cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}, 60 * 60 * 1000);
attachmentCleanupTimer.unref?.();

wss.on('close', () => {
  handleDaemonServerClosed();
});

server.on('error', (error) => {
  handleDaemonServerError(error);
});

process.on('SIGINT', () => shutdownDaemon('SIGINT', 0));
process.on('SIGTERM', () => shutdownDaemon('SIGTERM', 0));
process.on('SIGHUP', () => shutdownDaemon('SIGHUP', 0));
