import type {
  BridgeServerMessage,
  TerminalMuxCapabilities,
  TerminalMuxErrorCode,
  TerminalMuxServerFrame,
  TerminalMuxTargetServerMessage,
} from '../src/connection/protocol';
import { TERMINAL_MUX_BULK_CHANNEL_LABEL, TERMINAL_MUX_PROTOCOL_VERSION } from '../src/connection/protocol';

function nonEmptyString(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || undefined;
}

export function buildTerminalMuxCapabilities(
  options: Partial<Omit<TerminalMuxCapabilities, 'version' | 'channelEnvelope' | 'targetMessages' | 'boundedBodyScheduler'>> = {},
): TerminalMuxCapabilities {
  return {
    version: TERMINAL_MUX_PROTOCOL_VERSION,
    channelEnvelope: true,
    targetMessages: true,
    boundedBodyScheduler: true,
    bulkChannel: {
      version: 1,
      label: TERMINAL_MUX_BULK_CHANNEL_LABEL,
    },
    ...options,
  };
}

export function buildTerminalMuxReady(options: {
  daemonHostId?: string;
  capabilities?: TerminalMuxCapabilities;
} = {}): TerminalMuxServerFrame {
  const daemonHostId = nonEmptyString(options.daemonHostId);
  return {
    type: 'mux-ready',
    payload: {
      version: TERMINAL_MUX_PROTOCOL_VERSION,
      ...(daemonHostId ? { daemonHostId } : {}),
      capabilities: options.capabilities || buildTerminalMuxCapabilities(),
    },
  };
}

export function buildTerminalMuxServerChannelMessage(
  channelId: string,
  message: BridgeServerMessage,
): TerminalMuxServerFrame {
  const normalizedChannelId = nonEmptyString(channelId);
  if (!normalizedChannelId) {
    throw new Error('terminal mux channelId is required');
  }
  if (message.type === 'terminal-snapshot-result') {
    throw new Error('terminal mux channel message cannot carry terminal-snapshot-result');
  }
  return {
    type: 'mux-channel-message',
    payload: {
      channelId: normalizedChannelId,
      message,
    },
  };
}

export function buildTerminalMuxServerTargetMessage(
  message: TerminalMuxTargetServerMessage,
  requestId?: string,
): TerminalMuxServerFrame {
  const normalizedRequestId = nonEmptyString(requestId);
  return {
    type: 'mux-target-message',
    payload: {
      ...(normalizedRequestId ? { requestId: normalizedRequestId } : {}),
      message,
    },
  };
}

export function buildTerminalMuxError(
  code: TerminalMuxErrorCode,
  message: string,
  channelId?: string,
): TerminalMuxServerFrame {
  const normalizedChannelId = nonEmptyString(channelId);
  return {
    type: 'mux-error',
    payload: {
      code,
      message,
      ...(normalizedChannelId ? { channelId: normalizedChannelId } : {}),
    },
  };
}
