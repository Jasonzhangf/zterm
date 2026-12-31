import { describe, expect, it } from 'vitest';
import {
  TERMINAL_MUX_PROTOCOL_VERSION,
  TERMINAL_MUX_BULK_CHANNEL_LABEL,
  buildTerminalMuxChannelBinary,
  buildTerminalMuxChannelMessage,
  buildTerminalMuxHello,
  buildTerminalMuxPing,
  buildTerminalMuxTargetMessage,
  classifyTerminalMuxClientFrameLane,
  classifyTerminalMuxClientMessage,
  decodeWireJsonObject,
  decodeWireJsonText,
  encodeWireJsonFrame,
  parseTerminalMuxClientFrame,
  parseTerminalMuxServerFrame,
  parseWireTypedMessage,
  sendBridgeClientMessage,
  sendTerminalMuxClientFrame,
  isTerminalMuxDebugClientMessageType,
  isTerminalMuxChannelClientMessage,
  isTerminalMuxClientFrame,
  isTerminalMuxServerFrame,
  type TerminalMuxChannelClientMessage,
  type TerminalMuxTargetClientMessage,
  type TerminalSessionCatalogEntry,
  FILE_TRANSFER_WIRE_CHUNK_BYTES,
  FILE_TRANSFER_WIRE_FRAME_MAX_CHARS,
  getRemoteWindowMediaPlanContract,
  getRemoteWindowMediaPlanV2Contract,
  isRemoteWindowCloseRequestPayload,
  isRemoteWindowCloseResultPayload,
  isRemoteWindowStreamStartRequestV2,
  REMOTE_WINDOW_STREAM_ANSWER_CANCELLED_CODE,
} from './protocol';
import {
  buildTerminalMuxCapabilities,
  buildTerminalMuxError,
  buildTerminalMuxReady,
  buildTerminalMuxServerChannelMessage,
  buildTerminalMuxServerTargetMessage,
} from './testing/mux-frames';

describe('target image upload envelopes', () => {
  const messages = [
    { type: 'file-upload-start', payload: { requestId: 'upload-1', targetDir: 'zterm-paste-staging', fileName: 'upload.bin', fileSize: 4, chunkCount: 1 } },
    { type: 'file-upload-chunk', payload: { requestId: 'upload-1', chunkIndex: 0, dataBase64: 'iVBORw==' } },
    { type: 'file-upload-end', payload: { requestId: 'upload-1' } },
    { type: 'paste-image-from-upload', payload: { requestId: 'upload-1' } },
  ] satisfies TerminalMuxTargetClientMessage[];

  it.each(messages)('accepts explicit target and existing terminal envelopes for $type', (message) => {
    const target = buildTerminalMuxTargetMessage(message);
    expect(isTerminalMuxClientFrame(target)).toBe(true);
    expect(isTerminalMuxClientFrame(buildTerminalMuxChannelMessage('terminal-1', message))).toBe(true);
    expect(classifyTerminalMuxClientMessage(message)).toBe('channel');
    expect(classifyTerminalMuxClientFrameLane(target)).toBe(message.type === 'paste-image-from-upload' ? 'control' : 'bulk');
    expect(isTerminalMuxClientFrame({ ...target, payload: { message: { ...message, payload: { ...message.payload, requestId: '' } } } })).toBe(false);
  });

  it('rejects malformed target chunks and terminal input in the target envelope', () => {
    expect(isTerminalMuxClientFrame({ type: 'mux-target-message', payload: {
      message: { type: 'file-upload-chunk', payload: { requestId: 'upload-1', chunkIndex: -1, dataBase64: 'abc' } },
    } })).toBe(false);
    expect(isTerminalMuxClientFrame({ type: 'mux-target-message', payload: {
      message: { type: 'input', payload: { data: 'x' } },
    } })).toBe(false);
  });
});

