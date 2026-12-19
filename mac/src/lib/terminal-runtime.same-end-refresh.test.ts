// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BridgeServerMessage, BufferSyncRequestPayload, TerminalBufferPayload } from '@zterm/shared';
import { createTerminalRuntime } from './terminal-runtime';

type LocalTmuxHandler = (message: BridgeServerMessage) => void;

const localTmuxHarness = vi.hoisted(() => ({
  state: {
    status: 'idle',
    error: '',
    connectedSessionId: '',
    title: '',
    activeTarget: null,
  } as any,
  handler: undefined as LocalTmuxHandler | undefined,
  syncRequests: [] as BufferSyncRequestPayload[],
  headRequests: 0,
  connectCalls: 0,
  disconnectCalls: 0,
}));

vi.mock('./bridge-transport', () => ({
  createIdleConnectionState: () => ({
    status: 'idle',
    error: '',
    connectedSessionId: '',
    title: '',
    activeTarget: null,
  }),
  createBridgeTransportController: () => ({
    getState: () => ({
      status: 'idle',
      error: '',
      connectedSessionId: '',
      title: '',
      activeTarget: null,
    }),
    getScheduleState: () => ({ sessionName: '', jobs: [], loading: false }),
    subscribe: () => () => {},
    connect: vi.fn(),
    disconnect: vi.fn(),
    setActivityMode: vi.fn(),
    requestBufferHead: vi.fn(),
    requestBufferSync: vi.fn(),
    requestScheduleList: vi.fn(),
    upsertScheduleJob: vi.fn(),
    deleteScheduleJob: vi.fn(),
    toggleScheduleJob: vi.fn(),
    runScheduleJobNow: vi.fn(),
    sendInput: vi.fn(),
    pasteImage: () => false,
    resizeTerminal: vi.fn(),
    dispose: vi.fn(),
    requestRemoteScreenshot: () => false,
    sendRawJson: () => false,
    onFileTransferMessage: () => () => {},
  }),
}));

vi.mock('./local-tmux-transport', () => ({
  createLocalTmuxTransportController: () => ({
    getState: () => localTmuxHarness.state,
    subscribe: () => () => {},
    connect: (_target: { sessionName: string }, handlers?: { onServerMessage?: LocalTmuxHandler }) => {
      localTmuxHarness.connectCalls += 1;
      localTmuxHarness.handler = handlers?.onServerMessage;
      localTmuxHarness.state = {
        status: 'connected',
        error: '',
        connectedSessionId: 'zterm',
        title: 'zterm',
        activeTarget: { sessionName: 'zterm' },
      };
      localTmuxHarness.handler?.({ type: 'connected', payload: { sessionId: 'zterm' } });
    },
    disconnect: () => {
      localTmuxHarness.disconnectCalls += 1;
    },
    setActivityMode: vi.fn(),
    requestBufferHead: () => {
      localTmuxHarness.headRequests += 1;
    },
    requestBufferSync: (payload: BufferSyncRequestPayload) => {
      localTmuxHarness.syncRequests.push(payload);
    },
    sendInput: vi.fn(),
    pasteImage: () => false,
    resizeTerminal: vi.fn(),
    dispose: vi.fn(),
  }),
}));

function makeBufferPayload(revision: number, lines: string[]): TerminalBufferPayload {
  return {
    revision,
    startIndex: 50,
    endIndex: 70,
    availableStartIndex: 50,
    availableEndIndex: 70,
    cols: 80,
    rows: 24,
    cursorKeysApp: false,
    lines: lines.map((text, offset) => ({ i: 50 + offset, t: text })),
  };
}

function emit(message: BridgeServerMessage) {
  localTmuxHarness.handler?.(message);
}

