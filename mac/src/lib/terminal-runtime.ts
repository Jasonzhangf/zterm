// @policy-table
import { useSyncExternalStore } from 'react';
import type {
  ScheduleJobDraft,
  SessionScheduleState,
  BufferSyncRequestPayload,
  BufferHeadPayload,
  BridgeServerMessage,
  EditableHost,
  Host,
  PasteImagePayload,
  TerminalRenderBufferProjection,
  SessionBufferState,
} from '@zterm/shared';
import type { RemoteScreenshotStatusPayload } from '@zterm/shared';
import { buildEmptyScheduleState } from '@zterm/shared';
import {
  createBridgeTransportController,
  createIdleConnectionState,
  type ActiveBridgeTargetState,
  type BridgeTransportController,
  type TerminalConnectionState,
  type RemoteScreenshotRequestOptions,
} from './bridge-transport';
import {
  createLocalTmuxTransportController,
  type LocalTmuxConnectionState,
  type LocalTmuxTransportController,
} from './local-tmux-transport';
import { createTerminalBufferStore, type TerminalBufferStore, type TerminalBufferStoreSnapshot } from './terminal-buffer-store';

export interface TerminalRuntimeState {
  connection: TerminalConnectionState | LocalTmuxConnectionState;
  buffer: TerminalBufferStoreSnapshot;
  render: TerminalRenderBufferProjection;
  schedule: SessionScheduleState;
  head: TerminalSessionHead | null;
}

export type TerminalRuntimeActivityMode = 'active' | 'idle';
export interface TerminalSessionHead {
  sessionId: string;
  revision: number;
  latestEndIndex: number;
  availableStartIndex?: number;
  availableEndIndex?: number;
}

export type TerminalRuntimeViewState = {
  mode: 'follow' | 'reading';
  viewportEndIndex: number;
  viewportRows: number;
  missingRanges?: Array<{ startIndex: number; endIndex: number }>;
};

type RuntimeSyncState = {
  buffer: SessionBufferState;
  daemonHeadRevision?: number;
  daemonHeadEndIndex?: number;
};

export interface TerminalRuntimeController {
  getState: () => TerminalRuntimeState;
  subscribe: (listener: () => void) => () => void;
  connectRemote: (host: EditableHost | Host, options?: { mode?: 'terminal' | 'control-only'; force?: boolean }) => void;
  connectLocalTmux: (target: { sessionName: string; title?: string }, options?: { force?: boolean }) => void;
  disconnect: () => void;
  setActivityMode: (mode: TerminalRuntimeActivityMode) => void;
  updateViewport: (viewState: TerminalRuntimeViewState) => void;
  requestScheduleList: (sessionName: string) => void;
  upsertScheduleJob: (job: ScheduleJobDraft) => void;
  deleteScheduleJob: (jobId: string) => void;
  toggleScheduleJob: (jobId: string, enabled: boolean) => void;
  runScheduleJobNow: (jobId: string) => void;
  sendInput: (data: string) => void;
  pasteImage: (payload: PasteImagePayload) => boolean;
  resizeTerminal: (cols: number, rows: number) => void;
  requestRemoteScreenshot: (opts: RemoteScreenshotRequestOptions) => boolean;
  sendRawJson: (message: unknown) => boolean;
  onFileTransferMessage: (handler: (msg: unknown) => void) => () => void;
  onServerMessage?: (handler: (msg: BridgeServerMessage) => void) => () => void;
  dispose: () => void;
}

const EMPTY_BUFFER_SNAPSHOT = createTerminalBufferStore().getState();
const EMPTY_RUNTIME_STATE: TerminalRuntimeState = {
  connection: createIdleConnectionState(),
  buffer: EMPTY_BUFFER_SNAPSHOT,
  render: EMPTY_BUFFER_SNAPSHOT.renderBuffer,
  schedule: buildEmptyScheduleState(''),
  head: null,
};

const HEAD_TICK_MS = 33;
const READING_SYNC_DELAY_MS = 24;