describe('remote-window media plan contract', () => {
  it('defines versioned start-required lane roles for single and composite streams', () => {
    expect(getRemoteWindowMediaPlanContract('single-focus')).toEqual({
      id: 'single-focus',
      version: 1,
      lanes: [{ role: 'focus', requiredForStart: true }],
    });
    expect(getRemoteWindowMediaPlanContract('overview-plus-focus')).toEqual({
      id: 'overview-plus-focus',
      version: 1,
      lanes: [
        { role: 'focus', requiredForStart: true },
        { role: 'overview', requiredForStart: true },
      ],
    });
  });

  it('locks sender-owned v2 start and answer messages without a client offer', () => {
    const request: import('./protocol').RemoteWindowStreamStartRequestV2Payload = {
      requestId: 'start-v2-1',
      streamId: 'stream-v2-1',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      target: {
        streamTargetId: 'target-v2-1',
        videoTarget: {
          kind: 'app-window',
          appBundleId: 'com.example.Terminal',
          pid: 1,
          windowId: 'window-1',
          title: 'Terminal',
          windowBoundsTopLeftPx: { x: 0, y: 0, width: 640, height: 480 },
          cropRectTopLeftPx: { x: 0, y: 0, width: 640, height: 480 },
        },
        inputTarget: { kind: 'app-window' },
        streamMode: 'interactive',
        focusPolicy: 'bring-to-focus',
        inputRoute: 'os-event',
        capture: {
          source: 'ScreenCaptureKit',
          coordinateSpace: 'macos-top-left-px',
          scale: 1,
          createdAt: '2026-08-31T00:00:00.000Z',
        },
      },
      videoProfile: {
        preference: 'smooth',
        maxBitrateBps: 4_000_000,
        maxFrameRateFps: 30,
        maxCaptureWidth: 1280,
        maxCaptureHeight: 720,
        maxFrameAgeMs: 100,
        interactionActive: false,
        overviewMaxBitrateBps: 0,
        overviewMaxFrameRateFps: 0,
      },
    };
    expect(request).not.toHaveProperty('offer');
    const answer: import('./protocol').RemoteWindowStreamAnswerV2Payload = {
      requestId: request.requestId,
      streamId: request.streamId,
      mediaPlanVersion: 2,
      answer: { type: 'answer', sdp: 'v=0' },
    };
    expect(answer.mediaPlanVersion).toBe(2);
    expect(isRemoteWindowStreamStartRequestV2(request)).toBe(true);
    expect(isRemoteWindowStreamStartRequestV2({ ...request, mediaPlanVersion: 1 })).toBe(false);
    expect(isRemoteWindowStreamStartRequestV2({ ...request, offer: { type: 'offer', sdp: 'v=0' } })).toBe(false);
    expect(isRemoteWindowStreamStartRequestV2({ ...request, streamId: '' })).toBe(false);
  });

  it('exposes the same lane topology under media plan version 2', () => {
    expect(getRemoteWindowMediaPlanV2Contract('overview-plus-focus')).toEqual({
      id: 'overview-plus-focus',
      version: 2,
      lanes: [
        { role: 'focus', requiredForStart: true },
        { role: 'overview', requiredForStart: true },
      ],
    });
  });
});

describe('remote-window lifecycle wire contract', () => {
  it('binds the typed stop cleanup result to the shared protocol owner', () => {
    const statuses: import('./protocol').RemoteWindowStreamCleanupStatus[] = [
      'released',
      'cleanup_failed',
      'failed',
      'unverified',
      'absent',
    ];
    expect(statuses).toEqual(['released', 'cleanup_failed', 'failed', 'unverified', 'absent']);
    const cleanup: import('./protocol').RemoteWindowStreamCleanupResult = {
      status: 'cleanup_failed',
      remainingResources: ['input:stream-1'],
      errors: [{ resource: 'input:stream-1', code: 'release_failed', message: 'native up unobserved' }],
    };
    const status: import('./protocol').RemoteWindowStreamStatusPayload = {
      requestId: 'request-1',
      streamId: 'stream-1',
      phase: 'stopped',
      cleanup,
    };
    expect(status.cleanup).toEqual(cleanup);
    expect(cleanup.errors[0]?.resource).toBe('input:stream-1');
  });

  it('exposes the typed pending-answer cancellation code', () => {
    expect(REMOTE_WINDOW_STREAM_ANSWER_CANCELLED_CODE).toBe('remote_window_stream_answer_cancelled');
  });

  it('validates the typed close request identity', () => {
    const request = { requestId: 'r1', sessionId: 's1', streamId: 'w1', targetId: 'app-window:1:2' };
    expect(isRemoteWindowCloseRequestPayload(request)).toBe(true);
    expect(isRemoteWindowCloseRequestPayload({ ...request, targetId: '' })).toBe(false);
    expect(isRemoteWindowCloseRequestPayload({ ...request, streamId: undefined })).toBe(false);
    expect(isRemoteWindowCloseRequestPayload(null)).toBe(false);
    expect(isRemoteWindowCloseRequestPayload({ requestId: 'r1' })).toBe(false);
  });

  it('validates the typed close result statuses and rejects unknown statuses', () => {
    const result = {
      requestId: 'r1',
      sessionId: 's1',
      streamId: 'w1',
      targetId: 'app-window:1:2',
      status: 'closed' as const,
    };
    expect(isRemoteWindowCloseResultPayload(result)).toBe(true);
    for (const status of ['closed', 'not_closed', 'unverified', 'failed', 'unsupported'] as const) {
      expect(isRemoteWindowCloseResultPayload({ ...result, status })).toBe(true);
    }
    expect(isRemoteWindowCloseResultPayload({ ...result, status: 'blocked' })).toBe(false);
    expect(isRemoteWindowCloseResultPayload({ ...result, status: undefined })).toBe(false);
  });

  it('keeps the close request and result on the shared bridge message unions', () => {
    const request: import('./protocol').BridgeClientMessage = {
      type: 'remote-window-close-request',
      payload: { requestId: 'r1', sessionId: 's1', streamId: 'w1', targetId: 'app-window:1:2' },
    };
    const result: import('./protocol').BridgeServerMessage = {
      type: 'remote-window-close-result',
      payload: {
        requestId: 'r1',
        sessionId: 's1',
        streamId: 'w1',
        targetId: 'app-window:1:2',
        status: 'unsupported',
        error: 'os-event route required',
      },
    };
    expect(request.type).toBe('remote-window-close-request');
    expect(result.type).toBe('remote-window-close-result');
  });
});

