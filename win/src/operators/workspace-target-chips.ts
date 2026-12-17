import { bindTypedChips, chip, type CompositeChip } from '@zterm/runtime-contracts';
import { decideRow } from '@zterm/shared/fsm/table-engine';
import {
  WINDOWS_REMOTE_ACCESS_DECISION_ROWS,
  WINDOWS_REMOTE_ACCESS_OWNER_BINDINGS,
} from '../config/ontology';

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

export const WINDOWS_TARGET_ADMISSION_CHIP: CompositeChip<
  WindowsTargetAdmissionPolicy,
  WindowsTargetRequest,
  AdmittedWindowsTarget
> = bindTypedChips('windows.workspace.target_admit', 'request', 'admitted_target', [
  chip(
    'validate_host_and_port',
    'request',
    'validated_endpoint',
    'Pure',
    (policy: WindowsTargetAdmissionPolicy, req: WindowsTargetRequest) => {
      const host = req.host.trim();
      if (!host) {
        throw new Error('WINDOWS_TARGET_HOST_REQUIRED');
      }
      if (!Number.isInteger(req.port) || req.port < policy.minPort || req.port > policy.maxPort) {
        throw new Error('WINDOWS_TARGET_PORT_INVALID');
      }
      return { endpoint: `${host}:${req.port}`, rawSession: req.sessionName };
    },
  ),
  chip(
    'normalize_session_name',
    'validated_endpoint',
    'admitted_target',
    'Pure',
    (policy: WindowsTargetAdmissionPolicy, s: { endpoint: string; rawSession?: string }): AdmittedWindowsTarget => ({
      endpoint: s.endpoint,
      sessionName: (s.rawSession ?? policy.defaultSessionName).trim() || policy.defaultSessionName,
    }),
  ),
]);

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

export const WINDOWS_REMOTE_ACCESS_CLIENT_CHIP: CompositeChip<
  WindowsRemoteAccessPolicy,
  WindowsRemoteAccessInput,
  WindowsRemoteAccessResult
> = bindTypedChips(
  'windows.remote_access_client',
  'arc.request',
  'arc.windows_remote_access_result',
  [
    chip(
      'select_and_resolve_profile',
      'arc.request',
      'arc.profile_resolved',
      'Read',
      (policy: WindowsRemoteAccessPolicy, input: WindowsRemoteAccessInput) => ({
        ...input,
        clampedPaneCount: Math.max(0, Math.min(policy.maxActivePanes, input.activePaneCount)),
      }),
    ),
    chip(
      'classify_transport_and_workspace_fact',
      'arc.profile_resolved',
      'arc.classified_workspace_fact',
      'Pure',
      (_policy: WindowsRemoteAccessPolicy, stage: WindowsRemoteAccessInput & { readonly clampedPaneCount: number }) => {
        const fact = stage.cleanupRequested
          ? 'cleanup_requested'
          : !stage.profileSelected
            ? 'profile_missing'
            : !stage.transportConnected
              ? 'transport_disconnected'
              : stage.fileBrowserRequested
                ? 'connected_with_files'
                : 'connected_terminal_only';
        return { fact, clampedPaneCount: stage.clampedPaneCount };
      },
    ),
    chip(
      'project_windows_shell_surface',
      'arc.classified_workspace_fact',
      'arc.windows_remote_access_result',
      'Pure',
      (policy: WindowsRemoteAccessPolicy, stage: { readonly fact: string; readonly clampedPaneCount: number }): WindowsRemoteAccessResult => {
        const row = decideRow(policy.rows, (candidate) => candidate.fact === stage.fact);
        return {
          fact: row.fact,
          primaryOperator: row.op,
          terminalStatus: row.terminalStatus,
          showFileBrowser: row.showFileBrowser,
          clampedPaneCount: stage.clampedPaneCount,
        };
      },
    ),
  ],
);
