// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';

export type AppStreamTargetKind = 'host-browser' | 'app-window' | 'display' | 'virtual-display';
export type AppStreamUserChoice = 'unset' | 'merge-multi-app' | 'standalone';

export interface AppStreamRoutingFacts {
  readonly targetKind: AppStreamTargetKind;
  readonly existingHostAppCount: number;
  readonly hostSupportsVirtualDisplay: boolean;
  readonly hostVirtualDisplayInUse: boolean;
  readonly userChoice: AppStreamUserChoice;
}

export type AppStreamRoutingAction =
  | 'direct-solo'
  | 'open-virtual-sizer'
  | 'standalone-virtual-display'
  | 'direct-solo-app'
  | 'merge-multi-app';

export function decideAppStreamRouting(facts: AppStreamRoutingFacts): AppStreamRoutingAction {
  return evalNetworkWasm<{ input: AppStreamRoutingFacts }, { action: AppStreamRoutingAction }>(
    'shared_remote_window_app_stream_routing',
    { input: facts },
  ).action;
}
