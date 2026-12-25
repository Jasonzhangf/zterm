// @policy-pep
import { canSessionSyncBufferOverTransport } from '@zterm/shared';
import {
  applyBufferSyncToSessionBuffer,
  createSessionBufferState,
  sessionBuffersEqual,
} from '../lib/terminal-buffer';
import { runtimeDebugPrechecked, shouldCollectRuntimeDebugScope } from '../lib/runtime-debug';
import { summarizeSessionBufferForDebug } from '../lib/terminal-buffer-debug';
import type {
  ClientMessage,
  Session,
  SessionBufferState,
  TerminalBufferPayload,
  TerminalCursorState,
  TerminalVisibleRange,
} from '../lib/types';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { ClientDaemonConnection } from '../lib/client-daemon-connection';
import type { SessionReconnectStore } from '../lib/session-reconnect-store';
import type { SessionBufferStoreCommitOptions } from '../lib/session-buffer-store';
import type {
  SessionDaemonHeadView,
} from './session-visible-range-helpers';
import {
  buildSessionBufferSyncRequestPayload,
  hasImpossibleLocalWindow,
  shouldCatchUpFollowTailAfterBufferApply,
  shouldPullVisibleRangeBuffer,
  type SessionBufferHeadState,
} from './session-buffer-planner-helpers';
import type { SessionPullPurpose, SessionPullStates } from '../lib/session-pull-state-helpers';
import { normalizeTerminalCursorState } from '../lib/wire-ingress/buffer-wire-normalize';
import type { SessionTailRefreshStore } from '../lib/session-tail-refresh-store';
import { buildBufferSyncRepairSignature } from '@zterm/shared/terminal/pull-state-planner';
import {
  assembleBufferSyncFrameChunk,
  clearPendingBufferSyncFrameAssembly,
  expireBufferSyncFrameAssembly,
  resetBufferSyncFrameAssemblyEpoch,
  type BufferFrameAssemblyResourceState,
  type BufferSyncIn03SparseApplyInput,
} from '../lib/buffer-frame-assembly/session-buffer-frame-assembly';
import {
  readStrictBufferInteger,
  dispatchPendingBufferFrameRepair,
  projectRejectedBufferFrameRuntime,
  expirePendingBodyFirstFrameRuntime,
  settleBufferFrameResourceAfterResolvedPayload,
  isSparsePayloadWindow,
  detectSameRevisionNonGapOverwrite,
  resolvePendingSameRevisionRefreshPurpose,
  resolvePostApplyVisibleRange,
  isAuthoritativeFullTailPayload,
  dispatchVisibleNonGapRepairIfNeeded,
  fulfillVisibleNonGapRepairLedgerIfAuthoritative,
  type RequestSessionBufferSyncFn,
} from './session-context-buffer-helpers';
import {
  BUFFER_HEAD_PULL_PLAN_CHIPS,
  BUFFER_HEAD_PULL_POLICY_TABLE,
  BUFFER_POST_APPLY_FOLLOWUP_CHIPS,
  BUFFER_POST_APPLY_FOLLOWUP_TABLE,
  BUFFER_PULL_SUPPRESSION_GATE_CHIPS,
  BUFFER_PULL_SUPPRESSION_TABLE,
  BUFFER_SYNC_EPOCH_GATE_CHIPS,
  BUFFER_SYNC_EPOCH_GATE_TABLE,
} from './session-buffer-sync-chips';

interface MutableRefObject<T> {
  current: T;
}

interface RuntimeDebugFn {
  (event: string, payload?: Record<string, unknown>): void;
}

interface SessionDebugMetricsRecorder {
  recordRefreshRequest: (sessionId: string) => void;
}

interface BufferRuntimeTransportAccessors {
  daemonConnection?: ClientDaemonConnection;
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTransportResource?: (sessionId: string) => BufferSessionTransportResource | null;
}

type BufferSessionTransportResource = {
  socket?: BridgeTransportSocket | null;
  channel?: { state?: string } | null;
};

function readBufferRuntimeSocket(
  options: BufferRuntimeTransportAccessors,
  sessionId: string,
) {
if ((options.daemonConnection)) {
  const resource = options.daemonConnection.readSessionResource(sessionId);
    if ((resource.channel && resource.channel.state !== 'open')) return null;
  return resource.socket || null;
}
{
  const resource = options.readSessionTransportResource?.(sessionId);
  const channelState = resource?.channel?.state;
    if ((channelState && channelState !== 'open' && channelState !== 'opening')) return null;
  return resource?.socket || options.readSessionTransportSocket(sessionId);
}
}

const SESSION_SYNC_REQUEST_DEBOUNCE_MS = 33;

interface RevisionResetExpectation {
  revision: number;
  latestEndIndex: number;
  seenAt: number;
}

export type { BufferFrameAssemblyResourceState } from '../lib/buffer-frame-assembly/session-buffer-frame-assembly';

