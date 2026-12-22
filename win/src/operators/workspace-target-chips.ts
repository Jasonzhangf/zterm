import { evalNetworkWasm } from '@zterm/shared';
import {
  WINDOWS_REMOTE_ACCESS_DECISION_ROWS,
  WINDOWS_REMOTE_ACCESS_OWNER_BINDINGS,
} from '../config/ontology';

interface WasmHostChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export interface WindowsTargetRequest {
  readonly host: string;
  readonly port: number;
  readonly sessionName?: string;
}

export interface AdmittedWindowsTarget {
  readonly endpoint: string;
  readonly sessionName: string;
}

export interface WindowsTargetAdmissionPolicy {
  readonly minPort: number;
  readonly maxPort: number;
  readonly defaultSessionName: string;
}

export const WINDOWS_TARGET_ADMISSION_POLICY: WindowsTargetAdmissionPolicy = Object.freeze({
  minPort: 1,
  maxPort: 65535,
  defaultSessionName: 'main',
});

export const WINDOWS_TARGET_ADMISSION_CHIP: WasmHostChip<
  WindowsTargetAdmissionPolicy,
  WindowsTargetRequest,
  AdmittedWindowsTarget
> = {
  run(table, input) {
    return evalNetworkWasm<{ table: WindowsTargetAdmissionPolicy; input: WindowsTargetRequest }, AdmittedWindowsTarget>(
      'windows.workspace.target_admit',
      { table, input },
    );
  },
};

export interface WindowsRemoteAccessPolicy {
  readonly rows: typeof WINDOWS_REMOTE_ACCESS_DECISION_ROWS;
  readonly ownerBindings: typeof WINDOWS_REMOTE_ACCESS_OWNER_BINDINGS;
  readonly maxActivePanes: number;
}

export const DEFAULT_WINDOWS_REMOTE_ACCESS_POLICY: WindowsRemoteAccessPolicy = Object.freeze({
  rows: WINDOWS_REMOTE_ACCESS_DECISION_ROWS,
  ownerBindings: WINDOWS_REMOTE_ACCESS_OWNER_BINDINGS,
  maxActivePanes: 32,
});

export interface WindowsRemoteAccessInput {
  readonly profileSelected: boolean;
  readonly transportConnected: boolean;
  readonly fileBrowserRequested: boolean;
  readonly cleanupRequested: boolean;
  readonly activePaneCount: number;
}

export interface WindowsRemoteAccessResult {
  readonly fact: string;
  readonly primaryOperator: string;
  readonly terminalStatus: string;
  readonly showFileBrowser: boolean;
  readonly clampedPaneCount: number;
}

export const WINDOWS_REMOTE_ACCESS_CLIENT_CHIP: WasmHostChip<
  WindowsRemoteAccessPolicy,
  WindowsRemoteAccessInput,
  WindowsRemoteAccessResult
> = {
  run(table, input) {
    return evalNetworkWasm<{ table: WindowsRemoteAccessPolicy; input: WindowsRemoteAccessInput }, WindowsRemoteAccessResult>(
      'windows.remote_access_client',
      { table, input },
    );
  },
};
