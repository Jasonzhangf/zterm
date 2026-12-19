import { describe, expect, it, vi } from 'vitest';
import {
  BRIDGE_FILE_TRANSFER_MESSAGE_TYPE_TABLE,
  BRIDGE_SIBLING_SERVER_MATCH_TABLE,
  MAC_BRIDGE_ERROR_RECOVERY_TABLE,
  MAC_BRIDGE_HEARTBEAT_ACTION_TABLE,
  MAC_BRIDGE_INPUT_RECOVERY_TABLE,
  MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE,
  dispatchMacBridgeServerMessage,
  findMatchingSiblingBridgeServer,
  isBridgeFileTransferMessageType,
  resolveMacBridgeErrorRecoveryAction,
  resolveMacBridgeHeartbeatAction,
  resolveMacBridgeInputAction,
  type PendingRemoteScreenshotRecord,
} from './bridge-transport-table';

describe('bridge-transport-table', () => {
  it('matches sibling bridge servers declaratively via BRIDGE_SIBLING_SERVER_MATCH_TABLE', () => {
    expect(BRIDGE_SIBLING_SERVER_MATCH_TABLE.map((r) => r.id)).toEqual([
      'daemonHostId',
      'relayHostId',
      'targetHost',
      'hostName',
    ]);
    const servers = [
      { name: 'Studio', targetHost: '192.168.1.9', relayHostId: 'host-studio' },
      { name: 'Cloud', targetHost: '100.77.1.2', relayHostId: 'host-cloud' },
    ];
    expect(
      findMatchingSiblingBridgeServer(servers, {
        daemonHostId: 'host-cloud',
        bridgeHost: '1.2.3.4',
        hostNameLower: '',
      })?.name,
    ).toBe('Cloud');
    expect(
      findMatchingSiblingBridgeServer(servers, {
        bridgeHost: '1.2.3.4',
        hostNameLower: 'studio',
      })?.relayHostId,
    ).toBe('host-studio');
  });

  it('classifies file transfer frame types via BRIDGE_FILE_TRANSFER_MESSAGE_TYPE_TABLE', () => {
    expect(BRIDGE_FILE_TRANSFER_MESSAGE_TYPE_TABLE.length).toBe(8);
    expect(isBridgeFileTransferMessageType('file-download-chunk')).toBe(true);
    expect(isBridgeFileTransferMessageType('file-upload-complete')).toBe(true);
    expect(isBridgeFileTransferMessageType('terminal-output')).toBe(false);
  });

  it('dispatches pong and screenshot chunk/complete messages via MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE', () => {
    expect(Object.keys(MAC_BRIDGE_SERVER_MESSAGE_DISPATCH_TABLE)).toHaveLength(7);
    const markPongNow = vi.fn();
    const pending = new Map<string, PendingRemoteScreenshotRecord>();
    const onComplete = vi.fn();
    pending.set('req-1', {
      fileName: 'shot.png',
      chunks: new Map(),
      totalBytes: 0,
      phase: 'request-sent',
      timeoutId: null,
      onStatus: vi.fn(),
      onChunk: vi.fn(),
      onComplete,
      onError: vi.fn(),
    });
    const ctx = {
      markPongNow,
      getScheduleState: () => ({ sessionName: '', jobs: [], loading: false, lastEvent: null, error: '' }),
      setScheduleState: vi.fn(),
      pendingRemoteScreenshots: pending,
      armRemoteScreenshotTimeout: vi.fn(),
      clearRemoteScreenshotTimeout: vi.fn(),
    };
    expect(dispatchMacBridgeServerMessage({ type: 'pong' } as never, ctx)).toBe(true);
    expect(markPongNow).toHaveBeenCalledTimes(1);

    dispatchMacBridgeServerMessage(
      {
        type: 'file-download-chunk',
        payload: { requestId: 'req-1', chunkIndex: 0, totalChunks: 1, dataBase64: 'AAAA' },
      } as never,
      ctx,
    );
    dispatchMacBridgeServerMessage(
      {
        type: 'file-download-complete',
        payload: { requestId: 'req-1', fileName: 'shot.png', totalBytes: 3 },
      } as never,
      ctx,
    );
    expect(onComplete).toHaveBeenCalledWith({
      requestId: 'req-1',
      fileName: 'shot.png',
      totalBytes: 3,
      dataBase64Parts: ['AAAA'],
    });
    expect(pending.has('req-1')).toBe(false);
  });

  it('classifies error recovery actions declaratively via MAC_BRIDGE_ERROR_RECOVERY_TABLE', () => {
    expect(MAC_BRIDGE_ERROR_RECOVERY_TABLE.map((row) => row.id)).toEqual([
      'auth-failure',
      'session-missing-or-mismatch',
      'business-error',
      'default-recoverable',
    ]);
    expect(resolveMacBridgeErrorRecoveryAction({ message: 'Unauthorized', code: 'unauthorized' })).toEqual({
      disposition: 'fatal-error',
      closeSocket: true,
      scheduleReconnect: false,
      preserveConnectedStatus: false,
    });
    expect(resolveMacBridgeErrorRecoveryAction({ message: 'missing', code: 'tmux_session_unavailable' })).toEqual({
      disposition: 'fatal-error',
      closeSocket: true,
      scheduleReconnect: false,
      preserveConnectedStatus: false,
    });
    expect(resolveMacBridgeErrorRecoveryAction({ message: 'paste failed', code: 'paste_image_failed' })).toEqual({
      disposition: 'business-error',
      closeSocket: false,
      scheduleReconnect: false,
      preserveConnectedStatus: true,
    });
    expect(resolveMacBridgeErrorRecoveryAction({ message: 'channel closed', code: 'channel_closed' })).toEqual({
      disposition: 'recoverable-error',
      closeSocket: true,
      scheduleReconnect: true,
      preserveConnectedStatus: false,
    });
  });

  it('evaluates heartbeat action via MAC_BRIDGE_HEARTBEAT_ACTION_TABLE', () => {
    expect(MAC_BRIDGE_HEARTBEAT_ACTION_TABLE.map((row) => row.id)).toEqual([
      'socket-closed',
      'pong-timeout',
      'send-ping',
    ]);
    expect(
      resolveMacBridgeHeartbeatAction({
        socketOpen: false,
        nowMs: 50_000,
        lastPongAtMs: 1_000,
        pongTimeoutMs: 25_000,
      }),
    ).toBe('noop');
    expect(
      resolveMacBridgeHeartbeatAction({
        socketOpen: true,
        nowMs: 30_000,
        lastPongAtMs: 1_000,
        pongTimeoutMs: 25_000,
      }),
    ).toBe('timeout-reconnect');
    expect(
      resolveMacBridgeHeartbeatAction({
        socketOpen: true,
        nowMs: 20_000,
        lastPongAtMs: 1_000,
        pongTimeoutMs: 25_000,
      }),
    ).toBe('send-ping');
  });

  it('evaluates input recovery action via MAC_BRIDGE_INPUT_RECOVERY_TABLE', () => {
    expect(MAC_BRIDGE_INPUT_RECOVERY_TABLE.map((row) => row.id)).toEqual([
      'send-live',
      'reconnect-on-error-or-closed',
      'drop',
    ]);
    expect(
      resolveMacBridgeInputAction({
        status: 'connected',
        socketOpen: true,
        hasLastConnectArgs: true,
        isNonRetryableError: false,
        reconnectPending: false,
      }),
    ).toBe('send');
    expect(
      resolveMacBridgeInputAction({
        status: 'error',
        socketOpen: false,
        hasLastConnectArgs: true,
        isNonRetryableError: false,
        reconnectPending: false,
      }),
    ).toBe('reconnect-now');
    expect(
      resolveMacBridgeInputAction({
        status: 'connecting',
        socketOpen: false,
        hasLastConnectArgs: true,
        isNonRetryableError: false,
        reconnectPending: false,
      }),
    ).toBe('drop');
    expect(
      resolveMacBridgeInputAction({
        status: 'error',
        socketOpen: false,
        hasLastConnectArgs: true,
        isNonRetryableError: true,
        reconnectPending: false,
      }),
    ).toBe('drop');
    expect(
      resolveMacBridgeInputAction({
        status: 'error',
        socketOpen: false,
        hasLastConnectArgs: true,
        isNonRetryableError: false,
        reconnectPending: true,
      }),
    ).toBe('drop');
  });
});
