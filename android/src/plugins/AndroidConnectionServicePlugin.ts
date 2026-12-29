import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  parseAndroidConnectionCommand,
  type AndroidConnectionCommand,
} from '../lib/android-connection-service-commands';
import type {
  AndroidConnectionServiceRoutePolicy,
  AndroidConnectionServiceTarget,
} from '../lib/android-connection-service-commands';
import type { AndroidConnectionServiceSnapshot } from '../lib/android-connection-service-snapshot';

export interface AndroidConnectionServiceServerFrame {
  targetKey: string;
  type: 'mux-ready' | 'mux-target-message' | 'mux-pong' | 'mux-error';
  generation: string;
  receivedAt: number;
  payload: Record<string, unknown>;
}

export interface AndroidConnectionServiceChannelMessage {
  targetKey: string;
  generation: string;
  channelId: string;
  message: Record<string, unknown>;
}

export interface AndroidConnectionServiceErrorEvent {
  kind: 'command-rejected' | 'physical-error';
  errorCode: string;
  errorMessage: string;
  targetKey?: string;
  command?: Record<string, unknown>;
}

export interface AndroidConnectionServiceChannelOpenedEvent {
  kind: 'channel-opened';
  targetKey: string;
  generation: string;
  channelId: string;
  sessionName: string;
  snapshot: AndroidConnectionServiceSnapshot;
}

export interface AndroidConnectionServiceChannelClosedEvent {
  kind: 'channel-closed';
  targetKey: string;
  generation: string;
  channelId: string;
  reason: string;
  code?: string;
}

export type AndroidConnectionServiceListenerMap = {
  androidConnectionSnapshot: AndroidConnectionServiceSnapshot;
  androidConnectionServerFrame: AndroidConnectionServiceServerFrame;
  androidConnectionChannelMessage: AndroidConnectionServiceChannelMessage;
  androidConnectionChannelOpened: AndroidConnectionServiceChannelOpenedEvent;
  androidConnectionChannelClosed: AndroidConnectionServiceChannelClosedEvent;
  androidConnectionError: AndroidConnectionServiceErrorEvent;
};

interface AndroidConnectionServiceNativePlugin {
  setManualRoutePolicy(options: { policy: AndroidConnectionServiceRoutePolicy }): Promise<{ ok: boolean }>;
  bindTarget(options: { target: AndroidConnectionServiceTarget }): Promise<{ ok: boolean }>;
  releaseTarget(options: { targetKey: string; reason: string }): Promise<{ ok: boolean }>;
  recoverTarget(options: { targetKey: string; reason: string; forceReset?: boolean }): Promise<{ ok: boolean }>;
  openChannel(options: { targetKey: string; channelId: string; sessionName: string; options?: Record<string, unknown> }): Promise<{ ok: boolean }>;
  sendChannelMessage(options: { targetKey: string; channelId: string; message: Record<string, unknown> }): Promise<{ ok: boolean }>;
  sendChannelBinary(options: { targetKey: string; channelId: string; dataBase64: string }): Promise<{ ok: boolean }>;
  closeChannel(options: { targetKey: string; channelId: string; reason: string }): Promise<{ ok: boolean }>;
  pulseSessionNotification(options: { targetKey: string; channelId: string }): Promise<{ ok: boolean }>;
  sendTargetMessage(options: { targetKey: string; requestId?: string; message: Record<string, unknown> }): Promise<{ ok: boolean }>;
  readSnapshot(options: { targetKey: string }): Promise<AndroidConnectionServiceSnapshot>;
  addListener<EventName extends keyof AndroidConnectionServiceListenerMap>(
    eventName: EventName,
    listenerFunc: (event: AndroidConnectionServiceListenerMap[EventName]) => void,
  ): Promise<PluginListenerHandle>;
}

const AndroidConnectionService = registerPlugin<AndroidConnectionServiceNativePlugin>(
  'AndroidConnectionService',
  {
    web: () => ({
      setManualRoutePolicy: async () => ({ ok: false }),
      bindTarget: async () => ({ ok: false }),
      releaseTarget: async () => ({ ok: false }),
      recoverTarget: async () => ({ ok: false }),
      openChannel: async () => ({ ok: false }),
      sendChannelMessage: async () => ({ ok: false }),
      sendChannelBinary: async () => ({ ok: false }),
      closeChannel: async () => ({ ok: false }),
      pulseSessionNotification: async () => ({ ok: false }),
      sendTargetMessage: async () => ({ ok: false }),
      readSnapshot: async () => ({
        state: 'idle',
        generation: null,
        target: null,
        route: null,
        channels: [],
        lastHeartbeatAt: null,
        lastActivityAt: null,
        nextRetryAt: null,
        error: null,
        muxReadyPayload: null,
        transportFlow: null,
      }),
      addListener: async () => ({ remove: async () => undefined }),
    }),
  },
);

type AndroidConnectionPluginDispatchTable = {
  readonly [K in AndroidConnectionCommand['type']]: (
    cmd: Extract<AndroidConnectionCommand, { type: K }>,
  ) => Promise<{ ok: boolean }>;
};

const ANDROID_CONNECTION_PLUGIN_DISPATCH_TABLE: AndroidConnectionPluginDispatchTable = {
  'set-manual-route-policy': (cmd) => AndroidConnectionService.setManualRoutePolicy({ policy: cmd.policy }),
  'bind-target': (cmd) => AndroidConnectionService.bindTarget({ target: cmd.target }),
  'release-target': (cmd) => AndroidConnectionService.releaseTarget({
    targetKey: cmd.targetKey,
    reason: cmd.reason,
  }),
  'recover-target': (cmd) => AndroidConnectionService.recoverTarget({
    targetKey: cmd.targetKey,
    reason: cmd.reason,
    forceReset: cmd.forceReset === true,
  }),
  'open-channel': (cmd) => AndroidConnectionService.openChannel(cmd),
  'channel-message': (cmd) => AndroidConnectionService.sendChannelMessage(cmd),
  'channel-binary': (cmd) => AndroidConnectionService.sendChannelBinary(cmd),
  'close-channel': (cmd) => AndroidConnectionService.closeChannel(cmd),
  'pulse-session-notification': (cmd) => AndroidConnectionService.pulseSessionNotification(cmd),
  'target-message': (cmd) => AndroidConnectionService.sendTargetMessage(cmd),
};

export function sendAndroidConnectionCommand(command: AndroidConnectionCommand): Promise<{ ok: boolean }> {
const parsed = parseAndroidConnectionCommand(command);
if ((!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android')) return Promise.resolve({ ok: false });
const handler = ANDROID_CONNECTION_PLUGIN_DISPATCH_TABLE[parsed.type] as (
    cmd: AndroidConnectionCommand,
  ) => Promise<{ ok: boolean }>;
return handler(parsed);
}

export const AndroidConnectionServicePlugin = AndroidConnectionService;

export async function readAndroidConnectionServiceSnapshot(
  targetKey: string,
): Promise<AndroidConnectionServiceSnapshot> {
  return AndroidConnectionService.readSnapshot({ targetKey });
}

export function addAndroidConnectionServiceListener<EventName extends keyof AndroidConnectionServiceListenerMap>(
  eventName: EventName,
  listener: (event: AndroidConnectionServiceListenerMap[EventName]) => void,
): Promise<PluginListenerHandle> {
  return AndroidConnectionService.addListener(eventName, listener);
}
