import {
  evaluateEnabledOpsTable,
  evaluateFsmTable,
  type FsmEnabledOpRow,
  type FsmTransitionRow,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';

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

type MacAppModeTableMemory = MacAppStreamModeState & { state: MacAppStreamMode };

export const MAC_APP_STAGE_MODE_ENABLED_OPS_TABLE: readonly FsmEnabledOpRow<
  MacAppStreamMode,
  MacAppModeTableMemory,
  MacAppStreamModeOp
>[] = [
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

export const MAC_APP_STAGE_MODE_TRANSITION_TABLE: readonly FsmTransitionRow<
  MacAppStreamMode,
  MacAppModeTableMemory,
  MacAppStreamModeAction,
  undefined
>[] = [
  {
    from: '*',
    on: 'OPEN_PICKER',
    to: 'AppPickerOpen',
    reduce: (m, a) => {
      if (a.type !== 'OPEN_PICKER') return m;
      const returnState = m.mode === 'LayoutPreview'
        ? m.returnState
        : { mode: a.currentMode, slots: a.currentSlots };
      const draftAppIds = m.mode === 'LayoutPreview' && m.previewTargets.length > 0
        ? m.previewTargets.map((t) => t.streamTargetId)
        : a.currentSelectedIds.slice(0, 6);
      return { ...m, state: 'AppPickerOpen', mode: 'AppPickerOpen', draftAppIds, returnState };
    },
  },
  {
    from: 'AppPickerOpen',
    on: 'TOGGLE_DRAFT_APP',
    to: 'AppPickerOpen',
    reduce: (m, a) => {
      if (a.type !== 'TOGGLE_DRAFT_APP') return m;
      const exists = m.draftAppIds.includes(a.targetId);
      const nextDraft = exists
        ? m.draftAppIds.filter((id) => id !== a.targetId)
        : [...m.draftAppIds, a.targetId].slice(0, 6);
      return { ...m, draftAppIds: nextDraft };
    },
  },
  {
    from: ['AppPickerOpen', 'LayoutPreview'],
    on: ['CANCEL_PICKER', 'EXIT_LAYOUT_PREVIEW'],
    guard: (m, a) => (
      (m.mode === 'AppPickerOpen' && a.type === 'CANCEL_PICKER')
      || (m.mode === 'LayoutPreview' && a.type === 'EXIT_LAYOUT_PREVIEW')
    ),
    to: (m) => m.returnState.mode,
    reduce: (m, _a, _c, to) => ({
      state: to,
      mode: to,
      draftAppIds: [],
      previewTargets: [],
      previewSlots: [],
      returnState: m.returnState,
    }),
  },
  {
    from: '*',
    on: 'ENTER_LAYOUT_PREVIEW',
    guard: (_m, a) => a.type === 'ENTER_LAYOUT_PREVIEW' && a.targets.length > 0,
    to: 'LayoutPreview',
    reduce: (m, a) => {
      if (a.type !== 'ENTER_LAYOUT_PREVIEW') return m;
      return {
        ...m,
        state: 'LayoutPreview',
        mode: 'LayoutPreview',
        draftAppIds: a.targets.map((t) => t.streamTargetId),
        previewTargets: a.targets,
        previewSlots: a.slots,
      };
    },
  },
  {
    from: '*',
    on: 'COMMIT_APP_STREAM',
    to: 'AppStreaming',
    reduce: () => ({
      state: 'AppStreaming',
      mode: 'AppStreaming',
      draftAppIds: [],
      previewTargets: [],
      previewSlots: [],
      returnState: { mode: 'AppStreaming', slots: [] },
    }),
  },
  {
    from: '*',
    on: 'SWITCH_TO_DESKTOP',
    to: 'DesktopStreaming',
    reduce: () => ({
      state: 'DesktopStreaming',
      mode: 'DesktopStreaming',
      draftAppIds: [],
      previewTargets: [],
      previewSlots: [],
      returnState: { mode: 'DesktopStreaming', slots: [] },
    }),
  },
  {
    from: 'AppStreaming',
    on: 'ENTER_PANEL_ADJUST',
    to: 'PanelAdjust',
    reduce: (m) => ({ ...m, state: 'PanelAdjust', mode: 'PanelAdjust' }),
  },
  {
    from: 'PanelAdjust',
    on: 'EXIT_PANEL_ADJUST',
    to: 'AppStreaming',
    reduce: (m) => ({ ...m, state: 'AppStreaming', mode: 'AppStreaming' }),
  },
  {
    from: ['DesktopStreaming', 'AppStreaming'],
    on: 'SYNC_EXTERNAL_MODE',
    guard: (m, a) => a.type === 'SYNC_EXTERNAL_MODE' && m.mode !== (a.isAppMode ? 'AppStreaming' : 'DesktopStreaming'),
    to: (_m, a) => (a.type === 'SYNC_EXTERNAL_MODE' && a.isAppMode ? 'AppStreaming' : 'DesktopStreaming'),
    reduce: (m, _a, _c, to) => ({
      ...m,
      state: to,
      mode: to,
      returnState: { mode: to as 'DesktopStreaming' | 'AppStreaming', slots: [] },
    }),
  },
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
  return evaluateEnabledOpsTable(
    MAC_APP_STAGE_MODE_ENABLED_OPS_TABLE,
    { ...state, state: state.mode },
    undefined,
  );
}

export function reduceMacAppStreamModeState(
  state: MacAppStreamModeState,
  action: MacAppStreamModeAction,
): MacAppStreamModeState {
  const result = evaluateFsmTable(
    MAC_APP_STAGE_MODE_TRANSITION_TABLE,
    { ...state, state: state.mode },
    action,
    undefined,
  );
  if (!result.matched || result.refusedReason !== undefined) {
    return state;
  }
  const { state: _drop, ...nextState } = result.memory;
  return nextState;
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
  if (!current) {
    current = createInitialMacAppStreamModeState('DesktopStreaming');
    sharedModeState.set(key, current);
  }
  return current;
}

export function dispatchSharedAppStreamModeAction(
  key: string,
  action: MacAppStreamModeAction,
): MacAppStreamModeState {
  const prev = getSharedAppStreamModeState(key);
  const next = reduceMacAppStreamModeState(prev, action);
  if (next !== prev) {
    sharedModeState.set(key, next);
    sharedModeListeners.get(key)?.forEach((fn) => fn(next));
  }
  return next;
}

export function subscribeSharedAppStreamModeState(
  key: string,
  listener: (s: MacAppStreamModeState) => void,
): () => void {
  let set = sharedModeListeners.get(key);
  if (!set) {
    set = new Set();
    sharedModeListeners.set(key, set);
  }
  set.add(listener);
  listener(getSharedAppStreamModeState(key));
  return () => {
    set?.delete(listener);
    if (set?.size === 0) sharedModeListeners.delete(key);
  };
}
