import { bindTypedChips, chip, type CompositeChip } from '@zterm/runtime-contracts';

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
