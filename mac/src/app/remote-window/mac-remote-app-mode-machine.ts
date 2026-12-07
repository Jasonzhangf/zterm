import type { RemoteWindowStreamTargetManifest } from '@zterm/shared';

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

export function reduceMacAppStreamModeState(
  state: MacAppStreamModeState,
  action: MacAppStreamModeAction,
): MacAppStreamModeState {
  switch (action.type) {
    case 'OPEN_PICKER': {
      // If re-entering picker from LayoutPreview, preserve the original pre-preview returnState
      const returnState = state.mode === 'LayoutPreview'
        ? state.returnState
        : { mode: action.currentMode, slots: action.currentSlots };
      const draftAppIds = state.mode === 'LayoutPreview' && state.previewTargets.length > 0
        ? state.previewTargets.map((t) => t.streamTargetId)
        : action.currentSelectedIds.slice(0, 6);
      return {
        ...state,
        mode: 'AppPickerOpen',
        draftAppIds,
        returnState,
      };
    }

    case 'TOGGLE_DRAFT_APP': {
      if (state.mode !== 'AppPickerOpen') return state;
      const exists = state.draftAppIds.includes(action.targetId);
      const nextDraft = exists
        ? state.draftAppIds.filter((id) => id !== action.targetId)
        : [...state.draftAppIds, action.targetId].slice(0, 6);
      return {
        ...state,
        draftAppIds: nextDraft,
      };
    }

    case 'CANCEL_PICKER': {
      if (state.mode !== 'AppPickerOpen') return state;
      return {
        mode: state.returnState.mode,
        draftAppIds: [],
        previewTargets: [],
        previewSlots: [],
        returnState: state.returnState,
      };
    }

    case 'ENTER_LAYOUT_PREVIEW': {
      if (action.targets.length === 0) return state;
      return {
        ...state,
        mode: 'LayoutPreview',
        draftAppIds: action.targets.map((t) => t.streamTargetId),
        previewTargets: action.targets,
        previewSlots: action.slots,
      };
    }

    case 'EXIT_LAYOUT_PREVIEW': {
      if (state.mode !== 'LayoutPreview') return state;
      return {
        mode: state.returnState.mode,
        draftAppIds: [],
        previewTargets: [],
        previewSlots: [],
        returnState: state.returnState,
      };
    }

    case 'COMMIT_APP_STREAM': {
      return {
        mode: 'AppStreaming',
        draftAppIds: [],
        previewTargets: [],
        previewSlots: [],
        returnState: { mode: 'AppStreaming', slots: [] },
      };
    }

    case 'SWITCH_TO_DESKTOP': {
      return {
        mode: 'DesktopStreaming',
        draftAppIds: [],
        previewTargets: [],
        previewSlots: [],
        returnState: { mode: 'DesktopStreaming', slots: [] },
      };
    }

    case 'ENTER_PANEL_ADJUST': {
      if (state.mode !== 'AppStreaming') return state;
      return {
        ...state,
        mode: 'PanelAdjust',
      };
    }

    case 'EXIT_PANEL_ADJUST': {
      if (state.mode !== 'PanelAdjust') return state;
      return {
        ...state,
        mode: 'AppStreaming',
      };
    }

    case 'SYNC_EXTERNAL_MODE': {
      if (state.mode === 'AppPickerOpen' || state.mode === 'LayoutPreview' || state.mode === 'PanelAdjust') {
        return state;
      }
      const nextMode = action.isAppMode ? 'AppStreaming' : 'DesktopStreaming';
      if (state.mode === nextMode) return state;
      return {
        ...state,
        mode: nextMode,
        returnState: { mode: nextMode, slots: [] },
      };
    }
  }
}

export function isRemoteInputLockedForMode(mode: MacAppStreamMode): boolean {
  return mode === 'LayoutPreview' || mode === 'PanelAdjust';
}

const sharedModeState = new Map<string, MacAppStreamModeState>();
const sharedModeListeners = new Map<string, Set<(s: MacAppStreamModeState) => void>>();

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
  };
}
