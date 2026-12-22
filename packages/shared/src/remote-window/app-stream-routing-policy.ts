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

type AppStreamRoutingRow = {
  readonly targetKind: AppStreamTargetKind | '*';
  readonly hasExistingApps: boolean | null;
  readonly hostSupportsVirtualDisplay: boolean | null;
  readonly hostVirtualDisplayInUse: boolean | null;
  readonly userChoice: AppStreamUserChoice | '*';
  readonly action: AppStreamRoutingAction;
};

// @table:decisions object=AppStreamRoutingPolicy module=app_stream_routing_policy
export const APP_STREAM_ROUTING_TABLE: readonly AppStreamRoutingRow[] = Object.freeze([
  {
    targetKind: 'display',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: null,
    hostVirtualDisplayInUse: null,
    userChoice: '*',
    action: 'direct-solo',
  },
  {
    targetKind: 'virtual-display',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: null,
    hostVirtualDisplayInUse: null,
    userChoice: '*',
    action: 'open-virtual-sizer',
  },
  {
    targetKind: 'host-browser',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: null,
    hostVirtualDisplayInUse: null,
    userChoice: 'merge-multi-app',
    action: 'merge-multi-app',
  },
  {
    targetKind: 'host-browser',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: true,
    hostVirtualDisplayInUse: false,
    userChoice: 'standalone',
    action: 'standalone-virtual-display',
  },
  {
    targetKind: 'host-browser',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: true,
    hostVirtualDisplayInUse: false,
    userChoice: 'unset',
    action: 'standalone-virtual-display',
  },
  {
    targetKind: 'host-browser',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: true,
    hostVirtualDisplayInUse: true,
    userChoice: 'standalone',
    action: 'direct-solo-app',
  },
  {
    targetKind: 'host-browser',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: true,
    hostVirtualDisplayInUse: true,
    userChoice: 'unset',
    action: 'direct-solo-app',
  },
  {
    targetKind: 'host-browser',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: false,
    hostVirtualDisplayInUse: null,
    userChoice: 'standalone',
    action: 'direct-solo-app',
  },
  {
    targetKind: 'host-browser',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: false,
    hostVirtualDisplayInUse: null,
    userChoice: 'unset',
    action: 'direct-solo-app',
  },
  {
    targetKind: 'app-window',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: null,
    hostVirtualDisplayInUse: null,
    userChoice: 'merge-multi-app',
    action: 'merge-multi-app',
  },
  {
    targetKind: 'app-window',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: null,
    hostVirtualDisplayInUse: null,
    userChoice: 'standalone',
    action: 'direct-solo-app',
  },
  {
    targetKind: 'app-window',
    hasExistingApps: null,
    hostSupportsVirtualDisplay: null,
    hostVirtualDisplayInUse: null,
    userChoice: 'unset',
    action: 'direct-solo-app',
  },
]);

export function decideAppStreamRouting(facts: AppStreamRoutingFacts): AppStreamRoutingAction {
  return evalNetworkWasm<{ table: typeof APP_STREAM_ROUTING_TABLE; input: AppStreamRoutingFacts }, { action: AppStreamRoutingAction }>(
    'shared_remote_window_app_stream_routing',
    { table: APP_STREAM_ROUTING_TABLE, input: facts },
  ).action;
}