describe('terminal mux protocol contract', () => {
  it('builds the only target-level mux ping envelope', () => {
    expect(buildTerminalMuxPing(1234)).toEqual({
      type: 'mux-ping',
      payload: { sentAt: 1234 },
    });
    expect(isTerminalMuxClientFrame(buildTerminalMuxPing(1234))).toBe(true);
    expect(() => buildTerminalMuxPing(Number.NaN)).toThrow(
      'terminal mux ping sentAt must be a non-negative safe integer',
    );
    expect(() => buildTerminalMuxPing(1234.9)).toThrow(
      'terminal mux ping sentAt must be a non-negative safe integer',
    );
    expect(() => buildTerminalMuxPing(-1)).toThrow(
      'terminal mux ping sentAt must be a non-negative safe integer',
    );
    expect(() => buildTerminalMuxPing(Number.MAX_SAFE_INTEGER + 1)).toThrow(
      'terminal mux ping sentAt must be a non-negative safe integer',
    );
  });

  it('builds and validates hello / ready frames with explicit version and capabilities', () => {
    const hello = buildTerminalMuxHello('android-client-1');
    expect(hello).toEqual({
      type: 'mux-hello',
      payload: {
        version: TERMINAL_MUX_PROTOCOL_VERSION,
        clientInstanceId: 'android-client-1',
      },
    });
    expect(isTerminalMuxClientFrame(hello)).toBe(true);
    expect(isTerminalMuxClientFrame({
      type: 'mux-hello',
      payload: { version: 2, clientInstanceId: 'android-client-1' },
    })).toBe(false);

    const ready = buildTerminalMuxReady({
      daemonHostId: 'daemon-a',
      capabilities: buildTerminalMuxCapabilities({
        relayPeerResume: {
          version: 1,
          idleTimeoutMs: 120000,
        },
      }),
    });
    expect(isTerminalMuxServerFrame(ready)).toBe(true);
    if (ready.type !== 'mux-ready') {
      throw new Error(`expected mux-ready, received ${ready.type}`);
    }
    expect(ready.payload.capabilities).toMatchObject({
      version: TERMINAL_MUX_PROTOCOL_VERSION,
      channelEnvelope: true,
      targetMessages: true,
      boundedBodyScheduler: true,
      relayPeerResume: {
        version: 1,
        idleTimeoutMs: 120000,
      },
    });
  });

  it('classifies client frames by transport lane', () => {
    expect(classifyTerminalMuxClientFrameLane({ type: 'mux-channel-binary' })).toBe('bulk');
    expect(classifyTerminalMuxClientFrameLane({
      type: 'mux-channel-message',
      payload: { message: { type: 'buffer-sync' } },
    })).toBe('bulk');
    expect(classifyTerminalMuxClientFrameLane({
      type: 'mux-channel-message',
      payload: { message: { type: 'input' } },
    })).toBe('control');
    expect(classifyTerminalMuxClientFrameLane({ type: 'mux-hello' })).toBe('control');
  });

  it('classifies target, channel, and legacy messages without hidden fallback', () => {
    expect(classifyTerminalMuxClientMessage({ type: 'list-sessions' })).toBe('target');
    expect(classifyTerminalMuxClientMessage({ type: 'tmux-update-session-ttl' })).toBe('target');
    expect(classifyTerminalMuxClientMessage({ type: 'tmux-kill-session' })).toBe('target');
    expect(classifyTerminalMuxClientMessage({ type: 'remote-window-move-app-to-display-request' })).toBe('target');
    expect(classifyTerminalMuxClientMessage({ type: 'remote-window-stage-relayout-request' })).toBe('target');
    expect(classifyTerminalMuxClientMessage({ type: 'remote-audio-start' })).toBe('target');
    expect(classifyTerminalMuxClientMessage({ type: 'input' })).toBe('channel');
    expect(isTerminalMuxDebugClientMessageType('debug-log')).toBe(true);
    expect(isTerminalMuxDebugClientMessageType('debug-snapshot')).toBe(true);
    expect(classifyTerminalMuxClientMessage({ type: 'debug-log' } as never)).toBe('observability');
    expect(classifyTerminalMuxClientMessage({ type: 'debug-snapshot' } as never)).toBe('observability');
    expect(classifyTerminalMuxClientMessage({ type: 'remote-window-input' })).toBe('channel');
    expect(classifyTerminalMuxClientMessage({ type: 'session-open' })).toBe('legacy');
    expect(classifyTerminalMuxClientMessage({ type: 'connect' })).toBe('legacy');
    expect(classifyTerminalMuxClientMessage({ type: 'unknown-terminal-message' } as never)).toBe('invalid');
  });

  it('validates channel client messages through the registered protocol contract', () => {
    expect(isTerminalMuxChannelClientMessage({ type: 'input', payload: 'x' })).toBe(true);
    expect(isTerminalMuxChannelClientMessage({})).toBe(false);
    expect(isTerminalMuxChannelClientMessage({ payload: 'x' })).toBe(false);
    expect(isTerminalMuxChannelClientMessage({ type: 7, payload: 'x' })).toBe(false);
    expect(isTerminalMuxChannelClientMessage({ type: 'unknown-terminal-message' })).toBe(false);
    expect(isTerminalMuxChannelClientMessage(null)).toBe(false);
  });

  it('rejects debug observability messages from the mux channel without throwing from the frame predicate', () => {
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-a',
        message: { type: 'debug-log' },
      },
    })).toBe(false);
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-a',
        message: { type: 'debug-snapshot' },
      },
    })).toBe(false);
  });

  it('wraps session-bound payloads in channel envelopes and rejects target payloads there', () => {
    const inputMessage = {
      type: 'input',
      payload: 'ls\n',
    } satisfies TerminalMuxChannelClientMessage;

    const frame = buildTerminalMuxChannelMessage('channel-main', inputMessage);
    expect(frame).toEqual({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-main',
        message: inputMessage,
      },
    });
    expect(isTerminalMuxClientFrame(frame)).toBe(true);

    const targetMessage = {
      type: 'list-sessions',
    } satisfies TerminalMuxTargetClientMessage;

    expect(() => buildTerminalMuxChannelMessage(
      'channel-main',
      targetMessage as unknown as TerminalMuxChannelClientMessage,
    )).toThrow(/cannot carry list-sessions/);
    expect(buildTerminalMuxTargetMessage(targetMessage)).toEqual({
      type: 'mux-target-message',
      payload: {
        message: targetMessage,
      },
    });
  });

  it('routes typed terminal snapshot requests and results through mux target envelopes', () => {
    const catalogEntry = {
      name: 'work',
      backend: 'tmux',
      stableId: 'tmux:socket=/tmp/zterm.sock:server=1:session=$1:created=1',
    } satisfies TerminalSessionCatalogEntry;
    expect(catalogEntry.stableId).toContain('session=$1');

    const requestMessage = {
      type: 'terminal-snapshot-request',
      payload: {
        version: 1,
        backend: 'herdr',
        stableId: 'herdr:terminal=terminal-1:pane=pane-1',
        maxLines: 200,
      },
    } as const satisfies TerminalMuxTargetClientMessage;
    const request = buildTerminalMuxTargetMessage(requestMessage, 'snapshot-request-1');
    expect(classifyTerminalMuxClientMessage(requestMessage)).toBe('target');
    expect(isTerminalMuxClientFrame(request)).toBe(true);
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-a',
        message: requestMessage,
      },
    })).toBe(false);
    expect(isTerminalMuxClientFrame({
      type: 'terminal-snapshot-request',
      payload: requestMessage.payload,
    })).toBe(false);

    const head = {
      sessionId: 'session-1',
      revision: 7,
      latestEndIndex: 120,
      availableStartIndex: 0,
      availableEndIndex: 120,
    };
    const body = {
      revision: 7,
      startIndex: 0,
      endIndex: 120,
      cols: 80,
      rows: 24,
      cursorKeysApp: false,
      lines: [],
    };
    const resultPayloads = [
      {
        status: 'available',
        backend: 'tmux',
        stableId: 'tmux:socket=/tmp/zterm.sock:server=1:session=$1:created=1',
        head,
        body,
      },
      { status: 'unavailable', reason: 'mirror_not_ready' },
      { status: 'failed', code: 'session_identity_mismatch' },
    ] as const;
    // Compile-time target-server membership is checked here; runtime validation
    // is exercised below because the legacy server target predicate is permissive.
    const serverMessage = {
      type: 'terminal-snapshot-result',
      payload: resultPayloads[0],
    } satisfies import('./protocol').TerminalMuxTargetServerMessage;
    expect(serverMessage.type).toBe('terminal-snapshot-result');
    for (const [index, payload] of resultPayloads.entries()) {
      const message = {
        type: 'terminal-snapshot-result',
        payload,
      } as const satisfies import('./protocol').TerminalMuxTargetServerMessage;
      expect(isTerminalMuxServerFrame(
        buildTerminalMuxServerTargetMessage(message, 'snapshot-request-1'),
      ), `snapshot result ${index} (${payload.status})`).toBe(true);
      expect(isTerminalMuxServerFrame({
        type: 'mux-channel-message',
        payload: { channelId: 'channel-a', message },
      })).toBe(false);
      expect(() =>
        buildTerminalMuxServerChannelMessage('channel-a', message),
      ).toThrow('terminal mux channel message cannot carry terminal-snapshot-result');
      expect(isTerminalMuxServerFrame(message)).toBe(false);
    }
  });

  it('rejects malformed snapshot request and result payloads', () => {
    const validRequest = {
      type: 'terminal-snapshot-request',
      payload: {
        version: 1,
        backend: 'tmux',
        stableId: 'tmux:socket=/tmp/zterm.sock:server=1:session=$1:created=1',
        maxLines: 80,
      },
    };
    const invalidRequests = [
      { ...validRequest, payload: { ...validRequest.payload, version: 2 } },
      { ...validRequest, payload: { ...validRequest.payload, backend: 'zellij' } },
      { ...validRequest, payload: { ...validRequest.payload, stableId: '' } },
      { ...validRequest, payload: { ...validRequest.payload, stableId: '   ' } },
      { ...validRequest, payload: { ...validRequest.payload, maxLines: 0 } },
      { ...validRequest, payload: { ...validRequest.payload, maxLines: -1 } },
      { ...validRequest, payload: { ...validRequest.payload, maxLines: 1.5 } },
      { ...validRequest, payload: { ...validRequest.payload, maxLines: Number.NaN } },
    ];
    for (const message of invalidRequests) {
      expect(isTerminalMuxClientFrame({
        type: 'mux-target-message',
        payload: { requestId: 'snapshot-request-1', message },
      })).toBe(false);
    }

    const validAvailable = {
      status: 'available',
      backend: 'tmux',
      stableId: 'tmux:socket=/tmp/zterm.sock:server=1:session=$1:created=1',
      head: { sessionId: 'session-1', revision: 1, latestEndIndex: 4 },
      body: {
        revision: 1,
        startIndex: 0,
        endIndex: 4,
        cols: 80,
        rows: 24,
        cursorKeysApp: false,
        lines: [],
      },
    };
    const invalidResults = [
      { ...validAvailable, status: 'unknown' },
      { ...validAvailable, backend: 'zellij' },
      { ...validAvailable, stableId: '' },
      { ...validAvailable, head: null },
      { ...validAvailable, body: [] },
      { status: 'unavailable', reason: 'mirror_missing' },
      { status: 'failed', code: 'session_not_ready' },
    ];
    for (const payload of invalidResults) {
      expect(isTerminalMuxServerFrame({
        type: 'mux-target-message',
        payload: {
          requestId: 'snapshot-request-1',
          message: { type: 'terminal-snapshot-result', payload },
        },
      })).toBe(false);
    }
  });

  it('validates exact-existing open identity without changing legacy opens', () => {
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-open',
      payload: { channelId: 'channel-old', sessionName: 'work' },
    })).toBe(true);
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-open',
      payload: {
        channelId: 'channel-exact',
        sessionName: 'work',
        backend: 'tmux',
        expectedSessionIdentity: 'tmux:socket=/tmp/zterm.sock:server=1:session=$1:created=1',
        existingOnly: true,
      },
    })).toBe(true);
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-open',
      payload: {
        channelId: 'channel-exact',
        sessionName: 'work',
        expectedSessionIdentity: '   ',
        existingOnly: true,
      },
    })).toBe(false);
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-open',
      payload: {
        channelId: 'channel-exact',
        sessionName: 'work',
        expectedSessionIdentity: 'tmux:socket=/tmp/zterm.sock:server=1:session=$1:created=1',
        existingOnly: false,
      },
    })).toBe(false);
    expect(isTerminalMuxServerFrame({
      type: 'mux-channel-opened',
      payload: {
        channelId: 'channel-exact',
        sessionName: 'work',
        stableId: 'tmux:socket=/tmp/zterm.sock:server=1:session=$1:created=1',
      },
    })).toBe(true);
    expect(isTerminalMuxServerFrame({
      type: 'mux-channel-opened',
      payload: { channelId: 'channel-exact', sessionName: 'work', stableId: '' },
    })).toBe(false);
  });

  it('accepts only known channel client message envelopes', () => {
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-a',
        message: { type: 'input', payload: 'pwd\n' },
      },
    })).toBe(true);
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-a',
        message: { type: 'list-sessions' },
      },
    })).toBe(false);
    expect(isTerminalMuxClientFrame({
      type: 'input',
      payload: 'pwd\n',
    })).toBe(false);
  });

  it('wraps binary upload chunks with explicit channel identity', () => {
    const frame = buildTerminalMuxChannelBinary('channel-a', 'aGVsbG8=');
    expect(frame).toEqual({
      type: 'mux-channel-binary',
      payload: {
        channelId: 'channel-a',
        dataBase64: 'aGVsbG8=',
      },
    });
    expect(isTerminalMuxClientFrame(frame)).toBe(true);
    expect(isTerminalMuxClientFrame({
      type: 'mux-channel-binary',
      payload: {
        channelId: '',
        dataBase64: 'aGVsbG8=',
      },
    })).toBe(false);
  });

  it('wraps server-side session responses in channel envelopes without treating generic errors as target-only', () => {
    expect(buildTerminalMuxServerChannelMessage('channel-a', {
      type: 'error',
      payload: {
        message: 'resize requires an attached mirror',
        code: 'session_not_ready',
      },
    })).toEqual({
      type: 'mux-channel-message',
      payload: {
        channelId: 'channel-a',
        message: {
          type: 'error',
          payload: {
            message: 'resize requires an attached mirror',
            code: 'session_not_ready',
          },
        },
      },
    });
    expect(isTerminalMuxServerFrame(buildTerminalMuxServerTargetMessage({
      type: 'sessions',
      payload: { sessions: ['a', 'b'] },
    }))).toBe(true);
    expect(isTerminalMuxServerFrame(buildTerminalMuxServerTargetMessage({
      type: 'remote-window-move-app-to-display-result',
      payload: { requestId: 'move-1', ok: true, fullscreen: true },
    }))).toBe(true);
    expect(classifyTerminalMuxClientMessage({ type: 'remote-window-stream-heartbeat' })).toBe('target');
    expect(classifyTerminalMuxClientMessage({ type: 'remote-window-encoder-priority-request' })).toBe('target');
    expect(isTerminalMuxServerFrame({
      type: 'mux-target-message',
      payload: {
        message: {
          type: 'remote-window-atlas-layout',
          payload: { streamId: 's1' },
        },
      },
    })).toBe(true);
  });
});

