import { evalNetworkWasm } from '@zterm/shared';
import type {
  AndroidConnectionServiceEvent,
  AndroidConnectionServiceSnapshot,
  AndroidConnectionServiceState,
} from './android-connection-service-snapshot';

export interface AndroidConnectionServiceTransitionMemory {
  state: AndroidConnectionServiceState;
  snapshot: AndroidConnectionServiceSnapshot;
  retiredGenerations: string[];
  consecutiveHeartbeatMisses: number;
}

export interface AndroidConnectionServiceTransitionOutput {
  matched: boolean;
  next: AndroidConnectionServiceTransitionMemory;
}

export function runAndroidConnectionServiceTransitionChip(
  memory: AndroidConnectionServiceTransitionMemory,
  event: AndroidConnectionServiceEvent,
  ctx: { now: number; heartbeatMissesBeforeReconnect: number },
): AndroidConnectionServiceTransitionOutput {
  return evalNetworkWasm<
    { memory: AndroidConnectionServiceTransitionMemory; event: AndroidConnectionServiceEvent; ctx: { now: number; heartbeatMissesBeforeReconnect: number } },
    AndroidConnectionServiceTransitionOutput
  >('android_connection_service_transition', { memory, event, ctx });
}