function buildRuntimeRequestSignature(host: EditableHost | Host) {
  return JSON.stringify({
    name: host.name,
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    sessionName: host.sessionName,
    authToken: host.authToken || '',
    authType: host.authType,
    password: host.password || '',
    privateKey: host.privateKey || '',
    autoCommand: host.autoCommand || '',
  });
}

function normalizeMissingRanges(missingRanges: TerminalRuntimeViewState['missingRanges']) {
  return Array.isArray(missingRanges)
    ? missingRanges
        .map((range) => ({
          startIndex: Math.max(0, Math.floor(range.startIndex || 0)),
          endIndex: Math.max(0, Math.floor(range.endIndex || 0)),
        }))
        .filter((range) => range.endIndex > range.startIndex)
    : undefined;
}

function normalizeViewState(viewState: TerminalRuntimeViewState): TerminalRuntimeViewState {
  return {
    mode: viewState.mode === 'reading' ? 'reading' : 'follow',
    viewportEndIndex: Math.max(0, Math.floor(viewState.viewportEndIndex || 0)),
    viewportRows: Math.max(1, Math.floor(viewState.viewportRows || 1)),
    missingRanges: normalizeMissingRanges(viewState.missingRanges),
  };
}

function bufferHasGapInRange(
  buffer: SessionBufferState,
  startIndex: number,
  endIndex: number,
) {
  return buffer.gapRanges.some((range) => range.endIndex > startIndex && range.startIndex < endIndex);
}

function shouldPullFollowBuffer(
  state: RuntimeSyncState,
  renderDemand?: TerminalRuntimeViewState,
) {
const buffer = state.buffer;
const viewportRows = Math.max(1, Math.floor(renderDemand?.viewportRows || buffer.rows || 24));
const desiredEndIndex = Math.max(0, Math.floor(
    state.daemonHeadEndIndex
    || renderDemand?.viewportEndIndex
    || buffer.bufferTailEndIndex
    || buffer.endIndex
    || 0,
  ));
const hotStartIndex = Math.max(
    Math.floor(buffer.bufferHeadStartIndex || 0),
    desiredEndIndex - viewportRows * 3,
  );
const daemonRevision = Math.max(0, Math.floor(state.daemonHeadRevision || 0));
const localRevision = Math.max(0, Math.floor(buffer.revision || 0));
return (daemonRevision > 0 && localRevision > 0 && daemonRevision < localRevision) ? (() => {
    return true;
  })() : (daemonRevision > localRevision) ? (() => {
    return true;
  })() : (buffer.endIndex < desiredEndIndex) ? (() => {
    return true;
  })() : (buffer.startIndex > hotStartIndex) ? (() => {
    return true;
  })() : (() => {
return bufferHasGapInRange(buffer, hotStartIndex, desiredEndIndex);
})();
}

function shouldPullReadingBuffer(
  state: RuntimeSyncState,
  renderDemand?: TerminalRuntimeViewState,
) {
const buffer = state.buffer;
const viewportRows = Math.max(1, Math.floor(renderDemand?.viewportRows || buffer.rows || 24));
const viewportEndIndex = Math.max(0, Math.floor(
    renderDemand?.viewportEndIndex
    || buffer.bufferTailEndIndex
    || buffer.endIndex
    || 0,
  ));
const viewportStartIndex = Math.max(
    Math.floor(buffer.bufferHeadStartIndex || 0),
    viewportEndIndex - viewportRows,
  );
const missingRanges = normalizeMissingRanges(renderDemand?.missingRanges) || [];
return (missingRanges.length > 0) ? (() => {
    return true;
  })() : (buffer.startIndex > viewportStartIndex) ? (() => {
    return true;
  })() : (buffer.endIndex < viewportEndIndex) ? (() => {
    return true;
  })() : (() => {
return bufferHasGapInRange(buffer, viewportStartIndex, viewportEndIndex);
})();
}

