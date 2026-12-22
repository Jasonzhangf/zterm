import { evalNetworkWasm } from '@zterm/shared/remote-window/zterm-network-wasm';

export interface IosBridgeEndpointPair<B, T> {
  readonly bridge: B;
  readonly transport: T;
}

export interface IosBridgeBindingPolicy {
  readonly missingBridgeMessage: string;
  readonly missingTransportMessage: string;
}

export const IOS_BRIDGE_BINDING_POLICY: IosBridgeBindingPolicy = Object.freeze({
  missingBridgeMessage: 'IosWebViewBridge object is required',
  missingTransportMessage: 'IosHostTransport object is required',
});

type AnyPair = IosBridgeEndpointPair<unknown, unknown>;

interface WasmIosHostChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export const IOS_BRIDGE_BINDING_CHIP: WasmIosHostChip<
  IosBridgeBindingPolicy,
  AnyPair,
  AnyPair
> = {
  run(table, input) {
    evalNetworkWasm<{ table: IosBridgeBindingPolicy; input: AnyPair }, unknown>(
      'ios_host_bind_adapter',
      { table, input },
    );
    return input;
  },
};

export const IOS_DEVICE_LIFECYCLE_SIGNALS = [
  'foreground-resume',
  'background-entered',
  'memory-warning',
  'low-battery',
  'network-status-change',
] as const;

export const IOS_HOST_LIFECYCLE_SIGNALS = ['foreground-resume', 'background-entered'] as const;

export const IOS_CONTROL_KEYS = [
  'connected',
  'connectionType',
  'connectivity',
  'debug',
  'health',
  'metadata',
  'provider',
  'retry',
  'scope',
  'snapshot',
  'stopless',
  'servertool',
  'transport',
] as const;

export const IOS_PERMISSION_KINDS = ['camera', 'microphone', 'location', 'notification'] as const;
export const IOS_PERMISSION_STATES = ['granted', 'denied', 'prompt', 'restricted'] as const;
export const IOS_IME_INPUT_MODES = Object.freeze({
  default: 'text',
  text: 'text',
  decimal: 'numeric',
  numeric: 'numeric',
  tel: 'tel',
  search: 'text',
  email: 'email',
  url: 'url',
});

export type IosLifecycleSignalValidation = { readonly valid: boolean };
export type IosAppStateProjection = {
  readonly invalid: boolean;
  readonly signal: 'foreground-resume' | 'background-entered' | 'low-battery';
};
export type IosImeContextProjection = {
  readonly invalid: boolean;
  readonly visibility: 'visible' | 'hidden';
  readonly keyboardHeight: number;
  readonly inputMode: 'text' | 'numeric' | 'tel' | 'url' | 'email';
};
export type IosPermissionValidation = { readonly valid: boolean; readonly value: unknown };
export type IosControlPayloadValidation = {
  readonly ok: boolean;
  readonly offendingKey: string | null;
  readonly offendingPath: string | null;
};

interface IosPolicyChip<TTable, THotInput, TOutput> {
  readonly table: TTable;
  run(input: THotInput): TOutput;
}

export const IOS_DEVICE_LIFECYCLE_SIGNAL_CHIP: IosPolicyChip<
  { readonly signals: readonly string[] },
  { readonly value: unknown },
  IosLifecycleSignalValidation
> = {
  table: { signals: IOS_DEVICE_LIFECYCLE_SIGNALS },
  run(input) {
    return evalNetworkWasm<{ table: unknown; input: unknown }, IosLifecycleSignalValidation>(
      'ios.host.lifecycle_signal',
      { table: this.table, input },
    );
  },
};

export const IOS_HOST_LIFECYCLE_SIGNAL_CHIP: IosPolicyChip<
  { readonly signals: readonly string[] },
  { readonly value: unknown },
  IosLifecycleSignalValidation
> = {
  table: { signals: IOS_HOST_LIFECYCLE_SIGNALS },
  run(input) {
    return evalNetworkWasm<{ table: unknown; input: unknown }, IosLifecycleSignalValidation>(
      'ios.host.lifecycle_signal',
      { table: this.table, input },
    );
  },
};

export const IOS_APP_STATE_PROJECTION_CHIP: IosPolicyChip<
  {
    readonly lowBatteryThreshold: number;
    readonly backgroundSignal: 'background-entered';
    readonly lowBatterySignal: 'low-battery';
    readonly foregroundSignal: 'foreground-resume';
  },
  {
    readonly hasState: boolean;
    readonly isActive: boolean;
    readonly batteryLevelPresent: boolean;
    readonly batteryLevel: number;
  },
  IosAppStateProjection
> = {
  table: Object.freeze({
    lowBatteryThreshold: 0.2,
    backgroundSignal: 'background-entered' as const,
    lowBatterySignal: 'low-battery' as const,
    foregroundSignal: 'foreground-resume' as const,
  }),
  run(input) {
    return evalNetworkWasm<{ table: unknown; input: unknown }, IosAppStateProjection>(
      'ios.device.app_state',
      { table: this.table, input },
    );
  },
};

export const IOS_IME_CONTEXT_CHIP: IosPolicyChip<
  { readonly defaultMode: 'text'; readonly modes: Record<string, string> },
  { readonly isShowing: boolean; readonly keyboardHeight: number; readonly inputMode: string },
  IosImeContextProjection
> = {
  table: Object.freeze({ defaultMode: 'text' as const, modes: IOS_IME_INPUT_MODES }),
  run(input) {
    return evalNetworkWasm<{ table: unknown; input: unknown }, IosImeContextProjection>(
      'ios.ime.project_context',
      { table: this.table, input },
    );
  },
};

export const IOS_PERMISSION_VALIDATION_CHIP: IosPolicyChip<
  { readonly kinds: readonly string[]; readonly states: readonly string[] },
  { readonly field: 'kind' | 'state'; readonly value: unknown },
  IosPermissionValidation
> = {
  table: Object.freeze({ kinds: IOS_PERMISSION_KINDS, states: IOS_PERMISSION_STATES }),
  run(input) {
    return evalNetworkWasm<{ table: unknown; input: unknown }, IosPermissionValidation>(
      'ios.permissions.validate',
      { table: this.table, input },
    );
  },
};

export const IOS_CONTROL_PAYLOAD_CHIP: IosPolicyChip<
  { readonly controlKeys: readonly string[] },
  { readonly payload: unknown },
  IosControlPayloadValidation
> = {
  table: Object.freeze({ controlKeys: IOS_CONTROL_KEYS }),
  run(input) {
    return evalNetworkWasm<{ table: unknown; input: unknown }, IosControlPayloadValidation>(
      'ios.host.control_payload',
      { table: this.table, input },
    );
  },
};