export function handleBufferHeadRuntime(options: {
  sessionId: string;
  latestRevision: number;
  latestEndIndex: number;
  availableStartIndex?: number;
  availableEndIndex?: number;
  cursor?: TerminalCursorState | null;
  cursorKeysApp?: boolean;
  refs: {
    stateRef: MutableRefObject<{
      sessions: Session[];
      activeSessionId: string | null;
      liveSessionIds?: string[];
    }>;
    lastHeadRequestAtRef: MutableRefObject<Map<string, number>>;
    sessionRevisionResetRef: MutableRefObject<Map<string, RevisionResetExpectation>>;
    tailRefreshStoreRef: MutableRefObject<SessionTailRefreshStore>;
    sessionVisibleRangeRef: MutableRefObject<Map<string, TerminalVisibleRange>>;
    sessionBufferStoreRef: MutableRefObject<{ commitBuffer: (sessionId: string, buffer: SessionBufferState) => boolean }>;
    bufferFrameAssemblyRef: MutableRefObject<Map<string, BufferFrameAssemblyResourceState>>;
    sessionHeadStoreRef: MutableRefObject<{
      setLiveHead: (
        sessionId: string,
        head: SessionBufferHeadState,
        setOptions?: { publishRenderer?: boolean },
      ) => boolean;
      getLiveHead: (sessionId: string) => SessionBufferHeadState | null;
    }>;
  };
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTransportResource?: (sessionId: string) => BufferSessionTransportResource | null;
  daemonConnection?: ClientDaemonConnection;
  readSessionBufferSnapshot: (sessionId: string) => SessionBufferState;
  commitSessionBufferUpdate: (sessionId: string, nextBuffer: SessionBufferState, options?: SessionBufferStoreCommitOptions) => boolean;
  scheduleSessionRenderCommit: (sessionId: string) => void;
  isSessionTransportActive: (sessionId: string) => boolean;
  shouldAcceptSessionLiveBuffer?: (sessionId: string) => boolean;
  runtimeDebug: RuntimeDebugFn;
  requestSessionBufferSync: RequestSessionBufferSyncFn;
}) {
const session = options.refs.stateRef.current.sessions.find((item) => item.id === options.sessionId) || null;
const ws = readBufferRuntimeSocket(options, options.sessionId);
if ((!canSessionSyncBufferOverTransport(session) || !ws || ws.readyState !== WebSocket.OPEN)) return;
{
  const incomingHead: SessionBufferHeadState = {
      revision: options.latestRevision,
      latestEndIndex: options.latestEndIndex,
      availableStartIndex: Number.isFinite(options.availableStartIndex)
        ? Math.max(0, Math.floor(options.availableStartIndex || 0))
        : undefined,
      availableEndIndex: Number.isFinite(options.availableEndIndex)
        ? Math.max(0, Math.floor(options.availableEndIndex || 0))
        : undefined,
      seenAt: Date.now(),
    };
  options.refs.lastHeadRequestAtRef.current.set(options.sessionId, Date.now());
  const activeTransport = options.isSessionTransportActive(options.sessionId);
  const shouldAcceptLiveBuffer = activeTransport
      || Boolean(options.shouldAcceptSessionLiveBuffer?.(options.sessionId));
    if ((!shouldAcceptLiveBuffer)) {
    options.refs.sessionHeadStoreRef.current.setLiveHead(options.sessionId, incomingHead, {
      publishRenderer: false,
    });
    options.runtimeDebug('session.buffer.head.inactive-drop', {
      sessionId: options.sessionId,
      activeSessionId: options.refs.stateRef.current.activeSessionId,
      latestRevision: options.latestRevision,
      latestEndIndex: options.latestEndIndex,
      availableStartIndex: options.availableStartIndex ?? null,
      availableEndIndex: options.availableEndIndex ?? null,
    });
    return;
  }
  {
    const normalizedCursor = normalizeTerminalCursorState(options.cursor);
    const localBuffer = options.readSessionBufferSnapshot(options.sessionId);
    const normalizedCursorKeysApp = typeof options.cursorKeysApp === 'boolean'
        ? options.cursorKeysApp
        : localBuffer.cursorKeysApp;
    const cursorChanged = (
        (localBuffer.cursor?.rowIndex ?? null) !== (normalizedCursor?.rowIndex ?? null)
        || (localBuffer.cursor?.col ?? null) !== (normalizedCursor?.col ?? null)
        || (localBuffer.cursor?.visible ?? null) !== (normalizedCursor?.visible ?? null)
      );
    const cursorKeysAppChanged = localBuffer.cursorKeysApp !== normalizedCursorKeysApp;
        if ((cursorChanged || cursorKeysAppChanged)) {
    const nextBuffer = {
      ...localBuffer,
      cursorKeysApp: normalizedCursorKeysApp,
      cursor: normalizedCursor,
    };
        if ((options.commitSessionBufferUpdate(options.sessionId, nextBuffer))) {
    options.runtimeDebug('session.buffer.head.cursor-metadata-applied-no-body-render', {
      sessionId: options.sessionId,
      activeSessionId: options.refs.stateRef.current.activeSessionId,
      latestRevision: options.latestRevision,
      latestEndIndex: options.latestEndIndex,
    });
    }
    }
    options.refs.sessionHeadStoreRef.current.setLiveHead(options.sessionId, incomingHead);
    const liveHead = options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId);
    const plannerBuffer = cursorChanged
        ? {
            ...localBuffer,
            cursorKeysApp: normalizedCursorKeysApp,
            cursor: normalizedCursor,
          }
        : localBuffer;
    const localRevision = Math.max(0, Math.floor(plannerBuffer.revision || 0));
    const localEndIndex = Math.max(0, Math.floor(plannerBuffer.endIndex || 0));
    const localWindowInvalid = hasImpossibleLocalWindow(liveHead, plannerBuffer);
    const revisionResetDetected = options.latestRevision < localRevision;
    const priorRevisionResetExpectation = options.refs.sessionRevisionResetRef.current.get(options.sessionId) || null;
        if ((revisionResetDetected)) {
    options.refs.sessionRevisionResetRef.current.set(options.sessionId, {
      revision: options.latestRevision,
      latestEndIndex: options.latestEndIndex,
      seenAt: Date.now(),
    });
        if ((!priorRevisionResetExpectation)) {
    const resetFrameResource = resetBufferSyncFrameAssemblyEpoch(
      options.refs.bufferFrameAssemblyRef.current.get(options.sessionId) || null,
    );
        if ((resetFrameResource)) {
    options.refs.bufferFrameAssemblyRef.current.set(options.sessionId, resetFrameResource);
    }
    }
    options.runtimeDebug('session.buffer.revision-reset.detected', {
      sessionId: options.sessionId,
      activeSessionId: options.refs.stateRef.current.activeSessionId,
      latestRevision: options.latestRevision,
      latestEndIndex: options.latestEndIndex,
      localRevision,
      localEndIndex,
      frameRepairEpochReset: !priorRevisionResetExpectation,
    });
    } else {
    options.refs.sessionRevisionResetRef.current.delete(options.sessionId);
    }
    const currentFrameResource = options.refs.bufferFrameAssemblyRef.current.get(options.sessionId) || null;
    const expiredFrame = expireBufferSyncFrameAssembly(
        currentFrameResource?.pending || null,
        incomingHead.seenAt,
      );
        if ((expiredFrame?.kind === 'rejected')) {
    projectRejectedBufferFrameRuntime({
      sessionId: options.sessionId,
      rejection: expiredFrame,
      currentResource: currentFrameResource,
      frameAssemblyStore: options.refs.bufferFrameAssemblyRef.current,
      tailRefreshStore: options.refs.tailRefreshStoreRef.current,
      liveHead,
      requestSessionBufferSync: options.requestSessionBufferSync,
      runtimeDebug: options.runtimeDebug,
    });
    }
    expirePendingBodyFirstFrameRuntime({
        sessionId: options.sessionId,
        frameAssemblyStore: options.refs.bufferFrameAssemblyRef.current,
        tailRefreshStore: options.refs.tailRefreshStoreRef.current,
        liveHead,
        requestSessionBufferSync: options.requestSessionBufferSync,
        runtimeDebug: options.runtimeDebug,
        receivedAt: incomingHead.seenAt,
      });
    dispatchPendingBufferFrameRepair({
        sessionId: options.sessionId,
        frameAssemblyStore: options.refs.bufferFrameAssemblyRef.current,
        tailRefreshStore: options.refs.tailRefreshStoreRef.current,
        liveHead,
        requestSessionBufferSync: options.requestSessionBufferSync,
        runtimeDebug: options.runtimeDebug,
      });
    const visibleRange = options.refs.sessionVisibleRangeRef.current.get(options.sessionId) || null;
    options.runtimeDebug('session.buffer.head', {
        sessionId: options.sessionId,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
        latestRevision: options.latestRevision,
        latestEndIndex: options.latestEndIndex,
        availableStartIndex: liveHead?.availableStartIndex ?? null,
        availableEndIndex: liveHead?.availableEndIndex ?? null,
        cursor: normalizedCursor,
        cursorKeysApp: normalizedCursorKeysApp,
        localRevision,
        localEndIndex,
        localWindowInvalid,
        visibleRange,
      });
    const demandHead: SessionDaemonHeadView = {
        daemonHeadRevision: options.latestRevision,
        daemonHeadEndIndex: options.latestEndIndex,
      };
        if ((localWindowInvalid && liveHead)) {
    options.runtimeDebug('session.buffer.window.invalid', {
      sessionId: options.sessionId,
      activeSessionId: options.refs.stateRef.current.activeSessionId,
      latestRevision: options.latestRevision,
      latestEndIndex: options.latestEndIndex,
      availableStartIndex: liveHead.availableStartIndex ?? null,
      availableEndIndex: liveHead.availableEndIndex ?? null,
      localStartIndex: plannerBuffer.startIndex,
      localEndIndex: plannerBuffer.endIndex,
      localBufferHeadStartIndex: plannerBuffer.bufferHeadStartIndex,
      localBufferTailEndIndex: plannerBuffer.bufferTailEndIndex,
    });
    }
    const isActiveSession = options.refs.stateRef.current.activeSessionId === options.sessionId;
    const isLiveSession = Boolean(
        Array.isArray(options.refs.stateRef.current.liveSessionIds)
          && options.refs.stateRef.current.liveSessionIds.includes(options.sessionId),
      );
    const pendingResumeTailRefresh = options.refs.tailRefreshStoreRef.current.hasPendingResumeTailRefresh(options.sessionId);
    const pullPlan = BUFFER_HEAD_PULL_PLAN_CHIPS.run(BUFFER_HEAD_PULL_POLICY_TABLE, {
        latestRevision: options.latestRevision,
        latestEndIndex: options.latestEndIndex,
        localRevision,
        localEndIndex,
        plannerBuffer,
        visibleRange,
        liveHead,
        demandHead,
        isActiveSession,
        isLiveSession,
        revisionResetDetected,
        localWindowInvalid,
        pendingResumeTailRefresh,
      });
        if ((pullPlan.action === 'passive-unchanged-skip')) {
      options.runtimeDebug('session.buffer.head.no-visible-range-passive-unchanged-skip', {
        sessionId: options.sessionId,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
        latestRevision: options.latestRevision,
        latestEndIndex: options.latestEndIndex,
        localRevision,
        localEndIndex,
      });
      return;
    }
    if ((pullPlan.action === 'passive-bootstrap' || pullPlan.action === 'active-bootstrap')) {
      const isPassive = pullPlan.action === 'passive-bootstrap';
      options.runtimeDebug(
        isPassive
          ? 'session.buffer.head.no-visible-range-passive-tail-bootstrap'
          : 'session.buffer.head.no-visible-range-active-tail-bootstrap',
        {
          sessionId: options.sessionId,
          activeSessionId: options.refs.stateRef.current.activeSessionId,
          isLiveSession,
          isPassiveLiveSession: pullPlan.isPassiveLiveSession,
          latestRevision: options.latestRevision,
          latestEndIndex: options.latestEndIndex,
          localRevision,
          localStartIndex: plannerBuffer.startIndex,
          localEndIndex: plannerBuffer.endIndex,
          requestStartIndex: pullPlan.requestStartIndex,
          requestEndIndex: pullPlan.requestEndIndex,
          viewportRows: pullPlan.viewportRows,
          bootstrapRows: pullPlan.bootstrapRows,
        },
      );
      options.requestSessionBufferSync(options.sessionId, {
        reason: isPassive
          ? 'buffer-head-no-visible-range-passive-bootstrap'
          : 'buffer-head-no-visible-range-active-bootstrap',
        purpose: 'tail-refresh',
        headOverride: demandHead,
        liveHead,
        requestWindowOverride: {
          requestStartIndex: pullPlan.requestStartIndex,
          requestEndIndex: pullPlan.requestEndIndex,
        },
      });
      return;
    }
    if ((pullPlan.action === 'no-visible-skip')) {
      options.runtimeDebug('session.buffer.head.no-visible-range-skip-body-pull', {
        sessionId: options.sessionId,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
        latestRevision: options.latestRevision,
        latestEndIndex: options.latestEndIndex,
        localRevision,
        localStartIndex: plannerBuffer.startIndex,
        localEndIndex: plannerBuffer.endIndex,
      });
      return;
    }
    if ((pullPlan.action === 'tail-refresh')) {
      options.requestSessionBufferSync(options.sessionId, {
        reason: pullPlan.tailRefreshReason,
        purpose: 'tail-refresh',
        headOverride: demandHead,
        liveHead,
        invalidLocalWindow: localWindowInvalid,
      });
      return;
    }
        if ((pullPlan.action === 'reading-repair')) {
    options.requestSessionBufferSync(options.sessionId, {
      reason: 'buffer-head-visible-range-repair',
      purpose: 'reading-repair',
      headOverride: demandHead,
    });
    }
  }
}
}