function normalizeHead(payload: BufferHeadPayload): TerminalSessionHead {
  return {
    sessionId: payload.sessionId,
    revision: Math.max(0, Math.floor(payload.revision || 0)),
    latestEndIndex: Math.max(0, Math.floor(payload.latestEndIndex || 0)),
    availableStartIndex: Number.isFinite(payload.availableStartIndex)
      ? Math.max(0, Math.floor(payload.availableStartIndex || 0))
      : undefined,
    availableEndIndex: Number.isFinite(payload.availableEndIndex)
      ? Math.max(0, Math.floor(payload.availableEndIndex || 0))
      : undefined,
  };
}

function buildWorkerSyncState(state: TerminalRuntimeState, head: TerminalSessionHead | null): RuntimeSyncState {
  return {
    buffer: state.buffer.canonicalBuffer,
    daemonHeadRevision: head?.revision,
    daemonHeadEndIndex: head?.latestEndIndex,
  };
}

function resolveRequestedBufferWindow(
  endIndex: number,
  viewportRows: number,
  minStartIndex = 0,
) {
  const safeViewportRows = Math.max(1, Math.floor(viewportRows || 1));
  const safeEndIndex = Math.max(0, Math.floor(endIndex || 0));
  const safeMinStartIndex = Math.max(0, Math.floor(minStartIndex || 0));
  const cacheLines = Math.max(safeViewportRows, safeViewportRows * 3);
  const requestEndIndex = Math.max(safeMinStartIndex, safeEndIndex);
  const requestStartIndex = Math.max(safeMinStartIndex, requestEndIndex - cacheLines);
  return {
    requestStartIndex,
    requestEndIndex,
  };
}

function buildBufferSyncRequestPayload(
  state: TerminalRuntimeState,
  viewState: TerminalRuntimeViewState,
  head: TerminalSessionHead | null,
): BufferSyncRequestPayload {
  const buffer = state.buffer.canonicalBuffer;
  const viewportRows = Math.max(1, Math.floor(viewState.viewportRows || buffer.rows || 24));
  const mode = viewState.mode === 'reading' ? 'reading' : 'follow';
  const viewportEndIndex = mode === 'follow'
    ? Math.max(0, Math.floor(head?.latestEndIndex || buffer.bufferTailEndIndex || buffer.endIndex || 0))
    : Math.max(0, Math.floor(viewState.viewportEndIndex || buffer.bufferTailEndIndex || buffer.endIndex || 0));
  const requestedWindow = resolveRequestedBufferWindow(
    viewportEndIndex,
    viewportRows,
    buffer.bufferHeadStartIndex,
  );

  return {
    knownRevision: Math.max(0, Math.floor(buffer.revision || 0)),
    localStartIndex: Math.max(0, Math.floor(buffer.startIndex || 0)),
    localEndIndex: Math.max(0, Math.floor(buffer.endIndex || 0)),
    requestStartIndex: requestedWindow.requestStartIndex,
    requestEndIndex: requestedWindow.requestEndIndex,
    targetHeadRevision: head?.revision,
    missingRanges: normalizeMissingRanges(viewState.missingRanges),
  };
}