describe('file transfer wire chunk contract', () => {
  it('keeps base64 file-transfer frames under the RTC-safe budget', () => {
    const raw = 'a'.repeat(FILE_TRANSFER_WIRE_CHUNK_BYTES);
    const dataBase64 = Buffer.from(raw, 'utf8').toString('base64');
    const frame = JSON.stringify({
      type: 'mux-channel-message',
      payload: {
        channelId: 'ch-1',
        message: {
          type: 'file-upload-chunk',
          payload: {
            requestId: 'ful-1',
            chunkIndex: 0,
            dataBase64,
          },
        },
      },
    });
    expect(FILE_TRANSFER_WIRE_CHUNK_BYTES).toBe(16 * 1024);
    expect(frame.length).toBeLessThanOrEqual(FILE_TRANSFER_WIRE_FRAME_MAX_CHARS);
  });

  it('registers file-open and file-hub-push-remote target and channel envelopes', () => {
    const openReq = {
      type: 'file-open-request',
      payload: { requestId: 'open-1', path: '/tmp/report.pdf' },
    } satisfies TerminalMuxTargetClientMessage;
    const pushReq = {
      type: 'file-hub-push-remote-request',
      payload: { requestId: 'push-1', path: '/tmp/report.pdf', targets: ['mac-mini'], sourceDevice: 'dev-a', message: 'hi' },
    } satisfies TerminalMuxTargetClientMessage;

    expect(isTerminalMuxClientFrame(buildTerminalMuxTargetMessage(openReq))).toBe(true);
    expect(isTerminalMuxClientFrame(buildTerminalMuxChannelMessage('ch-1', openReq))).toBe(true);
    expect(isTerminalMuxClientFrame(buildTerminalMuxTargetMessage(pushReq))).toBe(true);
    expect(isTerminalMuxClientFrame(buildTerminalMuxChannelMessage('ch-1', pushReq))).toBe(true);

    expect(isTerminalMuxClientFrame({
      type: 'mux-target-message',
      payload: { message: { type: 'file-open-request', payload: { requestId: 'open-2', path: '' } } },
    })).toBe(false);
    expect(isTerminalMuxClientFrame({
      type: 'mux-target-message',
      payload: { message: { type: 'file-hub-push-remote-request', payload: { requestId: 'push-2', path: '   ' } } },
    })).toBe(false);

    expect(isTerminalMuxServerFrame({
      type: 'mux-target-message',
      payload: { message: { type: 'file-open-response', payload: { requestId: 'open-1', ok: true, mode: 'opened', path: '/tmp/report.pdf' } } },
    })).toBe(true);
    expect(isTerminalMuxServerFrame({
      type: 'mux-target-message',
      payload: { message: { type: 'file-hub-push-remote-response', payload: { requestId: 'push-1', ok: true, item: { itemId: 'hub-1' } } } },
    })).toBe(true);

    const deleteReq = {
      type: 'file-hub-delete-request',
      payload: { requestId: 'del-1', itemId: 'hub-1', rootDir: '/tmp/hub', shareDirName: 'share' },
    } satisfies TerminalMuxTargetClientMessage;
    expect(isTerminalMuxClientFrame(buildTerminalMuxTargetMessage(deleteReq))).toBe(true);
    expect(isTerminalMuxClientFrame(buildTerminalMuxChannelMessage('ch-1', deleteReq))).toBe(true);
    expect(isTerminalMuxClientFrame({
      type: 'mux-target-message',
      payload: { message: { type: 'file-hub-delete-request', payload: { requestId: 'del-2', itemId: '   ' } } },
    })).toBe(false);
    expect(isTerminalMuxServerFrame({
      type: 'mux-target-message',
      payload: { message: { type: 'file-hub-delete-response', payload: { requestId: 'del-1', ok: true, removedId: 'hub-1', fileName: 'report.pdf' } } },
    })).toBe(true);
  });
});

