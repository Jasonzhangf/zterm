// @policy-table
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

export interface WindowsProfileNormalizePolicy {
  readonly fallbackId: string;
  readonly defaultName: string;
  readonly defaultPort: number;
  readonly maxPort: number;
}

export interface WindowsProfileNormalizeRequest {
  readonly id?: string;
  readonly name: string;
  readonly bridgeHost: string;
  readonly bridgePort: number;
  readonly authToken?: string;
  readonly sessionName: string;
}

export interface NormalizedWindowsProfile {
  readonly id: string;
  readonly name: string;
  readonly bridgeHost: string;
  readonly bridgePort: number;
  readonly authToken: string | null;
  readonly sessionName: string;
}

export const WINDOWS_PROFILE_NORMALIZE_CHIP: WasmHostChip<
  WindowsProfileNormalizePolicy,
  WindowsProfileNormalizeRequest,
  NormalizedWindowsProfile
> = {
  run(table, input) {
    return evalNetworkWasm<{ table: WindowsProfileNormalizePolicy; input: WindowsProfileNormalizeRequest }, NormalizedWindowsProfile>(
      'windows.profile.normalize',
      { table, input },
    );
  },
};

export interface WindowsProfileValidationPolicy {
  readonly minPort: number;
  readonly maxPort: number;
  readonly errors: { readonly host: string; readonly port: string; readonly session: string };
}

export interface WindowsProfileValidationRequest {
  readonly bridgeHost: string;
  readonly bridgePort: number;
  readonly sessionName: string;
}

export interface WindowsProfileValidationResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export const WINDOWS_PROFILE_VALIDATION_CHIP: WasmHostChip<
  WindowsProfileValidationPolicy,
  WindowsProfileValidationRequest,
  WindowsProfileValidationResult
> = {
  run(table, input) {
    return evalNetworkWasm<{ table: WindowsProfileValidationPolicy; input: WindowsProfileValidationRequest }, WindowsProfileValidationResult>(
      'windows.profile.validate',
      { table, input },
    );
  },
};

export interface WindowsWorkspaceOpenPlanRequest {
  readonly tabCount: number;
  readonly firstTargetNull: boolean;
}

export interface WindowsWorkspaceOpenPlan {
  readonly replaceEmpty: boolean;
  readonly append: boolean;
}

export const WINDOWS_WORKSPACE_OPEN_PLAN_CHIP: WasmHostChip<Record<string, never>, WindowsWorkspaceOpenPlanRequest, WindowsWorkspaceOpenPlan> = {
  run(table, input) {
    return evalNetworkWasm<{ table: Record<string, never>; input: WindowsWorkspaceOpenPlanRequest }, WindowsWorkspaceOpenPlan>(
      'windows.workspace.open_plan',
      { table, input },
    );
  },
};

export interface WindowsWorkspaceClosePlanRequest {
  readonly paneTabCount: number;
  readonly closingActive: boolean;
  readonly closingIndex: number;
  readonly remainingCount: number;
}

export interface WindowsWorkspaceClosePlan {
  readonly closePane: boolean;
  readonly nextActiveIndex: number;
}

export const WINDOWS_WORKSPACE_CLOSE_PLAN_CHIP: WasmHostChip<Record<string, never>, WindowsWorkspaceClosePlanRequest, WindowsWorkspaceClosePlan> = {
  run(table, input) {
    return evalNetworkWasm<{ table: Record<string, never>; input: WindowsWorkspaceClosePlanRequest }, WindowsWorkspaceClosePlan>(
      'windows.workspace.close_plan',
      { table, input },
    );
  },
};

export interface WindowsWorkspaceMovePlanRequest {
  readonly samePane: boolean;
  readonly sourceFound: boolean;
  readonly targetFound: boolean;
  readonly tabFound: boolean;
  readonly tabHasTarget: boolean;
  readonly remainingSourceCount: number;
  readonly targetTabCount: number;
  readonly targetFirstTabIsEmpty: boolean;
}

export interface WindowsWorkspaceMovePlan {
  readonly allowed: boolean;
  readonly sourceNeedsEmpty: boolean;
  readonly replaceTargetEmpty: boolean;
}

export const WINDOWS_WORKSPACE_MOVE_PLAN_CHIP: WasmHostChip<Record<string, never>, WindowsWorkspaceMovePlanRequest, WindowsWorkspaceMovePlan> = {
  run(table, input) {
    return evalNetworkWasm<{ table: Record<string, never>; input: WindowsWorkspaceMovePlanRequest }, WindowsWorkspaceMovePlan>(
      'windows.workspace.move_plan',
      { table, input },
    );
  },
};
