import { decideRow } from '../fsm/table-engine';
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

// @table:decisions object=RemoteWindowStream module=display-app-mover
export const DISPLAY_APP_MOVER_MODE_ROWS = [
  {
    isDisplay: false,
    isVirtual: null,
    visible: false,
    mode: 'hidden' as const,
    defaultFullscreen: false,
    buttonLabel: '',
    panelTitle: '',
    itemActionLabel: '',
  },
  {
    isDisplay: true,
    isVirtual: true,
    visible: true,
    mode: 'virtual-display' as const,
    defaultFullscreen: true,
    buttonLabel: '移入全屏',
    panelTitle: '选择 APP 移入虚拟屏并全屏',
    itemActionLabel: '移入并全屏',
  },
  {
    isDisplay: true,
    isVirtual: false,
    visible: true,
    mode: 'physical-display' as const,
    defaultFullscreen: false,
    buttonLabel: '移入应用',
    panelTitle: '选择 APP 移到此屏幕',
    itemActionLabel: '移到此屏',
  },
] as const;

export function isVirtualDisplayStreamTarget(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): boolean {
  if (!target) return false;
  return (
    target.videoTarget.appBundleId === 'com.zterm.virtual-display'
    || Boolean(target.videoTarget.windowId?.startsWith('display:virtual:'))
  );
}

export function resolveDisplayAppMoverMode(
  target: RemoteWindowStreamTargetManifest | null | undefined,
): DisplayAppMoverMode {
  const isDisplay = isDesktopDisplayTarget(target);
  const isVirtual = isVirtualDisplayStreamTarget(target);
  const row = decideRow(
    DISPLAY_APP_MOVER_MODE_ROWS,
    (candidate) => candidate.isDisplay === isDisplay
      && (candidate.isVirtual === null || candidate.isVirtual === isVirtual),
  );
  return {
    visible: row.visible,
    mode: row.mode,
    defaultFullscreen: row.defaultFullscreen,
    buttonLabel: row.buttonLabel,
    panelTitle: row.panelTitle,
    itemActionLabel: row.itemActionLabel,
  };
}

export function listMovableHostApps(
  targets: readonly RemoteWindowStreamTargetManifest[] | null | undefined,
): RemoteWindowStreamTargetManifest[] {
  if (!targets || targets.length === 0) return [];
  const seen = new Set<string>();
  const apps: RemoteWindowStreamTargetManifest[] = [];
  for (const target of targets) {
    if (
      target.videoTarget.kind !== 'app-window'
      || !(target.videoTarget.pid > 0)
      || isDesktopDisplayTarget(target)
      || Boolean(target.compositeWindows?.length)
    ) {
      continue;
    }
    const key = `${target.videoTarget.pid}:${target.videoTarget.windowId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    apps.push(target);
  }
  return apps;
}