export function requestSessionBufferSyncRuntime(options: {
  sessionId: string;
  requestOptions?: {
    ws?: BridgeTransportSocket | null;
    reason?: string;
    purpose?: SessionPullPurpose;
    headOverride?: SessionDaemonHeadView | null;
    liveHead?: SessionBufferHeadState | null;
    invalidLocalWindow?: boolean;
    requestWindowOverride?: { requestStartIndex: number; requestEndIndex: number } | null;
    requestMissingRangesOverride?: Array<{ startIndex: number; endIndex: number }> | null;
  };
  refs: {
    stateRef: MutableRefObject<{ sessions: Session[]; activeSessionId: string | null }>;
    sessionVisibleRangeRef: MutableRefObject<Map<string, TerminalVisibleRange>>;
    sessionHeadStoreRef: MutableRefObject<{ getLiveHead: (sessionId: string) => SessionBufferHeadState | null }>;
    sessionPullStateRef: MutableRefObject<Map<string, SessionPullStates>>;
    tailRefreshStoreRef: MutableRefObject<SessionTailRefreshStore>;
  };
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTransportResource?: (sessionId: string) => BufferSessionTransportResource | null;
  daemonConnection?: ClientDaemonConnection;
  readSessionBufferSnapshot: (sessionId: string) => SessionBufferState;
  clearSessionPullState: (sessionId: string, purpose?: SessionPullPurpose) => void;
  sendSocketPayload: (
    sessionId: string,
    ws: BridgeTransportSocket,
    data: string | ArrayBuffer,
    sendOptions?: {
      pullPurpose?: SessionPullPurpose;
      targetHeadRevision?: number;
      targetStartIndex?: number;
      targetEndIndex?: number;
      requestKnownRevision?: number;
      requestLocalStartIndex?: number;
      requestLocalEndIndex?: number;
      repairSignature?: string;
    },
  ) => void;
  runtimeDebug: RuntimeDebugFn;
  resolveTerminalRefreshCadence: () => {
    pullRequestStaleMs: number;
    minTailRefreshGapMs: number;
    readingSyncDelayMs: number;
  };
}) {
const session = options.refs.stateRef.current.sessions.find((item) => item.id === options.sessionId) || null;
const activeWs = readBufferRuntimeSocket(options, options.sessionId);
const requestedWs = options.requestOptions?.ws || null;
if ((requestedWs && activeWs && activeWs !== requestedWs)) return false;
{
  const targetWs = requestedWs || activeWs;
    if ((!session || !targetWs || targetWs.readyState !== WebSocket.OPEN)) return false;
  {
    const localBuffer = options.readSessionBufferSnapshot(options.sessionId);
    const visibleRange = options.refs.sessionVisibleRangeRef.current.get(options.sessionId);
    const requestPurpose = options.requestOptions?.purpose || 'tail-refresh';
    const liveHead = options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId);
    const explicitWindowOverride = options.requestOptions?.requestWindowOverride || null;
    const explicitMissingRangesOverride = options.requestOptions?.requestMissingRangesOverride || null;
        if ((!visibleRange && !explicitWindowOverride && !explicitMissingRangesOverride)) {
      options.runtimeDebug('session.buffer.request.no-visible-range-skip', {
        sessionId: options.sessionId,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
        reason: options.requestOptions?.reason || null,
        purpose: requestPurpose,
      });
      return false;
    }
    {
      const effectiveHead: SessionDaemonHeadView = options.requestOptions?.headOverride
          ? options.requestOptions.headOverride
          : liveHead
            ? {
                daemonHeadRevision: liveHead.revision,
                daemonHeadEndIndex: liveHead.latestEndIndex,
              }
            : {
                daemonHeadRevision: 0,
                daemonHeadEndIndex: 0,
              };
      const hasPendingConnectOrResumeTailRefresh = (
          options.refs.tailRefreshStoreRef.current.hasPendingConnectTailRefresh(options.sessionId)
          || options.refs.tailRefreshStoreRef.current.hasPendingResumeTailRefresh(options.sessionId)
        );
      const hasPendingInputTailRefresh = options.refs.tailRefreshStoreRef.current.hasPendingInputTailRefresh(options.sessionId);
      const sameEndRefreshMode: 'auto' | 'visible-window' = (
          hasPendingConnectOrResumeTailRefresh || hasPendingInputTailRefresh
            ? 'visible-window'
            : 'auto'
        );
      const payload = buildSessionBufferSyncRequestPayload(
          effectiveHead,
          localBuffer,
          visibleRange,
          {
            purpose: options.requestOptions?.purpose,
            sameEndRefreshMode,
            forceSameEndRefresh: false,
            liveHead: options.requestOptions?.liveHead || liveHead || null,
            invalidLocalWindow: Boolean(options.requestOptions?.invalidLocalWindow),
            requestWindowOverride: explicitWindowOverride,
            requestMissingRangesOverride: explicitMissingRangesOverride,
          },
        );
      const inFlightPull = (options.refs.sessionPullStateRef.current.get(options.sessionId) || null)?.[requestPurpose] || null;
      const cadence = options.resolveTerminalRefreshCadence();
      const suppression = BUFFER_PULL_SUPPRESSION_GATE_CHIPS.run(BUFFER_PULL_SUPPRESSION_TABLE, {
          inFlightPull,
          nowMs: Date.now(),
          pullRequestStaleMs: cadence.pullRequestStaleMs,
          requestPurpose,
          payload,
          effectiveHead,
          hasLiveHeadEndIndex: Boolean(
            options.requestOptions?.liveHead && Number.isFinite(options.requestOptions.liveHead.latestEndIndex),
          ),
          revisionResetRequest: options.requestOptions?.reason === 'buffer-head-revision-reset',
          hasExplicitOverride: Boolean(explicitWindowOverride || explicitMissingRangesOverride),
          invalidLocalWindow: Boolean(options.requestOptions?.invalidLocalWindow),
          sameEndRefreshMode,
        });
            if ((suppression.expireStalePull && inFlightPull)) {
      options.runtimeDebug('session.buffer.pull.stale-expire', {
        sessionId: options.sessionId,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
        reason: options.requestOptions?.reason || null,
        purpose: requestPurpose,
        pullAgeMs: suppression.pullAgeMs,
        thresholdMs: cadence.pullRequestStaleMs,
        stalePull: inFlightPull,
      });
      options.clearSessionPullState(options.sessionId, requestPurpose);
      } else {
            if ((suppression.supersedeInFlightPull && inFlightPull)) {
      options.runtimeDebug('session.buffer.pull.superseded', {
        sessionId: options.sessionId,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
        reason: options.requestOptions?.reason || null,
        purpose: requestPurpose,
        previous: inFlightPull,
        next: {
          targetHeadRevision: suppression.payloadHeadRevision,
          requestStartIndex: payload.requestStartIndex,
          requestEndIndex: payload.requestEndIndex,
        },
      });
      options.clearSessionPullState(options.sessionId, requestPurpose);
      }
      }
            if ((suppression.logSkipCoveredWindow)) {
      options.runtimeDebug('session.buffer.request.skip-covered-window', {
        sessionId: options.sessionId,
        activeSessionId: options.refs.stateRef.current.activeSessionId,
        reason: options.requestOptions?.reason || null,
        purpose: requestPurpose,
        requestStartIndex: suppression.payloadRequestStart,
        requestEndIndex: suppression.payloadRequestEnd,
        localStartIndex: suppression.payloadLocalStart,
        localEndIndex: suppression.payloadLocalEnd,
        knownRevision: suppression.payloadKnownRevision,
        targetHeadRevision: suppression.payloadHeadRevision,
        windowEmpty: suppression.payloadWindowEmpty,
        windowCoveredByLocal: suppression.payloadWindowCoveredByLocal,
      });
      }
            if ((!suppression.shouldDispatch)) return false;
      {
        const now = Date.now();
        const previousSyncRequest = options.refs.tailRefreshStoreRef.current.readSyncRequest(options.sessionId, requestPurpose);
        const targetHeadRevision = suppression.payloadHeadRevision;
        const requestKnownRevision = suppression.payloadKnownRevision;
        const requestLocalStartIndex = suppression.payloadLocalStart;
        const requestLocalEndIndex = suppression.payloadLocalEnd;
        const repairSignature = buildBufferSyncRepairSignature(payload.missingRanges);
        const repairRanges = Array.isArray(payload.missingRanges)
            ? payload.missingRanges
              .map((range) => ({
                startIndex: Math.max(0, Math.floor(range?.startIndex ?? 0)),
                endIndex: Math.max(0, Math.floor(range?.endIndex ?? 0)),
              }))
              .filter((range) => range.endIndex > range.startIndex)
            : [];
        const repairTargetStartIndex = repairRanges.length > 0
            ? repairRanges[0]!.startIndex
            : null;
        const repairTargetEndIndex = repairRanges.length > 0
            ? repairRanges[repairRanges.length - 1]!.endIndex
            : null;
        const requestTargetStartIndex = requestPurpose === 'reading-repair' && repairTargetStartIndex !== null
            ? repairTargetStartIndex
            : Math.max(0, Math.floor(payload.requestStartIndex || 0));
        const requestTargetEndIndex = Math.max(requestTargetStartIndex, Math.floor(
            requestPurpose === 'reading-repair'
              ? (repairTargetEndIndex ?? payload.requestEndIndex ?? 0)
              : (
                effectiveHead.daemonHeadEndIndex
                || payload.requestEndIndex
                || localBuffer.bufferTailEndIndex
                || localBuffer.endIndex
                || 0
              ),
          ));
        const isSemanticDuplicateWithinDebounce = Boolean(
            previousSyncRequest
            && now - previousSyncRequest.sentAt < SESSION_SYNC_REQUEST_DEBOUNCE_MS
            && previousSyncRequest.targetHeadRevision === targetHeadRevision
            && previousSyncRequest.requestStartIndex === requestTargetStartIndex
            && previousSyncRequest.requestEndIndex === requestTargetEndIndex
            && previousSyncRequest.knownRevision === requestKnownRevision
            && previousSyncRequest.localStartIndex === requestLocalStartIndex
            && previousSyncRequest.localEndIndex === requestLocalEndIndex
            && previousSyncRequest.repairSignature === repairSignature
          );
                if ((isSemanticDuplicateWithinDebounce)) {
          options.runtimeDebug('session.buffer.request.debounced', {
            sessionId: options.sessionId,
            activeSessionId: options.refs.stateRef.current.activeSessionId,
            reason: options.requestOptions?.reason || null,
            purpose: requestPurpose,
            debounceThresholdMs: SESSION_SYNC_REQUEST_DEBOUNCE_MS,
            previous: previousSyncRequest,
            next: {
              targetHeadRevision,
              requestStartIndex: requestTargetStartIndex,
              requestEndIndex: requestTargetEndIndex,
              requestKnownRevision,
              requestLocalStartIndex,
              requestLocalEndIndex,
              repairSignature,
            },
          });
          return false;
        }
        options.runtimeDebug('session.buffer.request', {
            sessionId: options.sessionId,
            activeSessionId: options.refs.stateRef.current.activeSessionId,
            reason: options.requestOptions?.reason || null,
            purpose: requestPurpose,
            payload,
          });
        options.refs.tailRefreshStoreRef.current.recordSyncRequest(options.sessionId, requestPurpose, {
            sentAt: now,
            requestStartIndex: requestTargetStartIndex,
            requestEndIndex: requestTargetEndIndex,
            knownRevision: requestKnownRevision,
            localStartIndex: requestLocalStartIndex,
            localEndIndex: requestLocalEndIndex,
            targetHeadRevision,
            repairSignature,
          });
        options.sendSocketPayload(options.sessionId, targetWs, JSON.stringify({
            type: 'buffer-sync-request',
            payload: {
              ...payload,
              requestedAt: now,
            },
          } satisfies ClientMessage), {
            pullPurpose: requestPurpose,
            targetHeadRevision,
            targetStartIndex: requestTargetStartIndex,
            targetEndIndex: requestTargetEndIndex,
            requestKnownRevision,
            requestLocalStartIndex,
            requestLocalEndIndex,
            repairSignature,
          });
        return true;
      }
    }
  }
}
}

