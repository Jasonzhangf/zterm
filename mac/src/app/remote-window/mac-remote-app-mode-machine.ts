// @policy-table
import type { RemoteWindowStreamTargetManifest } from '@zterm/shared';
import {
  runMacAppStreamModeEnabledOpsChip,
  runMacAppStreamModeTransitionChip,
  type MacAppStreamEnabledOpRow,
} from '../../operators/mac-app-stream-mode-chips';

export interface MacRemoteTiledSlotSpec {
  targetId: string;
  pid: number;
  windowId: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  origWidth?: number;
  origHeight?: number;
  title: string;
}

export type MacAppStreamMode =
  | 'DesktopStreaming'
  | 'AppPickerOpen'
  | 'LayoutPreview'
  | 'AppStreaming'
  | 'PanelAdjust';

export type MacAppStreamModeOp =
  | 'openPicker'
  | 'toggleDraftApp'
  | 'cancelPicker'
  | 'enterLayoutPreview'
  | 'exitLayoutPreview'
  | 'commitAppStream'
  | 'switchToDesktop'
  | 'enterPanelAdjust'
  | 'exitPanelAdjust';

export interface MacAppStreamReturnState {
  mode: 'DesktopStreaming' | 'AppStreaming';
  slots: MacRemoteTiledSlotSpec[];
}

export interface MacAppStreamModeState {
  mode: MacAppStreamMode;
  draftAppIds: string[];
  previewTargets: RemoteWindowStreamTargetManifest[];
  previewSlots: MacRemoteTiledSlotSpec[];
  returnState: MacAppStreamReturnState;
}

export type MacAppStreamModeAction =
  | {
      type: 'OPEN_PICKER';
      currentMode: 'DesktopStreaming' | 'AppStreaming';
      currentSelectedIds: string[];
      currentSlots: MacRemoteTiledSlotSpec[];
    }
  | { type: 'TOGGLE_DRAFT_APP'; targetId: string }
  | { type: 'CANCEL_PICKER' }
  | {
      type: 'ENTER_LAYOUT_PREVIEW';
      targets: RemoteWindowStreamTargetManifest[];
      slots: MacRemoteTiledSlotSpec[];
    }
  | { type: 'EXIT_LAYOUT_PREVIEW' }
  | { type: 'COMMIT_APP_STREAM' }
  | { type: 'SWITCH_TO_DESKTOP' }
  | { type: 'ENTER_PANEL_ADJUST' }
  | { type: 'EXIT_PANEL_ADJUST' }
  | { type: 'SYNC_EXTERNAL_MODE'; isAppMode: boolean };

export const MAC_APP_STAGE_MODE_ENABLED_OPS_TABLE: readonly MacAppStreamEnabledOpRow[] = [
  { op: 'openPicker', allowedStates: '*', disabledReason: 'picker unavailable' },
  { op: 'toggleDraftApp', allowedStates: ['AppPickerOpen'], disabledReason: 'picker closed' },
  { op: 'cancelPicker', allowedStates: ['AppPickerOpen'], disabledReason: 'picker closed' },
  { op: 'enterLayoutPreview', allowedStates: '*', disabledReason: 'no targets for preview' },
  { op: 'exitLayoutPreview', allowedStates: ['LayoutPreview'], disabledReason: 'not in layout preview' },
  { op: 'commitAppStream', allowedStates: '*', disabledReason: 'cannot commit app stream' },
  { op: 'switchToDesktop', allowedStates: '*', disabledReason: 'cannot switch to desktop' },
  { op: 'enterPanelAdjust', allowedStates: ['AppStreaming'], disabledReason: 'panel adjust only in AppStreaming' },
  { op: 'exitPanelAdjust', allowedStates: ['PanelAdjust'], disabledReason: 'not in PanelAdjust' },
];

export function createInitialMacAppStreamModeState(
  initialMode: 'DesktopStreaming' | 'AppStreaming' = 'DesktopStreaming',
): MacAppStreamModeState {
  return {
    mode: initialMode,
    draftAppIds: [],
    previewTargets: [],
    previewSlots: [],
    returnState: { mode: initialMode, slots: [] },
  };
}

export function enabledMacAppStreamModeOperations(state: MacAppStreamModeState) {
  return runMacAppStreamModeEnabledOpsChip(MAC_APP_STAGE_MODE_ENABLED_OPS_TABLE, state);
}

export function reduceMacAppStreamModeState(
  state: MacAppStreamModeState,
  action: MacAppStreamModeAction,
): MacAppStreamModeState {
  const result = runMacAppStreamModeTransitionChip(state, action);
  return result.matched ? result.next : state;
}

export function isRemoteInputLockedForMode(mode: MacAppStreamMode): boolean {
  return mode === 'LayoutPreview' || mode === 'PanelAdjust';
}

const sharedModeState = new Map<string, MacAppStreamModeState>();
const sharedModeListeners = new Map<string, Set<(s: MacAppStreamModeState) => void>>();

export function releaseSharedAppStreamModeState(key: string): void {
  sharedModeState.delete(key);
}

export function getSharedAppStreamModeState(key: string): MacAppStreamModeState {
  let current = sharedModeState.get(key);
  ((!current) ? (() => {
    current = createInitialMacAppStreamModeState('DesktopStreaming');
    sharedModeState.set(key, current);
  })() : undefined);
  return current;
}

export function dispatchSharedAppStreamModeAction(
  key: string,
  action: MacAppStreamModeAction,
): MacAppStreamModeState {
  const prev = getSharedAppStreamModeState(key);
  const next = reduceMacAppStreamModeState(prev, action);
  ((next !== prev) ? (() => {
    sharedModeState.set(key, next);
    sharedModeListeners.get(key)?.forEach((fn) => fn(next));
  })() : undefined);
  return next;
}

export function subscribeSharedAppStreamModeState(
  key: string,
  listener: (s: MacAppStreamModeState) => void,
): () => void {
  let set = sharedModeListeners.get(key);
  ((!set) ? (() => {
    set = new Set();
    sharedModeListeners.set(key, set);
  })() : undefined);
  set.add(listener);
  listener(getSharedAppStreamModeState(key));
  return () => {
    set?.delete(listener);
    ((set?.size === 0) ? (() => { sharedModeListeners.delete(key); })() : undefined);
  };
}