describe('terminal runtime same-end refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localTmuxHarness.state = {
      status: 'idle',
      error: '',
      connectedSessionId: '',
      title: '',
      activeTarget: null,
    };
    localTmuxHarness.handler = undefined;
    localTmuxHarness.syncRequests = [];
    localTmuxHarness.headRequests = 0;
    localTmuxHarness.connectCalls = 0;
    localTmuxHarness.disconnectCalls = 0;
  });

  it('requests a fresh body sync when head revision changes but latestEndIndex stays unchanged', () => {
    const runtime = createTerminalRuntime();
    runtime.connectLocalTmux({ sessionName: 'zterm' });
    runtime.updateViewport({ mode: 'follow', viewportEndIndex: 70, viewportRows: 20 });

    emit({
      type: 'buffer-head',
      payload: {
        sessionId: 'zterm',
        revision: 1,
        latestEndIndex: 70,
        availableStartIndex: 50,
        availableEndIndex: 70,
      },
    });
    expect(localTmuxHarness.syncRequests.length).toBeGreaterThanOrEqual(1);

    emit({ type: 'buffer-sync', payload: makeBufferPayload(1, ['old tail']) });
    const firstRequest = localTmuxHarness.syncRequests.at(-1);
    localTmuxHarness.syncRequests = [];

    emit({
      type: 'buffer-head',
      payload: {
        sessionId: 'zterm',
        revision: 2,
        latestEndIndex: 70,
        availableStartIndex: 50,
        availableEndIndex: 70,
      },
    });

    expect(localTmuxHarness.syncRequests).toHaveLength(1);
    expect(localTmuxHarness.syncRequests[0]).toMatchObject({
      requestStartIndex: firstRequest?.requestStartIndex,
      requestEndIndex: firstRequest?.requestEndIndex,
      targetHeadRevision: 2,
    });
    runtime.dispose();
  });

  it('does not duplicate body sync requests for the same head revision and same window', () => {
    const runtime = createTerminalRuntime();
    runtime.connectLocalTmux({ sessionName: 'zterm' });
    runtime.updateViewport({ mode: 'follow', viewportEndIndex: 70, viewportRows: 20 });

    const head: BridgeServerMessage = {
      type: 'buffer-head',
      payload: {
        sessionId: 'zterm',
        revision: 1,
        latestEndIndex: 70,
        availableStartIndex: 50,
        availableEndIndex: 70,
      },
    };
    emit(head);
    localTmuxHarness.syncRequests = [];
    emit(head);

    expect(localTmuxHarness.syncRequests).toHaveLength(0);
    runtime.dispose();
  });

  it('passes renderer missing ranges through reading repair sync requests', () => {
    const runtime = createTerminalRuntime();
    runtime.connectLocalTmux({ sessionName: 'zterm' });

    emit({
      type: 'buffer-head',
      payload: {
        sessionId: 'zterm',
        revision: 3,
        latestEndIndex: 120,
        availableStartIndex: 50,
        availableEndIndex: 120,
      },
    });
    emit({ type: 'buffer-sync', payload: makeBufferPayload(3, Array.from({ length: 20 }, (_, index) => `line ${index}`)) });
    localTmuxHarness.syncRequests = [];

    runtime.updateViewport({
      mode: 'reading',
      viewportEndIndex: 70,
      viewportRows: 20,
      missingRanges: [{ startIndex: 55, endIndex: 60 }],
    });
    vi.advanceTimersByTime(30);

    expect(localTmuxHarness.syncRequests).toHaveLength(1);
    expect(localTmuxHarness.syncRequests[0]).toMatchObject({
      requestEndIndex: 70,
      targetHeadRevision: 3,
      missingRanges: [{ startIndex: 55, endIndex: 60 }],
    });
    runtime.dispose();
  });

  it('recovers from daemon restart revision reset without freezing stale lines', () => {
    const runtime = createTerminalRuntime();
    runtime.connectLocalTmux({ sessionName: 'zterm' });
    runtime.updateViewport({ mode: 'follow', viewportEndIndex: 70, viewportRows: 20 });

    emit({
      type: 'buffer-head',
      payload: {
        sessionId: 'zterm',
        revision: 500,
        latestEndIndex: 70,
        availableStartIndex: 50,
        availableEndIndex: 70,
      },
    });
    emit({ type: 'buffer-sync', payload: makeBufferPayload(500, ['stale line before restart']) });
    expect(runtime.getState().buffer.canonicalBuffer.revision).toBe(500);

    localTmuxHarness.syncRequests = [];
    localTmuxHarness.headRequests = 0;

    // Simulate reconnect to restarted daemon whose mirror revision starts at 1
    emit({ type: 'connected', payload: { sessionId: 'zterm-restarted' } });
    expect(localTmuxHarness.headRequests).toBe(1);
    // Do not wipe visible buffer before replacement arrives
    expect(runtime.getState().buffer.canonicalBuffer.revision).toBe(500);

    emit({
      type: 'buffer-head',
      payload: {
        sessionId: 'zterm-restarted',
        revision: 1,
        latestEndIndex: 55,
        availableStartIndex: 50,
        availableEndIndex: 55,
      },
    });
    expect(localTmuxHarness.syncRequests).toHaveLength(1);
    expect(localTmuxHarness.syncRequests[0]).toMatchObject({ targetHeadRevision: 1 });

    emit({
      type: 'buffer-sync',
      payload: {
        revision: 1,
        startIndex: 50,
        endIndex: 55,
        availableStartIndex: 50,
        availableEndIndex: 55,
        cols: 80,
        rows: 24,
        cursorKeysApp: false,
        lines: [{ i: 50, t: 'fresh line after restart' }],
      },
    });
    expect(runtime.getState().buffer.canonicalBuffer.revision).toBe(1);
    const firstLineText = (runtime.getState().buffer.canonicalBuffer.lines[0] ?? [])
      .map((cell) => String.fromCodePoint(cell.char))
      .join('')
      .trim();
    expect(firstLineText).toBe('fresh line after restart');
    runtime.dispose();
  });

  it('forces disconnect and reconnect on connectLocalTmux with force true even when already connected', () => {
    const runtime = createTerminalRuntime();
    runtime.connectLocalTmux({ sessionName: 'zterm' });
    expect(localTmuxHarness.connectCalls).toBe(1);

    // Without force: ignored because status is already connected
    runtime.connectLocalTmux({ sessionName: 'zterm' });
    expect(localTmuxHarness.connectCalls).toBe(1);

    // With force: tears down active transport and reconnects
    const disconnectsBeforeForce = localTmuxHarness.disconnectCalls;
    runtime.connectLocalTmux({ sessionName: 'zterm' }, { force: true });
    expect(localTmuxHarness.disconnectCalls).toBeGreaterThan(disconnectsBeforeForce);
    expect(localTmuxHarness.connectCalls).toBe(2);
    runtime.dispose();
  });
});