export function requestSessionBufferHeadRuntime(options: {
  sessionId: string;
  ws?: BridgeTransportSocket | null;
  force?: boolean;
  trackProbe?: boolean;
  refs: {
    stateRef: MutableRefObject<{ sessions: Session[] }>;
    lastHeadRequestAtRef: MutableRefObject<Map<string, number>>;
    reconnectStore?: SessionReconnectStore;
    sessionDebugMetricsStoreRef: MutableRefObject<SessionDebugMetricsRecorder>;
  };
  readSessionTransportSocket: (sessionId: string) => BridgeTransportSocket | null;
  readSessionTransportResource?: (sessionId: string) => BufferSessionTransportResource | null;
  daemonConnection?: ClientDaemonConnection;
  sendSocketPayload: (sessionId: string, ws: BridgeTransportSocket, data: string | ArrayBuffer) => void;
  resolveTerminalRefreshCadence: () => { headTickMs: number };
}) {
const activeWs = readBufferRuntimeSocket(options, options.sessionId) || null;
if ((options.ws && activeWs && activeWs !== options.ws)) return false;
{
  const targetWs = options.ws || activeWs;
  const session = options.refs.stateRef.current.sessions.find((item) => item.id === options.sessionId) || null;
    if ((!canSessionSyncBufferOverTransport(session) || !targetWs || targetWs.readyState !== WebSocket.OPEN)) return false;
  {
    const cadence = options.resolveTerminalRefreshCadence();
    const now = Date.now();
    const lastRequestedAt = options.refs.lastHeadRequestAtRef.current.get(options.sessionId) || 0;
        if ((!options.force && now - lastRequestedAt < cadence.headTickMs)) return false;
    options.refs.lastHeadRequestAtRef.current.set(options.sessionId, now);
        if ((options.trackProbe !== false)) {
    options.refs.reconnectStore?.markStaleTransportProbeIfAbsent(options.sessionId, now);
    }
    options.refs.sessionDebugMetricsStoreRef.current.recordRefreshRequest(options.sessionId);
    options.sendSocketPayload(options.sessionId, targetWs, JSON.stringify({
        type: 'buffer-head-request',
      } satisfies ClientMessage));
    return true;
  }
}
}

