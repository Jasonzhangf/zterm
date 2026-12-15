import { bindTypedChips, chip } from '@zterm/runtime-contracts';

export interface WindowsTargetRequest {
  readonly host: string;
  readonly port: number;
  readonly sessionName?: string;
}

export interface AdmittedWindowsTarget {
  readonly endpoint: string;
  readonly sessionName: string;
}

export const WINDOWS_TARGET_ADMISSION_CHIP = bindTypedChips<
  null,
  WindowsTargetRequest,
  AdmittedWindowsTarget
>('windows.workspace.target_admit', 'request', 'admitted_target', [
  chip('validate_host_and_port', 'request', 'validated_endpoint', 'Pure', (_ctx, req: WindowsTargetRequest) => {
    const host = req.host.trim();
    if (!host) {
      throw new Error('WINDOWS_TARGET_HOST_REQUIRED');
    }
    if (!Number.isInteger(req.port) || req.port < 1 || req.port > 65535) {
      throw new Error('WINDOWS_TARGET_PORT_INVALID');
    }
    return { endpoint: `${host}:${req.port}`, rawSession: req.sessionName };
  }),
  chip('normalize_session_name', 'validated_endpoint', 'admitted_target', 'Pure', (_ctx, s: { endpoint: string; rawSession?: string }): AdmittedWindowsTarget => ({
    endpoint: s.endpoint,
    sessionName: (s.rawSession ?? 'main').trim() || 'main',
  })),
]);
