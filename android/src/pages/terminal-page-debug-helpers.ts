// @policy-table
import type {
  RemoteWindowInputEventPayload,
  Session,
  SessionDebugOverlayMetrics,
} from '../lib/types';

interface RemoteWindowInputDebugCountsShape {
  focus: number;
  pointerDown: number;
  pointerMove: number;
  pointerUp: number;
  click: number;
  scroll: number;
  key: number;
  text: number;
  accepted: number;
  error: number;
}

interface RemoteWindowInputDebugSnapshotShape {
  contextActive: boolean;
  contextLabel: string;
  sessionId: string;
  streamId: string;
  targetId: string;
  inputRoute: string;
  focusPolicy: string;
  lastSource: string;
  lastEvent: string;
  lastSent: boolean | null;
  lastAt: number | null;
  lastPoint: string;
  lastResult: string;
  lastResultAt: number | null;
  counts: RemoteWindowInputDebugCountsShape;
  video: string;
}

interface RemoteWindowVideoDebugSnapshotShape {
  attached: boolean;
  visible: boolean;
  readyState: number;
  paused: boolean;
  videoWidth: number;
  videoHeight: number;
  playAttempts: number;
  playAccepted: number;
  playRejected: number;
  lastEvent: string;
  lastError: string;
  updatedAt: number | null;
}

interface RemoteWindowInputContextShape {
  targetKind: string;
  inputTargetKind: string;
  sessionId: string | null;
  streamId: string | null;
  targetId: string | null;
  inputRoute: string;
  focusPolicy: string;
}

type RemoteWindowDebugEventUnion = RemoteWindowInputEventPayload['event'];
type RemoteWindowDebugEventKind = RemoteWindowDebugEventUnion['kind'];

interface RemoteWindowDebugEventSpec<K extends RemoteWindowDebugEventKind> {
  readonly formatEvent: (event: Extract<RemoteWindowDebugEventUnion, { kind: K }>) => string;
  readonly formatPoint: (event: Extract<RemoteWindowDebugEventUnion, { kind: K }>) => string;
  readonly incrementCounts?: (
    counts: RemoteWindowInputDebugCountsShape,
    event: Extract<RemoteWindowDebugEventUnion, { kind: K }>,
  ) => void;
}

const formatNormalizedPoint = (event: {
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
}) => `${Math.round(event.x)},${Math.round(event.y)} n=${event.normalizedX.toFixed(2)},${event.normalizedY.toFixed(2)}`;

const POINTER_PHASE_COUNT_KEY_TABLE: Readonly<Record<string, 'pointerDown' | 'pointerMove' | 'pointerUp'>> = Object.freeze({
  down: 'pointerDown',
  move: 'pointerMove',
});

export const SESSION_STATE_TO_DEBUG_STATUS_TABLE: Readonly<
  Partial<Record<Session['state'], SessionDebugOverlayMetrics['status'] | 'connected'>>
> = Object.freeze({
  connected: 'connected',
  error: 'error',
  disconnected: 'closed',
  closed: 'closed',
  reconnecting: 'reconnecting',
  connecting: 'connecting',
});