interface ApplyIncomingBufferSyncRuntimeOptions {
  sessionId: string;
  payload: TerminalBufferPayload;
  refs: {
    stateRef: MutableRefObject<{ sessions: Session[]; activeSessionId: string | null }>;
    sessionRevisionResetRef: MutableRefObject<Map<string, RevisionResetExpectation>>;
    sessionHeadStoreRef: MutableRefObject<{ getLiveHead: (sessionId: string) => SessionBufferHeadState | null }>;
    tailRefreshStoreRef: MutableRefObject<SessionTailRefreshStore>;
    bufferFrameAssemblyRef: MutableRefObject<Map<string, BufferFrameAssemblyResourceState>>;
    sessionVisibleRangeRef: MutableRefObject<Map<string, TerminalVisibleRange>>;
  };
  readSessionBufferSnapshot: (sessionId: string) => SessionBufferState;
  resolveSessionCacheLines: (rows?: number | null) => number;
  summarizeBufferPayload: (payload: TerminalBufferPayload) => Record<string, unknown>;
  runtimeDebug: RuntimeDebugFn;
  commitSessionBufferUpdate: (sessionId: string, nextBuffer: SessionBufferState, options?: SessionBufferStoreCommitOptions) => boolean;
  scheduleSessionRenderCommit: (sessionId: string) => void;
  isSessionTransportActive: (sessionId: string) => boolean;
  shouldAcceptSessionLiveBuffer?: (sessionId: string) => boolean;
  requestSessionBufferSync: RequestSessionBufferSyncFn;
}

type ApplyResolvedBufferSyncPayloadRuntimeOptions = Omit<
  ApplyIncomingBufferSyncRuntimeOptions,
  'payload'
> & {
  payload: BufferSyncIn03SparseApplyInput;
};

