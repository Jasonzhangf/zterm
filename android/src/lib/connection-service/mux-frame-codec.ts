// @policy-table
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
    ((payload[key] !== undefined) ? (() => {
      options[key] = payload[key];
    })() : undefined);
  }
  return Object.keys(options).length > 0 ? options : null;
}

export type MappedServiceMuxCommand =
  | { type: 'open-channel'; channelId: string; sessionName: string; options?: Record<string, unknown> }
  | { type: 'channel-message'; channelId: string; message: Record<string, unknown> }
  | { type: 'channel-binary'; channelId: string; dataBase64: string }
  | { type: 'close-channel'; channelId: string; reason: string }
  | { type: 'target-message'; requestId?: string; message: Record<string, unknown> };

export const MUX_FRAME_TO_SERVICE_COMMAND_TABLE: Readonly<
  Record<string, (payload: Record<string, unknown>, channelId: string) => MappedServiceMuxCommand | null>
> = Object.freeze({
  'mux-channel-open': (payload, channelId) => {
const sessionName = typeof payload.sessionName === 'string' ? payload.sessionName : '';
return (!channelId || !sessionName) ? (() => { return null; })() : (() => {
const options = collectMuxChannelOpenOptions(payload);
return {
      type: 'open-channel',
      channelId,
      sessionName,
      ...(options ? { options } : {}),
    };
})();
},
  'mux-channel-message': (payload, channelId) =>
    channelId && isRecord(payload.message)
      ? { type: 'channel-message', channelId, message: payload.message }
      : null,
  'mux-channel-binary': (payload, channelId) => {
    const dataBase64 = typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
    return channelId && dataBase64 ? { type: 'channel-binary', channelId, dataBase64 } : null;
  },
  'mux-channel-close': (payload, channelId) =>
    channelId
      ? {
          type: 'close-channel',
          channelId,
          reason: typeof payload.reason === 'string' && payload.reason ? payload.reason : 'user-close',
        }
      : null,
  'mux-target-message': (payload) =>
    isRecord(payload.message)
      ? {
          type: 'target-message',
          ...(typeof payload.requestId === 'string' && payload.requestId ? { requestId: payload.requestId } : {}),
          message: payload.message,
        }
      : null,
});

export function mapFrameToCommand(frame: Record<string, unknown>): MappedServiceMuxCommand | null {
return (typeof frame.type !== 'string' || !Object.prototype.hasOwnProperty.call(MUX_FRAME_TO_SERVICE_COMMAND_TABLE, frame.type)) ? (() => {
    return null;
  })() : (() => {
const payload = isRecord(frame.payload) ? frame.payload : {};
const channelId = typeof payload.channelId === 'string' ? payload.channelId : '';
return MUX_FRAME_TO_SERVICE_COMMAND_TABLE[frame.type]!(payload, channelId);
})();
}

export function readCommandChannelId(command: MappedServiceMuxCommand) {
  return 'channelId' in command && typeof command.channelId === 'string' && command.channelId
    ? command.channelId
    : null;
}
