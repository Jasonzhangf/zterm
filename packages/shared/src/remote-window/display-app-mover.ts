// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';
import type { RemoteWindowStreamTargetManifest } from '../connection/remote-window-protocol';
import { isDesktopDisplayTarget } from './remote-window-semantics';

export interface DisplayAppMoverMode {
  readonly visible: boolean;
  readonly mode: 'hidden' | 'physical-display' | 'virtual-display';
  readonly defaultFullscreen: boolean;
  readonly buttonLabel: string;
  readonly panelTitle: string;
  readonly itemActionLabel: string;
}

export function isVirtualDisplayStreamTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  return Boolean(target) && (
    target!.videoTarget.appBundleId === 'com.zterm.virtual-display'
    || Boolean(target!.videoTarget.windowId?.startsWith('display:virtual:'))
  );
}

export function resolveDisplayAppMoverMode(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): DisplayAppMoverMode {
  return evalNetworkWasm<{ input: { isDisplay: boolean; isVirtual: boolean } }, DisplayAppMoverMode>(
    'shared_remote_window_display_app_mover',
    { input: { isDisplay: isDesktopDisplayTarget(target), isVirtual: isVirtualDisplayStreamTarget(target) } },
  );
}

export function listMovableHostApps(
  targets: readonly RemoteWindowStreamTargetManifest[] | null | undefined,
): RemoteWindowStreamTargetManifest[] {
  const candidates = Array.isArray(targets)
    ? targets.filter((target) => (
        target.videoTarget.kind === 'app-window'
        && target.videoTarget.pid > 0
        && !isDesktopDisplayTarget(target)
        && !target.compositeWindows?.length
      ))
    : [];
  const keyOf = (target: RemoteWindowStreamTargetManifest) =>
    `${target.videoTarget.pid}:${target.videoTarget.windowId}`;
  return candidates.filter((target, index, list) => (
    list.findIndex((candidate) => keyOf(candidate) === keyOf(target)) === index
  ));
}