export function applyIncomingBufferSyncRuntime(options: ApplyIncomingBufferSyncRuntimeOptions) {
const session = options.refs.stateRef.current.sessions.find((item) => item.id === options.sessionId) || null;
if ((!session)) return;
{
  const localBuffer = options.readSessionBufferSnapshot(options.sessionId);
  const activeTransport = options.isSessionTransportActive(options.sessionId);
  const shouldAcceptLiveBuffer = activeTransport
      || Boolean(options.shouldAcceptSessionLiveBuffer?.(options.sessionId));
    if ((!shouldAcceptLiveBuffer)) {
    options.refs.tailRefreshStoreRef.current.clearPendingTailRefreshMarks(options.sessionId);
    const retainedFrameResource = clearPendingBufferSyncFrameAssembly(
      options.refs.bufferFrameAssemblyRef.current.get(options.sessionId) || null,
    );
        if ((retainedFrameResource)) {
    options.refs.bufferFrameAssemblyRef.current.set(options.sessionId, retainedFrameResource);
    }
    options.runtimeDebug('session.buffer.sync.inactive-drop', {
      sessionId: options.sessionId,
      activeSessionId: options.refs.stateRef.current.activeSessionId,
      incoming: options.summarizeBufferPayload(options.payload),
      localRevision: localBuffer.revision,
      localStartIndex: localBuffer.startIndex,
      localEndIndex: localBuffer.endIndex,
    });
    return;
  }
  {
    const frameAssemblyStore = options.refs.bufferFrameAssemblyRef.current;
    const pendingResumeTailRefresh = options.refs.tailRefreshStoreRef.current.hasPendingResumeTailRefresh(options.sessionId);
    const currentFrameResource = frameAssemblyStore.get(options.sessionId) || null;
    const bodyFirstGenerationCandidate = pendingResumeTailRefresh
        && isAuthoritativeFullTailPayload({
          payload: options.payload,
          localBuffer,
        });
    const bodyFirstChunkCount = readStrictBufferInteger(options.payload.frameChunkCount);
    const isBodyFirstChunkedCandidate = bodyFirstGenerationCandidate
        && bodyFirstChunkCount !== null
        && bodyFirstChunkCount > 1;
    const hasStagedBodyFirstFrame = Boolean(currentFrameResource?.pendingBodyFirstFrame);
    const isBodyFirstFrameContinuation = isBodyFirstChunkedCandidate
        || (hasStagedBodyFirstFrame && !bodyFirstGenerationCandidate);
    const frameAssembly = assembleBufferSyncFrameChunk(
        isBodyFirstFrameContinuation
          ? currentFrameResource?.pendingBodyFirstFrame || null
          : bodyFirstGenerationCandidate
            ? null
            : currentFrameResource?.pending || null,
        options.payload,
        Date.now(),
      );
        if ((frameAssembly.kind === 'pending')) {
      const retainedError = currentFrameResource?.error || null;
      const errorSuperseded = retainedError !== null && (
        frameAssembly.supersededFrameKey !== undefined
        || retainedError.revision === null
        || retainedError.revision < frameAssembly.state.revision
      );
      frameAssemblyStore.set(options.sessionId, {
        pending: isBodyFirstFrameContinuation
          ? currentFrameResource?.pending ?? null
          : frameAssembly.state,
        ...(isBodyFirstFrameContinuation ? { pendingBodyFirstFrame: frameAssembly.state } : {}),
        error: errorSuperseded ? null : retainedError,
        repairDispatchedRevisions: currentFrameResource?.repairDispatchedRevisions ?? [],
      });
      options.runtimeDebug('session.buffer.frame.pending', {
        sessionId: options.sessionId,
        frameKey: frameAssembly.state.frameKey,
        revision: frameAssembly.state.revision,
        receivedChunkCount: frameAssembly.state.chunks.size,
        frameChunkCount: frameAssembly.state.frameChunkCount,
        supersededFrameKey: frameAssembly.supersededFrameKey ?? null,
      });
      return;
    }
    if ((frameAssembly.kind === 'rejected')) {
            if ((isBodyFirstFrameContinuation)) {
                if ((frameAssembly.error === 'frame-assembly-expired' && currentFrameResource)) {
          const { pendingBodyFirstFrame: _stagedBodyFirstFrame, ...retainedResource } = currentFrameResource;
          frameAssemblyStore.set(options.sessionId, retainedResource);
          projectRejectedBufferFrameRuntime({
            sessionId: options.sessionId,
            rejection: frameAssembly,
            currentResource: retainedResource,
            frameAssemblyStore,
            tailRefreshStore: options.refs.tailRefreshStoreRef.current,
            liveHead: options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId),
            requestSessionBufferSync: options.requestSessionBufferSync,
            runtimeDebug: options.runtimeDebug,
            incomingSummary: options.summarizeBufferPayload(options.payload),
            preservePending: true,
          });
          return;
        }
        options.runtimeDebug('session.buffer.frame.body-first-candidate-rejected', {
                sessionId: options.sessionId,
                error: frameAssembly.error,
                incomingRevision: frameAssembly.repairRevision,
                retainedPendingRevision: currentFrameResource?.pending?.revision ?? null,
              });
        return;
      }
      projectRejectedBufferFrameRuntime({
            sessionId: options.sessionId,
            rejection: frameAssembly,
            currentResource: currentFrameResource,
            frameAssemblyStore,
            tailRefreshStore: options.refs.tailRefreshStoreRef.current,
            liveHead: options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId),
            requestSessionBufferSync: options.requestSessionBufferSync,
            runtimeDebug: options.runtimeDebug,
            incomingSummary: options.summarizeBufferPayload(options.payload),
          });
      return;
    }
    {
            if ((frameAssembly.kind === 'complete')) {
      options.runtimeDebug('session.buffer.frame.complete', {
        sessionId: options.sessionId,
        revision: frameAssembly.payload.revision,
        frameStartIndex: frameAssembly.payload.startIndex,
        frameEndIndex: frameAssembly.payload.endIndex,
        lineCount: frameAssembly.payload.lines.length,
      });
      }
      const bodyFirstGenerationReset = pendingResumeTailRefresh
          && isAuthoritativeFullTailPayload({
            payload: frameAssembly.payload,
            localBuffer,
          });
      const resolvedFrameResource = bodyFirstGenerationReset
          ? resetBufferSyncFrameAssemblyEpoch(currentFrameResource)
          : currentFrameResource;
      const accepted = applyResolvedBufferSyncPayloadRuntime({
          ...options,
          payload: frameAssembly.payload,
        });
            if ((accepted)) {
      settleBufferFrameResourceAfterResolvedPayload({
        sessionId: options.sessionId,
        currentResource: resolvedFrameResource,
        frameAssemblyStore,
      });
      }
    }
  }
}
}

