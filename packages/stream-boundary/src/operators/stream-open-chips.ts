import {
  bindTypedChips,
  chip,
  type CompositeChip,
  type DataStreamRequest,
} from '@zterm/runtime-contracts';

export interface StreamModeAdmissionRule {
  readonly mode: DataStreamRequest['mode'];
  readonly allowed: boolean;
}

export const STREAM_OPEN_MODE_RULES: readonly StreamModeAdmissionRule[] = Object.freeze([
  { mode: 'reliable', allowed: true },
  { mode: 'lossy', allowed: true },
]);

export interface StreamOpenChipContext {
  readonly modeRules: readonly StreamModeAdmissionRule[];
  hasChannel(channelId: string): boolean;
}

export const STREAM_OPEN_ADMISSION_CHIP: CompositeChip<
  StreamOpenChipContext,
  DataStreamRequest,
  DataStreamRequest
> = bindTypedChips('stream_boundary.open_channel', 'request', 'admitted_request', [
  chip(
    'validate_channel_fields',
    'request',
    'validated',
    'Pure',
    (ctx: StreamOpenChipContext, request: DataStreamRequest) => {
      if (!request.channelId.trim()) {
        throw new TypeError('channelId must be non-empty');
      }
      const matched = ctx.modeRules.find((r) => r.mode === request.mode && r.allowed);
      if (!matched) {
        throw new TypeError(`unsupported stream mode: ${String(request.mode)}`);
      }
      return request;
    },
  ),
  chip(
    'enforce_unique_active_channel',
    'validated',
    'admitted_request',
    'Read',
    (ctx: StreamOpenChipContext, request: DataStreamRequest) => {
      if (ctx.hasChannel(request.channelId)) {
        throw new Error(`data stream already open: ${request.channelId}`);
      }
      return request;
    },
  ),
]);