export const REMOTE_WINDOW_INPUT_DEBUG_SPEC_TABLE: {
  readonly [K in RemoteWindowDebugEventKind]: RemoteWindowDebugEventSpec<K>;
} = Object.freeze({
  focus: {
    formatEvent: () => 'focus',
    formatPoint: () => '-',
    incrementCounts: (counts) => {
      counts.focus += 1;
    },
  },
  pointer: {
    formatEvent: (event) => `ptr:${event.phase} #${event.pointerId} b${event.buttons}`,
    formatPoint: formatNormalizedPoint,
    incrementCounts: (counts, event) => {
      const key = POINTER_PHASE_COUNT_KEY_TABLE[event.phase] ?? 'pointerUp';
      counts[key] += 1;
    },
  },
  click: {
    formatEvent: (event) => `click #${event.pointerId} ${event.button}`,
    formatPoint: formatNormalizedPoint,
    incrementCounts: (counts) => {
      counts.click += 1;
    },
  },
  scroll: {
    formatEvent: (event) => `scroll ${Math.round(event.deltaX)},${Math.round(event.deltaY)}`,
    formatPoint: formatNormalizedPoint,
    incrementCounts: (counts) => {
      counts.scroll += 1;
    },
  },
  gesture: {
    formatEvent: (event) => `gesture:${event.gesture}/${event.phase}`,
    formatPoint: (event) =>
      `${Math.round(event.startX)},${Math.round(event.startY)} -> ${Math.round(event.x)},${Math.round(event.y)}`,
  },
  'window-resize': {
    formatEvent: (event) => `resize ${Math.round(event.width)}x${Math.round(event.height)}`,
    formatPoint: (event) => `${Math.round(event.width)}x${Math.round(event.height)}`,
  },
  key: {
    formatEvent: (event) => {
      const keyLabel = event.text
        ? `text:${event.text.length}`
        : `key:${event.key || event.code || '-'}`;
      return `${keyLabel}/${event.phase}`;
    },
    formatPoint: () => '-',
    incrementCounts: (counts, event) => {
      counts.key += 1;
      ((event.text) ? (() => {
        counts.text += 1;
      })() : undefined);
    },
  },
  'close-window': {
    formatEvent: () => 'unknown',
    formatPoint: () => '-',
  },
  gamepad: {
    formatEvent: (event) => `pad#${event.padIndex}:${event.connected ? `0x${event.buttons.toString(16)}` : 'off'}`,
    formatPoint: (event) => `${event.thumbLx},${event.thumbLy}|${event.thumbRx},${event.thumbRy}`,
  },
  'android-action': {
    formatEvent: (event) => `android:${event.action}`,
    formatPoint: () => '-',
  },
});

function formatDebugRate(bytesPerSecond: number): string {
const safeValue = Math.max(0, Number.isFinite(bytesPerSecond) ? bytesPerSecond : 0);
return (safeValue >= 1024 * 1024) ? (() => {
    return `${(safeValue / (1024 * 1024)).toFixed(2)} MB/s`;
  })() : (safeValue >= 1024) ? (() => {
    return `${(safeValue / 1024).toFixed(1)} KB/s`;
  })() : (() => {
return `${Math.round(safeValue)} B/s`;
})();
}

function formatDebugHz(value: number): string {
  const safeValue = Math.max(0, Number.isFinite(value) ? value : 0);
  return `${safeValue.toFixed(1)} Hz`;
}

function resolveDebugStatus(
  session: Pick<Session, 'state'> | null,
  metrics?: SessionDebugOverlayMetrics,
): SessionDebugOverlayMetrics['status'] | 'connected' {
return (metrics?.status) ? (() => {
    return metrics.status;
  })() : (!session) ? (() => {
    return 'waiting' as const;
  })() : (() => {
return SESSION_STATE_TO_DEBUG_STATUS_TABLE[session.state] ?? 'waiting';
})();
}

export type RemoteWindowInputDebugSource =
  | 'overlay'
  | 'quickbar-sequence'
  | 'quickbar-draft'
  | 'ime-input'
  | 'ime-backspace'
  | 'ime-key'
  | 'debug-input';

export type RemoteWindowInputDebugEvent = {
  source: RemoteWindowInputDebugSource;
  sent: boolean;
  sessionId: string | null;
  streamId: string | null;
  targetId: string | null;
  event: RemoteWindowInputEventPayload['event'];
};

export function createRemoteWindowInputDebugCounts(): RemoteWindowInputDebugCountsShape {
  return {
    focus: 0,
    pointerDown: 0,
    pointerMove: 0,
    pointerUp: 0,
    click: 0,
    scroll: 0,
    key: 0,
    text: 0,
    accepted: 0,
    error: 0,
  };
}

export function createRemoteWindowInputDebugSnapshot(): RemoteWindowInputDebugSnapshotShape {
  return {
    contextActive: false,
    contextLabel: '-',
    sessionId: '-',
    streamId: '-',
    targetId: '-',
    inputRoute: '-',
    focusPolicy: '-',
    lastSource: '-',
    lastEvent: '-',
    lastSent: null,
    lastAt: null,
    lastPoint: '-',
    lastResult: '-',
    lastResultAt: null,
    counts: createRemoteWindowInputDebugCounts(),
    video: '-',
  };
}