export function createTerminalRuntime(): TerminalRuntimeController {
  const bridgeTransport = createBridgeTransportController();
  const localTransport = createLocalTmuxTransportController();
  const bufferStore = createTerminalBufferStore();
  const listeners = new Set<() => void>();
  let lastRequestedSignature = '';
  let activeTransport: BridgeTransportController | LocalTmuxTransportController = bridgeTransport;
  let activityMode: TerminalRuntimeActivityMode = 'active';
  let connectionPlaneMode: 'terminal' | 'control-only' = 'terminal';
  let lastViewState: TerminalRuntimeViewState = {
    mode: 'follow',
    viewportEndIndex: 0,
    viewportRows: 24,
  };
  let head: TerminalSessionHead | null = null;
  let readingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let headTickTimer: ReturnType<typeof setInterval> | null = null;
  let lastHeadRequestAt = 0;
  let lastBufferSyncKey = '';
  let pendingRevisionReset = false;
  let state: TerminalRuntimeState = {
    connection: bridgeTransport.getState(),
    buffer: bufferStore.getState(),
    render: bufferStore.getState().renderBuffer,
    schedule: bridgeTransport.getScheduleState(),
    head: null,
  };

  const emit = () => {
    listeners.forEach((listener) => listener());
  };

  const syncState = () => {
    const buffer = bufferStore.getState();
    state = {
      connection: activeTransport.getState() as TerminalConnectionState | LocalTmuxConnectionState,
      buffer,
      render: buffer.renderBuffer,
      schedule: activeTransport === bridgeTransport ? bridgeTransport.getScheduleState() : buildEmptyScheduleState(''),
      head,
    };
    emit();
  };

  const clearQueuedReadingSync = () => {
    ((readingSyncTimer) ? (() => {
      clearTimeout(readingSyncTimer);
      readingSyncTimer = null;
    })() : undefined);
  };

  const stopHeadTick = () => {
    ((headTickTimer) ? (() => {
      clearInterval(headTickTimer);
      headTickTimer = null;
    })() : undefined);
  };

  const requestCurrentHead = (options?: { force?: boolean }) => {
return (connectionPlaneMode === 'control-only' || activityMode !== 'active') ? (() => {
      return false;
    })() : (() => {
const connection = activeTransport.getState();
return (connection.status !== 'connected') ? (() => {
      return false;
    })() : (() => {
const now = Date.now();
return (!options?.force && now - lastHeadRequestAt < HEAD_TICK_MS) ? (() => {
      return false;
    })() : (() => {
lastHeadRequestAt = now;
activeTransport.requestBufferHead();
return true;
})();
})();
})();
};

  const startHeadTick = () => {
stopHeadTick();
return (connectionPlaneMode === 'control-only' || activityMode !== 'active') ? (() => {
      return;
    })() : (() => {
headTickTimer = setInterval(() => {
      void requestCurrentHead();
    }, HEAD_TICK_MS);
})();
};

  const requestCurrentViewportSync = (options?: { force?: boolean }) => {
return (connectionPlaneMode === 'control-only' || activityMode !== 'active') ? (() => {
      return false;
    })() : (() => {
const payload = buildBufferSyncRequestPayload(state, lastViewState, head);
const key = JSON.stringify(payload);
return (!options?.force && key === lastBufferSyncKey) ? (() => {
      return false;
    })() : (() => {
lastBufferSyncKey = key;
activeTransport.requestBufferSync(payload);
return true;
})();
})();
};

  const scheduleReadingViewportSync = () => {
    clearQueuedReadingSync();
    readingSyncTimer = setTimeout(() => {
      readingSyncTimer = null;
      const demandState = buildWorkerSyncState(state, head);
      ((shouldPullReadingBuffer(demandState, lastViewState)) ? (() => {
        requestCurrentViewportSync();
      })() : undefined);
    }, READING_SYNC_DELAY_MS);
  };

  const applyViewportDemand = () => {
return (connectionPlaneMode === 'control-only' || activityMode !== 'active') ? (() => {
      return;
    })() : (() => {
const demandState = buildWorkerSyncState(state, head);
return (lastViewState.mode === 'reading') ? (() => {
      scheduleReadingViewportSync();
      return;
    })() : (() => {
clearQueuedReadingSync();
((shouldPullFollowBuffer(demandState, lastViewState)) ? (() => {
      requestCurrentViewportSync();
    })() : undefined);
})();
})();
};

  const handleServerMessage = (message: BridgeServerMessage) => {
return (message.type === 'connected') ? (() => {
      head = null;
      lastBufferSyncKey = '';
      lastHeadRequestAt = 0;
      ((connectionPlaneMode !== 'control-only' && activityMode === 'active') ? (() => {
        startHeadTick();
      })() : undefined);
      requestCurrentHead({ force: true });
      return;
    })() : (message.type === 'buffer-head') ? (() => {
const previousHead = head;
head = normalizeHead(message.payload);
const localRevision = Math.max(0, Math.floor(state.buffer.canonicalBuffer.revision || 0));
const revisionResetDetected = head.revision > 0 && localRevision > 0 && head.revision < localRevision;
return (revisionResetDetected) ? (() => {
        pendingRevisionReset = true;
        lastBufferSyncKey = '';
        syncState();
        requestCurrentViewportSync({ force: true });
        return;
      })() : (() => {
((previousHead && previousHead.revision !== head.revision) ? (() => {
        lastBufferSyncKey = '';
      })() : undefined);
syncState();
((lastViewState.mode === 'follow') ? (() => {
        applyViewportDemand();
      })() : undefined);
return;
})();
})() : (() => {
((message.type === 'buffer-sync') ? (() => {
      const localRevision = Math.max(0, Math.floor(state.buffer.canonicalBuffer.revision || 0));
      const incomingRevision = Math.max(0, Math.floor(message.payload.revision || 0));
      ((incomingRevision > 0 && localRevision > 0 && incomingRevision < localRevision) ? (() => {
        const hasPayloadContent =
          (Array.isArray(message.payload.lines) && message.payload.lines.length > 0)
          || message.payload.endIndex > message.payload.startIndex
          || incomingRevision === head?.revision;
        ((hasPayloadContent) ? (() => {
          bufferStore.reset();
          pendingRevisionReset = false;
        })() : undefined);
      })() : (() => { ((pendingRevisionReset && incomingRevision >= localRevision) ? (() => {
        pendingRevisionReset = false;
      })() : undefined); })());
    })() : undefined);
const applied = bufferStore.applyServerMessage(message);
((applied && lastViewState.mode === 'follow') ? (() => {
      const demandState = buildWorkerSyncState(state, head);
      ((shouldPullFollowBuffer(demandState, lastViewState)) ? (() => {
        requestCurrentViewportSync();
      })() : undefined);
    })() : undefined);
})();
};

  const unsubscribeBridgeTransport = bridgeTransport.subscribe(syncState);
  const unsubscribeLocalTransport = localTransport.subscribe(syncState);
  const unsubscribeBuffer = bufferStore.subscribe(syncState);

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connectRemote: (host, options) => {
const nextPlaneMode = options?.mode ?? 'terminal';
const nextSignature = `${nextPlaneMode}:${buildRuntimeRequestSignature(host)}`;
const currentConnection = bridgeTransport.getState();
return (!options?.force
        && nextSignature
        && nextSignature === lastRequestedSignature
        && (currentConnection.status === 'connecting' || currentConnection.status === 'connected')) ? (() => {
        return;
      })() : (() => {
((options?.force) ? (() => {
        activeTransport.disconnect();
      })() : undefined);
connectionPlaneMode = nextPlaneMode;
lastRequestedSignature = nextSignature;
lastBufferSyncKey = '';
lastHeadRequestAt = 0;
pendingRevisionReset = false;
head = null;
clearQueuedReadingSync();
stopHeadTick();
activeTransport = bridgeTransport;
bufferStore.reset();
localTransport.disconnect();
bridgeTransport.connect(host, {
        onServerMessage: handleServerMessage,
      }, { mode: nextPlaneMode });
startHeadTick();
})();
},
    connectLocalTmux: (target, options) => {
const nextSignature = JSON.stringify({ localTmux: target.sessionName });
const currentConnection = localTransport.getState();
return (!options?.force
        && nextSignature
        && nextSignature === lastRequestedSignature
        && (currentConnection.status === 'connecting' || currentConnection.status === 'connected')) ? (() => {
        return;
      })() : (() => {
((options?.force) ? (() => {
        activeTransport.disconnect();
      })() : undefined);
connectionPlaneMode = 'terminal';
lastRequestedSignature = nextSignature;
lastBufferSyncKey = '';
lastHeadRequestAt = 0;
pendingRevisionReset = false;
head = null;
clearQueuedReadingSync();
bridgeTransport.disconnect();
activeTransport = localTransport;
bufferStore.reset();
state = {
        ...state,
        schedule: buildEmptyScheduleState(target.sessionName),
        head: null,
      };
localTransport.connect(target, {
        onServerMessage: handleServerMessage,
      });
startHeadTick();
})();
},
    disconnect: () => {
      clearQueuedReadingSync();
      stopHeadTick();
      head = null;
      lastHeadRequestAt = 0;
      lastBufferSyncKey = '';
      pendingRevisionReset = false;
      bridgeTransport.disconnect();
      localTransport.disconnect();
      syncState();
    },
    setActivityMode: (mode) => {
activityMode = mode;
bridgeTransport.setActivityMode(mode);
localTransport.setActivityMode(mode);
return (mode === 'active') ? (() => {
        startHeadTick();
        requestCurrentHead({ force: true });
        applyViewportDemand();
        return;
      })() : (() => {
stopHeadTick();
clearQueuedReadingSync();
})();
},
    updateViewport: (viewState) => {
const normalizedViewState = normalizeViewState(viewState);
const previousKey = JSON.stringify(lastViewState);
const nextKey = JSON.stringify(normalizedViewState);
return (previousKey === nextKey) ? (() => {
        return;
      })() : (() => {
lastViewState = normalizedViewState;
applyViewportDemand();
})();
},
    requestScheduleList: (sessionName) => {
      bridgeTransport.requestScheduleList(sessionName);
    },
    upsertScheduleJob: (job) => {
      bridgeTransport.upsertScheduleJob(job);
    },
    deleteScheduleJob: (jobId) => {
      bridgeTransport.deleteScheduleJob(jobId);
    },
    toggleScheduleJob: (jobId, enabled) => {
      bridgeTransport.toggleScheduleJob(jobId, enabled);
    },
    runScheduleJobNow: (jobId) => {
      bridgeTransport.runScheduleJobNow(jobId);
    },
    sendInput: (data) => {
      activeTransport.sendInput(data);
      requestCurrentHead({ force: true });
    },
    pasteImage: (payload) => activeTransport.pasteImage(payload),
    resizeTerminal: (cols, rows) => {
      activeTransport.resizeTerminal(cols, rows);
      lastViewState = {
        ...lastViewState,
        viewportRows: Math.max(1, Math.floor(rows || lastViewState.viewportRows || 24)),
      };
      lastBufferSyncKey = '';
      requestCurrentHead({ force: true });
      applyViewportDemand();
    },
    requestRemoteScreenshot: (opts) => {
return (activeTransport !== bridgeTransport) ? (() => {
        opts.onError(new Error('Remote screenshot only available for bridge connections'));
        return false;
      })() : (() => {
return bridgeTransport.requestRemoteScreenshot(opts);
})();
},
    sendRawJson: (message) => {
      return bridgeTransport.sendRawJson(message);
    },
    onFileTransferMessage: (handler) => {
      return bridgeTransport.onFileTransferMessage(handler);
    },
    onServerMessage: (handler) => {
      return bridgeTransport.onServerMessage(handler);
    },
    dispose: () => {
      clearQueuedReadingSync();
      stopHeadTick();
      unsubscribeBridgeTransport();
      unsubscribeLocalTransport();
      unsubscribeBuffer();
      bridgeTransport.dispose();
      localTransport.dispose();
      listeners.clear();
    },
  };
}

function subscribeNoop() {
  return () => {};
}

function getEmptySnapshot() {
  return EMPTY_RUNTIME_STATE;
}

export function useTerminalRuntimeState(runtime: TerminalRuntimeController | null | undefined) {
  return useSyncExternalStore(
    runtime ? runtime.subscribe : subscribeNoop,
    runtime ? runtime.getState : getEmptySnapshot,
    getEmptySnapshot,
  );
}

export type { ActiveBridgeTargetState, TerminalConnectionState, BridgeTransportController, TerminalBufferStore };
