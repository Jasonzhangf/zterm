// @policy-table
import type { RuntimeEvent } from '@zterm/runtime-contracts';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import {
  IosHostGateway,
  IOS_COMMAND_CHANNEL,
  IOS_EVENT_CHANNEL,
  type IosCommandWire,
  type IosHostTransport,
  type IosLifecycleSignal,
  decodeIosEvent,
  isIosLifecycleSignal,
} from './ios-host-contract.ts';

interface IosBridgeMessageListener {
  (body: string): void;
}

interface IosBridgeSubscribeFn {
  (channel: string, listener: IosBridgeMessageListener): void;
}

interface IosRuntimeEventListener {
  (event: RuntimeEvent): void;
}

interface IosUnsubscribeFn {
  (): void;
}

export interface IosWebViewBridge {
  postMessage(channel: string, body: string): void;
  onMessage?: IosBridgeSubscribeFn;
  offMessage?: IosBridgeSubscribeFn;
}

function failType(message: string): never {
  throw new TypeError(message);
}

function failError(message: string): never {
  throw new Error(message);
}

export function createIosCapacitorAdapter(bridge: IosWebViewBridge) {
  function projectLifecycle(signal: unknown): IosLifecycleSignal {
    const valid = isIosLifecycleSignal(signal);
    const fail = !valid && failType('unsupported lifecycle signal: ' + String(signal));
    void fail;
    return signal as IosLifecycleSignal;
  }
  function gateway(transport: IosHostTransport): IosHostGateway {
    async function execute(wire: IosCommandWire) {
      bridge.postMessage(IOS_COMMAND_CHANNEL, JSON.stringify(wire));
      return transport.execute(wire);
    }
    const typedTransport: IosHostTransport = {
      ...transport,
      execute,
    };
    return new IosHostGateway(typedTransport);
  }
  function subscribe(listener: IosRuntimeEventListener): IosUnsubscribeFn {
    const check = evalV3ChipCold<Record<string, unknown>, { verdict: string }>(
      'ios_win_policy_eval',
      {
        op: 'validate-adapter-subscribe',
        hasOnMessage: Boolean(bridge.onMessage),
        hasOffMessage: Boolean(bridge.offMessage),
      },
    );
    const missing = check.verdict !== 'configured' && failError('iOS event listener bridge is not configured');
    void missing;
    function handler(body: string) {
      listener(decodeIosEvent(body));
    }
    bridge.onMessage!(IOS_EVENT_CHANNEL, handler);
    function unsubscribe() {
      bridge.offMessage?.(IOS_EVENT_CHANNEL, handler);
    }
    return unsubscribe;
  }
  return { projectLifecycle, gateway, subscribe };
}
