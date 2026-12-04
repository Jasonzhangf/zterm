/**
 * Pure Layer-2 Mux frame codec for AndroidConnectionService.
 * Translates wire mux frames into typed native service commands without
 * touching transport state, timers, or Capacitor plugin bindings.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

// The mux `mux-channel-open` payload carries its channel options inline
// (`bodySubscribed`, geometry, backend, autoCommand). The native command shape
// groups them under `options`, and the native channel-open frame replays that
// group verbatim.
export const MUX_CHANNEL_OPEN_OPTION_KEYS = [
  'backend',
  'expectedSessionIdentity',
  'existingOnly',
  'cols',
  'rows',
  'widthMode',
  'autoCommand',
  'bodySubscribed',
] as const;

export function collectMuxChannelOpenOptions(payload: Record<string, unknown>) {
  const options: Record<string, unknown> = {};
  for (const key of MUX_CHANNEL_OPEN_OPTION_KEYS) {
    if (payload[key] !== undefined) {
      options[key] = payload[key];
    }
  }
  return Object.keys(options).length > 0 ? options : null;
}

export function mapFrameToCommand(frame: Record<string, unknown>) {
  switch (frame.type) {
    case 'mux-channel-open': {
      const payload = isRecord(frame.payload) ? frame.payload : {};
      const channelId = typeof payload.channelId === 'string' ? payload.channelId : '';
      const sessionName = typeof payload.sessionName === 'string' ? payload.sessionName : '';
      if (!channelId || !sessionName) {
        return null;
      }
      const options = collectMuxChannelOpenOptions(payload);
      return {
        type: 'open-channel' as const,
        channelId,
        sessionName,
        ...(options ? { options } : {}),
      };
    }
    case 'mux-channel-message': {
      const payload = isRecord(frame.payload) ? frame.payload : {};
      const channelId = typeof payload.channelId === 'string' ? payload.channelId : '';
      if (!channelId || !isRecord(payload.message)) {
        return null;
      }
      return {
        type: 'channel-message' as const,
        channelId,
        message: payload.message,
      };
    }
    case 'mux-channel-binary': {
      const payload = isRecord(frame.payload) ? frame.payload : {};
      const channelId = typeof payload.channelId === 'string' ? payload.channelId : '';
      const dataBase64 = typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
      if (!channelId || !dataBase64) {
        return null;
      }
      return {
        type: 'channel-binary' as const,
        channelId,
        dataBase64,
      };
    }
    case 'mux-channel-close': {
      const payload = isRecord(frame.payload) ? frame.payload : {};
      const channelId = typeof payload.channelId === 'string' ? payload.channelId : '';
      if (!channelId) {
        return null;
      }
      return {
        type: 'close-channel' as const,
        channelId,
        reason: typeof payload.reason === 'string' && payload.reason ? payload.reason : 'user-close',
      };
    }
    case 'mux-target-message': {
      const payload = isRecord(frame.payload) ? frame.payload : {};
      if (!isRecord(payload.message)) return null;
      return {
        type: 'target-message' as const,
        ...(typeof payload.requestId === 'string' && payload.requestId ? { requestId: payload.requestId } : {}),
        message: payload.message,
      };
    }
    default:
      return null;
  }
}

export function readCommandChannelId(command: NonNullable<ReturnType<typeof mapFrameToCommand>>) {
  return 'channelId' in command && typeof command.channelId === 'string' && command.channelId
    ? command.channelId
    : null;
}