describe('android host protocol extensions (backward compatible)', () => {
  it('accepts android-display targets with rotation and FLAG_SECURE metadata while keeping legacy manifests valid', () => {
    const legacyManifest: import('./protocol').RemoteWindowStreamTargetManifest = {
      streamTargetId: 'legacy-desktop-0',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.example.App',
        pid: 42,
        windowId: 'win-42',
        title: 'Legacy Window',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 720 },
      },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
      focusPolicy: 'bring-to-focus',
      inputRoute: 'os-event',
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 2,
        createdAt: '2026-12-25T00:00:00.000Z',
      },
    };
    expect(legacyManifest.displayRotationDeg).toBeUndefined();
    expect(legacyManifest.secureSurfaceBlocked).toBeUndefined();

    const androidManifest: import('./protocol').RemoteWindowStreamTargetManifest = {
      streamTargetId: 'android-display:0',
      displayRotationDeg: 90,
      secureSurfaceBlocked: true,
      videoTarget: {
        kind: 'android-display',
        appBundleId: 'com.zterm.android',
        pid: 0,
        windowId: '0',
        title: 'Android Display',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1080, height: 2400 },
      },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
      focusPolicy: 'no-focus-steal',
      inputRoute: 'os-event',
      capture: {
        source: 'AndroidMediaProjection',
        coordinateSpace: 'android-display-px',
        displayId: '0',
        scale: 1,
        createdAt: '2026-12-25T00:00:00.000Z',
      },
    };
    const surfaceControlManifest: import('./protocol').RemoteWindowStreamTargetManifest = {
      ...androidManifest,
      displayRotationDeg: 270,
      secureSurfaceBlocked: false,
      capture: {
        ...androidManifest.capture,
        source: 'AndroidSurfaceControl',
      },
    };

    expect(androidManifest.videoTarget.kind).toBe('android-display');
    expect(androidManifest.capture.source).toBe('AndroidMediaProjection');
    expect(androidManifest.capture.coordinateSpace).toBe('android-display-px');
    expect(androidManifest.displayRotationDeg).toBe(90);
    expect(androidManifest.secureSurfaceBlocked).toBe(true);
    expect(surfaceControlManifest.capture.source).toBe('AndroidSurfaceControl');
    expect(surfaceControlManifest.displayRotationDeg).toBe(270);
  });

  it('supports all AndroidAction input variants on RemoteWindowInputEventPayload', () => {
    const actions: import('./protocol').RemoteWindowAndroidAction[] = [
      'back',
      'home',
      'recents',
      'notifications',
      'quick-settings',
      'power',
      'lock',
      'volume-up',
      'volume-down',
      'rotate',
    ];
    for (const action of actions) {
      const payload: import('./protocol').RemoteWindowInputEventPayload = {
        streamId: 'android-stream-1',
        targetId: 'android-display:0',
        deliveryKind: 'action',
        event: {
          kind: 'android-action',
          action,
        },
      };
      expect(payload.event).toEqual({ kind: 'android-action', action });
    }
  });

  it('keeps legacy unlock payloads valid and accepts optional Android lock/unlock metadata', () => {
    const legacyStatus: import('./protocol').RemoteWindowUnlockStatusResponsePayload = {
      requestId: 'u-1',
      supported: true,
      locked: true,
      hasSavedCredential: false,
      autoUnlockEnabled: false,
      username: 'user',
    };
    expect(legacyStatus.lockState).toBeUndefined();
    expect(legacyStatus.circuitBroken).toBeUndefined();

    const androidStatus: import('./protocol').RemoteWindowUnlockStatusResponsePayload = {
      ...legacyStatus,
      lockState: 'locked-afu',
      unlockMethodsSupported: ['pin', 'password', 'pattern', 'swipe'],
      consecutiveFailures: 2,
      maxAttemptsBeforeCircuitBreak: 3,
      cooldownUntilMs: 123456,
      circuitBroken: false,
    };
    expect(androidStatus.lockState).toBe('locked-afu');
    expect(androidStatus.unlockMethodsSupported).toEqual(['pin', 'password', 'pattern', 'swipe']);

    const legacyReq: import('./protocol').RemoteWindowUnlockRequestPayload = {
      requestId: 'u-2',
      password: 'secret',
    };
    expect(legacyReq.unlockMethod).toBeUndefined();

    const androidPatternReq: import('./protocol').RemoteWindowUnlockRequestPayload = {
      requestId: 'u-3',
      unlockMethod: 'pattern',
      patternPath: [0, 1, 2, 5, 8],
      wakeScreenOnly: false,
    };
    expect(androidPatternReq.patternPath).toEqual([0, 1, 2, 5, 8]);
  });

  it('models AndroidHostCapabilityMetadata inside RelayRegisteredApp.metadata', () => {
    const metadata: import('./relay-directory').AndroidHostCapabilityMetadata = {
      hostTier: 'root',
      apiLevel: 34,
      unlockSupported: true,
      privacyScreenOffSupported: true,
      rootModuleInstalled: true,
      shellBackends: ['sh', 'su', 'tmux'],
      fullFsEnabled: false,
    };
    const app: import('./relay-directory').RelayRegisteredApp = {
      appId: 'zterm-android-host',
      instanceId: 'android-1',
      version: '0.1.6',
      protocolVersion: 1,
      status: 'online',
      capabilities: ['remote-window', 'file-hub', 'shell'],
      metadata: { ...metadata },
      updatedAt: '2026-12-25T00:00:00.000Z',
    };
    expect(app.metadata?.hostTier).toBe('root');
    expect(app.metadata?.apiLevel).toBe(34);
    expect(app.metadata?.fullFsEnabled).toBe(false);
  });
});

