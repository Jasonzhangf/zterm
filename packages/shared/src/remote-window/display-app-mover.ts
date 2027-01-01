// @policy-table
import { evalV3ChipCold, makeV3Chip } from '../chips/v3-chip-wasm.js';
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

const evalSemanticsMiscChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('rw_semantics_misc_eval');

function virtualDisplayTargetRequest(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): Record<string, unknown> {
  return {
    op: 'is-virtual-display-target',
    appBundleId: target?.videoTarget?.appBundleId ?? null,
    windowId: target?.videoTarget?.windowId ?? null,
  };
}

export function isVirtualDisplayStreamTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  const { isVirtual } = evalSemanticsMiscChip(virtualDisplayTargetRequest(target));
  return Boolean(isVirtual);
}

export function resolveDisplayAppMoverMode(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): DisplayAppMoverMode {
  return evalV3ChipCold<Record<string, unknown>, DisplayAppMoverMode>('rw_semantics_misc_eval', {
    op: 'display-app-mover-mode',
    isDisplay: isDesktopDisplayTarget(target),
    isVirtual: isVirtualDisplayStreamTarget(target),
  });
}

function toMovableCandidate(target: RemoteWindowStreamTargetManifest) {
  return {
    videoTargetKind: target.videoTarget.kind,
    pid: target.videoTarget.pid,
    windowId: target.videoTarget.windowId,
    isDesktopDisplay: isDesktopDisplayTarget(target),
    hasCompositeWindows: Boolean(target.compositeWindows?.length),
  };
}

export function listMovableHostApps(
  targets: readonly RemoteWindowStreamTargetManifest[] | null | undefined,
): RemoteWindowStreamTargetManifest[] {
  const list = (Array.isArray(targets) && targets) || [];
  const out = evalSemanticsMiscChip({
    op: 'list-movable-host-apps',
    candidates: Array.from(list, toMovableCandidate),
  }) as { indices: number[] };
  function pickTarget(index: number): RemoteWindowStreamTargetManifest {
    return list[index]!;
  }
  return Array.from(out.indices, pickTarget);
}
