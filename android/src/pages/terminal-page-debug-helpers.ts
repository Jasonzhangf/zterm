import type {
  RemoteWindowInputEventPayload,
  Session,
  SessionDebugOverlayMetrics,
} from "../lib/types";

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

function formatDebugRate(bytesPerSecond: number): string {
  const safeValue = Math.max(
    0,
    Number.isFinite(bytesPerSecond) ? bytesPerSecond : 0,
  );
  if (safeValue >= 1024 * 1024) {
    return `${(safeValue / (1024 * 1024)).toFixed(2)} MB/s`;
  }
  if (safeValue >= 1024) {
    return `${(safeValue / 1024).toFixed(1)} KB/s`;
  }
  return `${Math.round(safeValue)} B/s`;
}

function formatDebugHz(value: number): string {
  const safeValue = Math.max(0, Number.isFinite(value) ? value : 0);
  return `${safeValue.toFixed(1)} Hz`;
}

function resolveDebugStatus(
  session: Pick<Session, 'state'> | null,
  metrics?: SessionDebugOverlayMetrics,
): SessionDebugOverlayMetrics["status"] | "connected" {
  if (metrics?.status) {
    return metrics.status;
  }
  if (!session) {
    return "waiting";
  }
  if (session.state === "connected") {
    return "connected";
  }
  switch (session.state) {
    case "error":
      return "error";
    case "disconnected":
    case "closed":
      return "closed";
    case "reconnecting":
      return "reconnecting";
    case "connecting":
      return "connecting";
    default:
      return "waiting";
  }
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
  if (!value) {
    return '-';
  }
  if (value.length <= 20) {
    return value;
  }
  return `${value.slice(0, 7)}...${value.slice(-8)}`;
}

export function formatRemoteWindowInputDebugEvent(event: RemoteWindowInputEventPayload['event']) {
  switch (event.kind) {
    case 'focus':
      return 'focus';
    case 'pointer':
      return `ptr:${event.phase} #${event.pointerId} b${event.buttons}`;
    case 'click':
      return `click #${event.pointerId} ${event.button}`;
    case 'scroll':
      return `scroll ${Math.round(event.deltaX)},${Math.round(event.deltaY)}`;
    case 'gesture':
      return `gesture:${event.gesture}/${event.phase}`;
    case 'window-resize':
      return `resize ${Math.round(event.width)}x${Math.round(event.height)}`;
    case 'key': {
      const keyLabel = event.text
        ? `text:${event.text.length}`
        : `key:${event.key || event.code || '-'}`;
      return `${keyLabel}/${event.phase}`;
    }
    default:
      return 'unknown';
  }
}

export function formatRemoteWindowInputDebugPoint(event: RemoteWindowInputEventPayload['event']) {
  if (event.kind === 'pointer' || event.kind === 'scroll' || event.kind === 'click') {
    return `${Math.round(event.x)},${Math.round(event.y)} n=${event.normalizedX.toFixed(2)},${event.normalizedY.toFixed(2)}`;
  }
  if (event.kind === 'gesture') {
    return `${Math.round(event.startX)},${Math.round(event.startY)} -> ${Math.round(event.x)},${Math.round(event.y)}`;
  }
  if (event.kind === 'window-resize') {
    return `${Math.round(event.width)}x${Math.round(event.height)}`;
  }
  return '-';
}

export function formatRemoteWindowInputDebugAge(lastAt: number | null) {
  if (!lastAt) {
    return '-';
  }
  const ageMs = Math.max(0, Date.now() - lastAt);
  if (ageMs < 1000) {
    return `${Math.round(ageMs)}ms`;
  }
  return `${Math.round(ageMs / 1000)}s`;
}

export function truncateRemoteWindowInputResult(value: string) {
  if (value.length <= 44) {
    return value;
  }
  return `${value.slice(0, 41)}...`;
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
  event: RemoteWindowInputEventPayload['event'],
): RemoteWindowInputDebugCountsShape {
  const next = { ...counts };
  if (event.kind === 'focus') {
    next.focus += 1;
  } else if (event.kind === 'pointer') {
    if (event.phase === 'down') {
      next.pointerDown += 1;
    } else if (event.phase === 'move') {
      next.pointerMove += 1;
    } else {
      next.pointerUp += 1;
    }
  } else if (event.kind === 'scroll') {
    next.scroll += 1;
  } else if (event.kind === 'click') {
    next.click += 1;
  } else if (event.kind === 'key') {
    next.key += 1;
    if (event.text) {
      next.text += 1;
    }
  }
  return next;
}

export function projectRemoteWindowInputDebugContext(
  context: RemoteWindowInputContextShape | null,
): Pick<RemoteWindowInputDebugSnapshotShape, 'contextActive' | 'contextLabel' | 'sessionId' | 'streamId' | 'targetId' | 'inputRoute' | 'focusPolicy'> {
  if (!context) {
    return {
      contextActive: false,
      contextLabel: '-',
      sessionId: '-',
      streamId: '-',
      targetId: '-',
      inputRoute: '-',
      focusPolicy: '-',
    };
  }
  return {
    contextActive: true,
    contextLabel: `${context.targetKind}/${context.inputTargetKind}`,
    sessionId: abbreviateRemoteWindowDebugId(context.sessionId),
    streamId: abbreviateRemoteWindowDebugId(context.streamId),
    targetId: abbreviateRemoteWindowDebugId(context.targetId),
    inputRoute: context.inputRoute,
    focusPolicy: context.focusPolicy,
  };
}

export { formatDebugRate, formatDebugHz, resolveDebugStatus };