describe('wire json exit operators', () => {
  it('encodes and sends bridge client messages and terminal mux frames through one narrow waist', () => {
    const sent: string[] = [];
    const socket = { send: (data: string) => { sent.push(data); } };
    expect(encodeWireJsonFrame({ type: 'ping' })).toBe('{"type":"ping"}');
    sendBridgeClientMessage(socket, { type: 'ping' });
    sendTerminalMuxClientFrame(socket, buildTerminalMuxPing(42));
    expect(sent).toEqual([
      '{"type":"ping"}',
      '{"type":"mux-ping","payload":{"sentAt":42}}',
    ]);
  });

  it('decodes and validates wire json ingress frames symmetrically', () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode('{"type":"mux-ping","payload":{"sentAt":7}}');
    expect(decodeWireJsonText(bytes)).toBe('{"type":"mux-ping","payload":{"sentAt":7}}');
    expect(decodeWireJsonText(bytes.buffer)).toBe('{"type":"mux-ping","payload":{"sentAt":7}}');
    expect(decodeWireJsonText(123)).toBeNull();
    expect(decodeWireJsonObject('[1,2,3]')).toBeNull();
    expect(decodeWireJsonObject('{broken')).toBeNull();
    expect(parseWireTypedMessage('{"noType":true}')).toBeNull();
    expect(parseWireTypedMessage('{"type":"ping"}')).toEqual({ type: 'ping' });
    expect(parseTerminalMuxClientFrame(bytes)).toEqual({ type: 'mux-ping', payload: { sentAt: 7 } });
    expect(parseTerminalMuxClientFrame('{"type":"mux-ping","payload":{"sentAt":"bad"}}')).toBeNull();
    expect(parseTerminalMuxServerFrame('{"type":"mux-pong","payload":{"sentAt":1,"receivedAt":2}}')).toEqual({
      type: 'mux-pong',
      payload: { sentAt: 1, receivedAt: 2 },
    });
    expect(parseTerminalMuxServerFrame('{"type":"mux-pong","payload":{"sentAt":1}}')).toBeNull();
  });
});