function applyResolvedBufferSyncPayloadRuntime(options: ApplyResolvedBufferSyncPayloadRuntimeOptions) {
const localBuffer = options.readSessionBufferSnapshot(options.sessionId);
const pendingResumeTailRefresh = options.refs.tailRefreshStoreRef.current.hasPendingResumeTailRefresh(options.sessionId);
const bodyFirstGenerationReset = pendingResumeTailRefresh
    && isAuthoritativeFullTailPayload({
      payload: options.payload,
      localBuffer,
    });
const revisionResetExpectation = (
    options.refs.sessionRevisionResetRef.current.get(options.sessionId)
    || (bodyFirstGenerationReset
      ? {
          revision: Math.max(0, Math.floor(options.payload.revision || 0)),
          latestEndIndex: Math.max(
            0,
            Math.floor(
              Number.isFinite(options.payload.availableEndIndex)
                ? options.payload.availableEndIndex!
                : options.payload.endIndex || 0,
            ),
          ),
          seenAt: Date.now(),
        }
      : null)
  );
const incomingRevision = Math.max(0, Math.floor(options.payload.revision || 0));
const localRevision = Math.max(0, Math.floor(localBuffer.revision || 0));
const incomingStartIndex = Math.max(0, Math.floor(options.payload.startIndex || 0));
const incomingEndIndex = Math.max(0, Math.floor(options.payload.endIndex || 0));
const incomingLineCount = Array.isArray(options.payload.lines) ? options.payload.lines.length : 0;
const lowerRevisionPayload = revisionResetExpectation && incomingRevision <= localRevision
    ? options.payload
    : null;
const sameRevisionOverwrite = (
    !revisionResetExpectation && localRevision > 0 && incomingRevision === localRevision
      ? detectSameRevisionNonGapOverwrite({
          localBuffer,
          payload: options.payload,
        })
      : null
  );
const pendingSameRevisionRefreshPurpose = sameRevisionOverwrite
    ? resolvePendingSameRevisionRefreshPurpose({
        sessionId: options.sessionId,
        payload: options.payload,
        localBuffer,
        refs: options.refs,
        conflictRange: {
          startIndex: sameRevisionOverwrite.firstConflictIndex ?? sameRevisionOverwrite.incomingStartIndex,
          endIndex: (sameRevisionOverwrite.lastConflictIndex ?? (sameRevisionOverwrite.incomingEndIndex - 1)) + 1,
        },
      })
    : null;
const epochGate = BUFFER_SYNC_EPOCH_GATE_CHIPS.run(BUFFER_SYNC_EPOCH_GATE_TABLE, {
    hasRevisionResetExpectation: Boolean(revisionResetExpectation),
    hasLowerRevisionPayload: Boolean(lowerRevisionPayload),
    localLineCount: localBuffer.lines.length,
    incomingLineCount,
    incomingStartIndex,
    incomingEndIndex,
    localRevision,
    incomingRevision,
    hasSameRevisionOverwrite: Boolean(sameRevisionOverwrite),
    pendingSameRevisionRefreshPurpose,
    isSparseWindow: isSparsePayloadWindow(options.payload),
  });
if ((epochGate === 'wait-reset-nonempty' && revisionResetExpectation && lowerRevisionPayload)) {
  options.runtimeDebug('session.buffer.revision-reset.wait-for-nonempty-payload', {
    sessionId: options.sessionId,
    expectation: revisionResetExpectation,
    localRevision: localBuffer.revision,
    localStartIndex: localBuffer.startIndex,
    localEndIndex: localBuffer.endIndex,
    localLineCount: localBuffer.lines.length,
    incomingRevision: lowerRevisionPayload.revision,
    incomingStartIndex: lowerRevisionPayload.startIndex,
    incomingEndIndex: lowerRevisionPayload.endIndex,
    incomingLineCount: lowerRevisionPayload.lines.length,
  });
  options.refs.tailRefreshStoreRef.current.clearSyncRequest(options.sessionId, 'tail-refresh');
  options.requestSessionBufferSync(options.sessionId, {
    reason: 'revision-reset-empty-payload-retry',
    purpose: 'tail-refresh',
    headOverride: {
      daemonHeadRevision: revisionResetExpectation.revision,
      daemonHeadEndIndex: revisionResetExpectation.latestEndIndex,
    },
    liveHead: options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId) || {
      revision: revisionResetExpectation.revision,
      latestEndIndex: revisionResetExpectation.latestEndIndex,
      seenAt: revisionResetExpectation.seenAt,
    },
  });
  return false;
}
if ((epochGate === 'drop-stale-lower')) {
  const liveHead = options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId) || {
    revision: localRevision,
    latestEndIndex: Math.max(0, Math.floor(localBuffer.bufferTailEndIndex || localBuffer.endIndex || 0)),
    availableStartIndex: Math.max(0, Math.floor(localBuffer.bufferHeadStartIndex || localBuffer.startIndex || 0)),
    availableEndIndex: Math.max(0, Math.floor(localBuffer.bufferTailEndIndex || localBuffer.endIndex || 0)),
    seenAt: Date.now(),
  };
  options.refs.tailRefreshStoreRef.current.clearSyncRequest(options.sessionId, 'tail-refresh');
  options.runtimeDebug('session.buffer.sync.stale-lower-revision-drop', {
    sessionId: options.sessionId,
    activeSessionId: options.refs.stateRef.current.activeSessionId,
    localRevision,
    incomingRevision,
    localStartIndex: localBuffer.startIndex,
    localEndIndex: localBuffer.endIndex,
    incoming: options.summarizeBufferPayload(options.payload),
  });
  options.requestSessionBufferSync(options.sessionId, {
    reason: 'buffer-sync-stale-lower-revision-drop',
    purpose: 'tail-refresh',
    headOverride: {
      daemonHeadRevision: liveHead.revision,
      daemonHeadEndIndex: liveHead.latestEndIndex,
    },
    liveHead,
  });
  return false;
}
if ((epochGate === 'drop-stale-same' && sameRevisionOverwrite)) {
  options.runtimeDebug('session.buffer.sync.stale-same-revision-drop', {
    sessionId: options.sessionId,
    activeSessionId: options.refs.stateRef.current.activeSessionId,
    localRevision,
    incomingRevision,
    localStartIndex: localBuffer.startIndex,
    localEndIndex: localBuffer.endIndex,
    incomingStartIndex: sameRevisionOverwrite.incomingStartIndex,
    incomingEndIndex: sameRevisionOverwrite.incomingEndIndex,
    conflictCount: sameRevisionOverwrite.conflictCount,
    firstConflictIndex: sameRevisionOverwrite.firstConflictIndex,
    incoming: options.summarizeBufferPayload(options.payload),
  });
  return false;
}
if ((epochGate === 'retry-sparse-gap')) {
  const liveHead = options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId) || {
    revision: incomingRevision,
    latestEndIndex: Number.isFinite(options.payload.availableEndIndex)
      ? Math.max(0, Math.floor(options.payload.availableEndIndex || 0))
      : Math.max(0, Math.floor(options.payload.endIndex || 0)),
    availableStartIndex: Number.isFinite(options.payload.availableStartIndex)
      ? Math.max(0, Math.floor(options.payload.availableStartIndex || 0))
      : undefined,
    availableEndIndex: Number.isFinite(options.payload.availableEndIndex)
      ? Math.max(0, Math.floor(options.payload.availableEndIndex || 0))
      : undefined,
    seenAt: Date.now(),
  };
  const safeEndIndex = Math.max(incomingStartIndex, incomingEndIndex);
  options.refs.tailRefreshStoreRef.current.clearSyncRequest(options.sessionId, 'tail-refresh');
  options.runtimeDebug('session.buffer.sync.revision-gap-sparse-payload', {
    sessionId: options.sessionId,
    activeSessionId: options.refs.stateRef.current.activeSessionId,
    localRevision,
    incomingRevision,
    incomingStartIndex,
    incomingEndIndex: safeEndIndex,
    incomingWindowSize: Math.max(0, safeEndIndex - incomingStartIndex),
    incomingLineCount,
  });
  options.scheduleSessionRenderCommit(options.sessionId);
  options.requestSessionBufferSync(options.sessionId, {
    reason: 'buffer-sync-revision-gap-sparse-payload',
    purpose: 'tail-refresh',
    requestWindowOverride: {
      requestStartIndex: incomingStartIndex,
      requestEndIndex: safeEndIndex,
    },
    headOverride: {
      daemonHeadRevision: liveHead.revision,
      daemonHeadEndIndex: liveHead.latestEndIndex,
    },
    liveHead,
  });
  return false;
}
{
  let nextBuffer = (
      revisionResetExpectation && lowerRevisionPayload
        ? createSessionBufferState({
            lines: [],
            startIndex: 0,
            endIndex: 0,
            bufferTailEndIndex: 0,
            cols: lowerRevisionPayload.cols,
            rows: lowerRevisionPayload.rows,
            cursorKeysApp: lowerRevisionPayload.cursorKeysApp,
            cursor: lowerRevisionPayload.cursor,
            revision: 0,
            cacheLines: options.resolveSessionCacheLines(lowerRevisionPayload.rows || localBuffer.rows),
          })
        : localBuffer
    );
    if ((revisionResetExpectation && lowerRevisionPayload)) {
  options.runtimeDebug('session.buffer.revision-reset.apply', {
    sessionId: options.sessionId,
    expectation: revisionResetExpectation,
    localRevision: localBuffer.revision,
    incomingRevision: lowerRevisionPayload.revision,
    incomingStartIndex: lowerRevisionPayload.startIndex,
    incomingEndIndex: lowerRevisionPayload.endIndex,
  });
  }
    if ((epochGate === 'apply-requested-overwrite' && sameRevisionOverwrite && pendingSameRevisionRefreshPurpose)) {
  options.refs.tailRefreshStoreRef.current.clearSyncRequest(options.sessionId, pendingSameRevisionRefreshPurpose);
  options.runtimeDebug('session.buffer.sync.same-revision-requested-overwrite-apply', {
    sessionId: options.sessionId,
    activeSessionId: options.refs.stateRef.current.activeSessionId,
    localRevision,
    incomingRevision,
    localStartIndex: localBuffer.startIndex,
    localEndIndex: localBuffer.endIndex,
    incomingStartIndex: sameRevisionOverwrite.incomingStartIndex,
    incomingEndIndex: sameRevisionOverwrite.incomingEndIndex,
    conflictCount: sameRevisionOverwrite.conflictCount,
    firstConflictIndex: sameRevisionOverwrite.firstConflictIndex,
    incoming: options.summarizeBufferPayload(options.payload),
  });
  }
  nextBuffer = applyBufferSyncToSessionBuffer(
      nextBuffer,
      options.payload,
      options.resolveSessionCacheLines(options.payload.rows || nextBuffer.rows),
    );
    if ((shouldCollectRuntimeDebugScope('session.buffer.apply.inspect'))) {
  runtimeDebugPrechecked('session.buffer.apply.inspect', {
    sessionId: options.sessionId,
    activeSessionId: options.refs.stateRef.current.activeSessionId,
    incoming: options.summarizeBufferPayload(options.payload),
    localBuffer: summarizeSessionBufferForDebug(localBuffer),
    nextBuffer: summarizeSessionBufferForDebug(nextBuffer),
  });
  }
    if ((revisionResetExpectation && nextBuffer.revision >= 0)) {
  options.refs.sessionRevisionResetRef.current.delete(options.sessionId);
  }
  const liveHead = options.refs.sessionHeadStoreRef.current.getLiveHead(options.sessionId);
  const inputTailRefresh = options.refs.tailRefreshStoreRef.current.readPendingInputTailRefresh(options.sessionId);
    if ((inputTailRefresh
      && nextBuffer.revision > Math.max(0, Math.floor(inputTailRefresh.localRevision || 0))
      && (!liveHead || nextBuffer.revision >= Math.max(0, Math.floor(liveHead.revision || 0))))) {
  options.refs.tailRefreshStoreRef.current.clearPendingInputTailRefresh(options.sessionId);
  }
    if ((options.refs.tailRefreshStoreRef.current.hasPendingConnectTailRefresh(options.sessionId)
      && (
        nextBuffer.endIndex !== localBuffer.endIndex
        || nextBuffer.revision > localRevision
        || (liveHead && nextBuffer.revision >= Math.max(0, Math.floor(liveHead.revision || 0)))
      ))) {
  options.refs.tailRefreshStoreRef.current.clearPendingConnectTailRefresh(options.sessionId);
  }
    if ((options.refs.tailRefreshStoreRef.current.hasPendingResumeTailRefresh(options.sessionId)
      && (nextBuffer.endIndex !== localBuffer.endIndex || nextBuffer.revision > localRevision))) {
  options.refs.tailRefreshStoreRef.current.clearPendingResumeTailRefresh(options.sessionId);
  }
  const payloadAvailableEndIndex = Number.isFinite(options.payload.availableEndIndex)
      ? Math.max(0, Math.floor(options.payload.availableEndIndex || 0))
      : 0;
  const nextHead: SessionDaemonHeadView = {
      daemonHeadRevision: Math.max(
        liveHead?.revision ?? 0,
        incomingRevision,
        Math.max(0, Math.floor(nextBuffer.revision || 0)),
      ),
      daemonHeadEndIndex: Math.max(
        liveHead?.latestEndIndex ?? 0,
        payloadAvailableEndIndex,
        Math.max(0, Math.floor(nextBuffer.bufferTailEndIndex || nextBuffer.endIndex || 0)),
      ),
    };
  const visibleRange = resolvePostApplyVisibleRange({
      head: nextHead,
      previousBuffer: localBuffer,
      nextBuffer,
      visibleRange: options.refs.sessionVisibleRangeRef.current.get(options.sessionId) || null,
    });
    if ((sessionBuffersEqual(localBuffer, nextBuffer))) {
    fulfillVisibleNonGapRepairLedgerIfAuthoritative({
      sessionId: options.sessionId,
      payload: options.payload,
      nextBuffer,
      tailRefreshStore: options.refs.tailRefreshStoreRef.current,
      visibleRange,
    });
    options.runtimeDebug('session.buffer.apply.noop', {
      sessionId: options.sessionId,
      activeSessionId: options.refs.stateRef.current.activeSessionId,
      incoming: options.summarizeBufferPayload(options.payload),
      localRevision: localBuffer.revision,
      localStartIndex: localBuffer.startIndex,
      localEndIndex: localBuffer.endIndex,
    });
    return true;
  }
  {
    const changed = options.commitSessionBufferUpdate(options.sessionId, nextBuffer, { skipEqualCheck: true });
        if ((!changed)) return false;
    {
      options.runtimeDebug('session.buffer.applied', {
          sessionId: options.sessionId,
          activeSessionId: options.refs.stateRef.current.activeSessionId,
          previousRevision: localBuffer.revision,
          previousStartIndex: localBuffer.startIndex,
          previousEndIndex: localBuffer.endIndex,
          nextRevision: nextBuffer.revision,
          nextStartIndex: nextBuffer.startIndex,
          nextEndIndex: nextBuffer.endIndex,
          nextHeadStartIndex: nextBuffer.bufferHeadStartIndex,
          nextTailEndIndex: nextBuffer.bufferTailEndIndex,
          updateKind: nextBuffer.updateKind,
          gapRangeCount: nextBuffer.gapRanges.length,
          lineCount: nextBuffer.lines.length,
        });
      runtimeDebugPrechecked('terminal.performance.trace', {
          sessionId: options.sessionId,
          traceId: `${options.sessionId}:${incomingRevision}`,
          mirrorRevision: incomingRevision,
          subscriberId: options.sessionId,
          stage: 'buffer-apply-done',
          at: Date.now(),
          lineCount: incomingLineCount,
        });
      options.scheduleSessionRenderCommit(options.sessionId);
      fulfillVisibleNonGapRepairLedgerIfAuthoritative({
          sessionId: options.sessionId,
          payload: options.payload,
          nextBuffer,
          tailRefreshStore: options.refs.tailRefreshStoreRef.current,
          visibleRange,
        });
      const needsFollowTailCatchup = shouldCatchUpFollowTailAfterBufferApply(nextHead, nextBuffer, visibleRange, {
          forceSameEndRefresh:
            options.refs.tailRefreshStoreRef.current.hasPendingConnectTailRefresh(options.sessionId)
            || options.refs.tailRefreshStoreRef.current.hasPendingResumeTailRefresh(options.sessionId),
        });
      const dispatchedVisibleNonGapRepair = needsFollowTailCatchup
          ? false
          : dispatchVisibleNonGapRepairIfNeeded({
              sessionId: options.sessionId,
              activeSessionId: options.refs.stateRef.current.activeSessionId,
              payload: options.payload,
              previousBuffer: localBuffer,
              nextBuffer,
              nextHead,
              liveHead,
              visibleRange,
              tailRefreshStore: options.refs.tailRefreshStoreRef.current,
              requestSessionBufferSync: options.requestSessionBufferSync,
              runtimeDebug: options.runtimeDebug,
              summarizeBufferPayload: options.summarizeBufferPayload,
            });
      const needsVisibleRangeRepair =
          !needsFollowTailCatchup && !dispatchedVisibleNonGapRepair
            ? shouldPullVisibleRangeBuffer(nextHead, visibleRange, liveHead, nextBuffer)
            : false;
      const followup = BUFFER_POST_APPLY_FOLLOWUP_CHIPS.run(BUFFER_POST_APPLY_FOLLOWUP_TABLE, {
          needsFollowTailCatchup,
          dispatchedVisibleNonGapRepair,
          needsVisibleRangeRepair,
        });
            if ((followup === 'tail-catchup')) {
      options.requestSessionBufferSync(options.sessionId, {
        reason: 'buffer-sync-catchup',
        purpose: 'tail-refresh',
        headOverride: nextHead,
        requestWindowOverride:
          liveHead
          && nextBuffer.revision < Math.max(0, Math.floor(liveHead.revision || 0))
          && incomingEndIndex >= Math.max(0, Math.floor(nextBuffer.endIndex || 0))
            ? {
                requestStartIndex: incomingStartIndex,
                requestEndIndex: incomingEndIndex,
              }
            : null,
      });
      } else {
            if ((followup === 'reading-repair-catchup')) {
      options.requestSessionBufferSync(options.sessionId, {
        reason: 'buffer-sync-visible-range-repair-catchup',
        purpose: 'reading-repair',
        headOverride: nextHead,
      });
      }
      }
      return true;
    }
  }
}
}
