import { bindTypedChips, chip, type DataStreamRequest } from '@zterm/runtime-contracts';

export interface StreamOpenChipContext {
  hasChannel(channelId: string): boolean;
}

export const STREAM_OPEN_ADMISSION_CHIP = bindTypedChips<
  StreamOpenChipContext,
  DataStreamRequest,
  DataStreamRequest
>('stream_boundary.open_channel', 'request', 'admitted_request', [
  chip('validate_channel_fields', 'request', 'validated', 'Pure', (_ctx, request: DataStreamRequest) => {
    if (!request.channelId.trim()) {
      throw new TypeError('channelId must be non-empty');
    }
    if (request.mode !== 'reliable' && request.mode !== 'lossy') {
      throw new TypeError(`unsupported stream mode: ${String(request.mode)}`);
    }
    return request;
  }),
  chip('enforce_unique_active_channel', 'validated', 'admitted_request', 'Read', (ctx, request: DataStreamRequest) => {
    if (ctx.hasChannel(request.channelId)) {
      throw new Error(`data stream already open: ${request.channelId}`);
    }
    return request;
  }),
]);