export function abbreviateRemoteWindowDebugId(value?: string | null) {
return (!value) ? (() => {
    return '-';
  })() : (() => {
return value.length <= 20 ? value : `${value.slice(0, 7)}...${value.slice(-8)}`;
})();
}

export function formatRemoteWindowInputDebugEvent(event: RemoteWindowDebugEventUnion) {
  const spec = REMOTE_WINDOW_INPUT_DEBUG_SPEC_TABLE[event.kind] as
    | RemoteWindowDebugEventSpec<RemoteWindowDebugEventKind>
    | undefined;
  return spec ? spec.formatEvent(event as never) : 'unknown';
}

export function formatRemoteWindowInputDebugPoint(event: RemoteWindowDebugEventUnion) {
  const spec = REMOTE_WINDOW_INPUT_DEBUG_SPEC_TABLE[event.kind] as
    | RemoteWindowDebugEventSpec<RemoteWindowDebugEventKind>
    | undefined;
  return spec ? spec.formatPoint(event as never) : '-';
}

export function formatRemoteWindowInputDebugAge(lastAt: number | null) {
return (!lastAt) ? (() => {
    return '-';
  })() : (() => {
const ageMs = Math.max(0, Date.now() - lastAt);
return ageMs < 1000 ? `${Math.round(ageMs)}ms` : `${Math.round(ageMs / 1000)}s`;
})();
}

export function truncateRemoteWindowInputResult(value: string) {
  return value.length <= 44 ? value : `${value.slice(0, 41)}...`;
}

export function formatRemoteWindowVideoDebug(snapshot: RemoteWindowVideoDebugSnapshotShape) {
  const age = formatRemoteWindowInputDebugAge(snapshot.updatedAt);
  const error = snapshot.lastError && snapshot.lastError !== '-'
    ? ` err:${truncateRemoteWindowInputResult(snapshot.lastError)}`
    : '';
  return [
    `a${snapshot.attached ? 'Y' : 'N'}`,
    `v${snapshot.visible ? 'Y' : 'N'}`,
    `r${snapshot.readyState}`,
    `p${snapshot.paused ? 'Y' : 'N'}`,
    `${snapshot.videoWidth}x${snapshot.videoHeight}`,
    `try${snapshot.playAttempts}`,
    `ok${snapshot.playAccepted}`,
    `rej${snapshot.playRejected}`,
    snapshot.lastEvent,
    age,
  ].join(' · ') + error;
}

export function incrementRemoteWindowInputDebugCounts(
  counts: RemoteWindowInputDebugCountsShape,
  event: RemoteWindowDebugEventUnion,
): RemoteWindowInputDebugCountsShape {
  const next = { ...counts };
  const spec = REMOTE_WINDOW_INPUT_DEBUG_SPEC_TABLE[event.kind] as
    | RemoteWindowDebugEventSpec<RemoteWindowDebugEventKind>
    | undefined;
  spec?.incrementCounts?.(next, event as never);
  return next;
}

const INACTIVE_DEBUG_CONTEXT_PROJECTION = Object.freeze({
  contextActive: false,
  contextLabel: '-',
  sessionId: '-',
  streamId: '-',
  targetId: '-',
  inputRoute: '-',
  focusPolicy: '-',
});

export function projectRemoteWindowInputDebugContext(
  context: RemoteWindowInputContextShape | null,
): Pick<RemoteWindowInputDebugSnapshotShape, 'contextActive' | 'contextLabel' | 'sessionId' | 'streamId' | 'targetId' | 'inputRoute' | 'focusPolicy'> {
return (!context) ? (() => {
    return { ...INACTIVE_DEBUG_CONTEXT_PROJECTION };
  })() : (() => {
return {
    contextActive: true,
    contextLabel: `${context.targetKind}/${context.inputTargetKind}`,
    sessionId: abbreviateRemoteWindowDebugId(context.sessionId),
    streamId: abbreviateRemoteWindowDebugId(context.streamId),
    targetId: abbreviateRemoteWindowDebugId(context.targetId),
    inputRoute: context.inputRoute,
    focusPolicy: context.focusPolicy,
  };
})();
}

export { formatDebugRate, formatDebugHz, resolveDebugStatus };
