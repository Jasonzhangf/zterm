import { describe, expect, it } from 'vitest';
import { resolveRemoteWindowStoppedStatusDisposition } from './useRemoteWindowControlMessages';

describe('resolveRemoteWindowStoppedStatusDisposition', () => {
  it('marks handoff previous stream invalidation instead of failing active handoff', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: true,
      hasCleanupAck: false,
      message: 'stream_disconnected',
    })).toEqual({
      action: 'mark-handoff-invalidated',
    });
  });

  it('ignores client-initiated stop ACKs that carry cleanup result', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: false,
      hasCleanupAck: true,
    })).toEqual({
      action: 'ignore-stop-ack',
    });
  });

  it('maps takeover notifications to a friendly Chinese message', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: false,
      hasCleanupAck: false,
      message: 'remote_window_takeover',
    })).toEqual({
      action: 'fail',
      message: '当前远程窗口已被其他设备接替',
    });
  });

  it('maps remote_window_source_unavailable from reason when message is omitted', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: false,
      hasCleanupAck: false,
      reason: 'remote_window_source_unavailable',
    })).toEqual({
      action: 'fail',
      message: '远程窗口已关闭或不可用',
    });
  });

  it('maps stream_disconnected to background-reconnect without black-screen failure', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: false,
      hasCleanupAck: false,
      message: 'stream_disconnected',
    })).toEqual({
      action: 'background-reconnect',
      message: '网络重连中…',
    });
  });

  it('maps heartbeat_expired to background-reconnect without black-screen failure', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: false,
      hasCleanupAck: false,
      message: 'heartbeat_expired',
    })).toEqual({
      action: 'background-reconnect',
      message: '网络重连中…',
    });
  });

  it('preserves custom diagnostic messages such as WebRTC connection lost', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: false,
      hasCleanupAck: false,
      message: 'WebRTC connection lost (WebRTC ICE connection failed)',
    })).toEqual({
      action: 'fail',
      message: 'WebRTC connection lost (WebRTC ICE connection failed)',
    });
  });

  it('falls back to background-reconnect when both message and reason are empty', () => {
    expect(resolveRemoteWindowStoppedStatusDisposition({
      isHandoffPrevious: false,
      hasCleanupAck: false,
    })).toEqual({
      action: 'background-reconnect',
      message: '网络重连中…',
    });
  });
});
