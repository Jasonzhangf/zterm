// @policy-table
import { createStorageSchemaTable, isAndroidRemoteTarget } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  remoteWindowDirectImeSignalChannel,
  remoteWindowFavoritesSignalChannel,
  remoteWindowInputAckSignalChannel,
} from '@zterm/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Keyboard } from '@capacitor/keyboard';
import { ImeAnchor } from '../../plugins/ImeAnchorPlugin';
import { RemoteDisplayAppMover } from './RemoteDisplayAppMover';
import { RemoteTransferHubPanel, type StagedTransferHubItem } from './RemoteTransferHubPanel';
import { RemoteWindowIcon } from './remote-window-icons';
import { RemoteWindowPcKeyboard } from './RemoteWindowPcKeyboard';
import {
  openFileHubSignalChannel,
  registerActiveRemoteWindowDropTarget,
  remoteWindowDirectDropChannel,
} from '../../lib/harmony-drop-bridge';
import { useStoredRemoteWindowQuickPhrases } from '../../hooks/useRemoteWindowShortcutStorage';
import type { RemoteWindowInputEventPayload, RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { SharedDragHandlers } from './draggable-bubble-shared';
import { useStreamCornerDrag } from './useStreamCornerDrag';
import type { RemoteWindowCorner } from './remote-window-overlay-constants';
import {
  REMOTE_WINDOW_FOUR_CORNER_CONFIG,
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE,
  dispatchRemoteWindowStandaloneEnter,
  dispatchRemoteWindowStandaloneText,
  readRemoteWindowFavoriteApps,
  resolveRemoteWindowBottomDockLayout,
  resolveRemoteWindowBottomOcclusionPx,
  resolveRemoteWindowFavoriteQuickSlots,
  toggleRemoteWindowFavoriteApp,
  type RemoteWindowFavoriteAppEntry,
  type RemoteWindowOrientationPolicy,
  type RemoteWindowPasteShortcut,
} from './remote-window-overlay-helpers';
import {
  REMOTE_WINDOW_QUICK_TRANSFER_ACTIONS_TABLE,
  decideRemoteWindowComposerIme,
  decideRemoteWindowComposerEnterAction,
  decideRemoteWindowInputTriggerAction,
  isMobileImeEnterBeforeInput,
  isRemoteWindowBrowserStreamTarget,
  classifyHarmonyImeText,
  decideHarmonyImeRoute,
  decideRemoteWindowDockOcclusionPlan,
  decideRemoteWindowDraftAckSettle,
  decideRemoteWindowPcKeyDispatch,
  decideRemoteWindowPcKeyboardTransition,
  parseRemoteWindowQuickPhraseSequence,
  remoteWindowPcKeyboardStateSignalChannel,
  remoteWindowQuickInputCommandChannel,
  resolveRemoteWindowBrowserNavShortcuts,
  resolveRemoteWindowHostClipboardShortcuts,
  resolveRemoteWindowInputTriggerPresentation,
  type PcKeyboardModifiers,
  type PcKeyboardOverlayEvent,
  type PcKeyboardView,
} from './remote-window-bottom-docks-policy';
import {
  decideFourCornerToolSurface,
  resolveFourCornerLayerSpec,
} from './four-corner-menu-policy';

function keyboardBridge() {
  return (window as Window & { ZTermHarmonyKeyboard?: { show(): void; hide?(): void; showRemoteIme?(): void } }).ZTermHarmonyKeyboard;
}

type HarmonyImeWindow = Window & {
  ZTermHarmonyIme?: {
    onText(text: string): void;
    onDelete(length: number): void;
    onEnter(): void;
  };
};

const DIRECT_IME_SENTINEL = '\u200b';

function resetDirectImeProxyValue(el: HTMLTextAreaElement) {
  el.value = DIRECT_IME_SENTINEL;
  try {
    el.setSelectionRange(1, 1);
  } catch {
    // ignore selection errors on detached inputs
  }
}

function showKeyboard() {
  const bridge = keyboardBridge();
  ((bridge?.show) ? (() => { bridge.show(); })() : (() => { void Keyboard.show().catch(() => undefined); })());
}

function hideKeyboard() {
  const bridge = keyboardBridge();
  ((bridge?.hide) ? (() => { bridge.hide(); })() : (() => { void Keyboard.hide().catch(() => undefined); })());
}

let isFocusingComposer = false;

function focusComposer(editor: HTMLTextAreaElement, options?: { remoteTriggered?: boolean }) {
const bridge = keyboardBridge();
const action = decideRemoteWindowComposerIme({
    readOnly: editor.readOnly,
    hasHarmonyShowBridge: typeof bridge?.show === 'function',
  });
return (action === 'none') ? (() => { return; })() : (() => {
((options?.remoteTriggered) ? (() => {
    void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
  })() : undefined);
isFocusingComposer = true;
try {
    editor.focus({ preventScroll: true });
  } finally {
    isFocusingComposer = false;
  }
return (document.activeElement !== editor) ? (() => { return; })() : (action === 'arkweb') ? (() => {
    ((options?.remoteTriggered && bridge?.showRemoteIme) ? (() => { bridge.showRemoteIme(); })() : (() => { bridge!.show(); })());
    return;
  })() : (() => {
void Keyboard.show().catch(() => undefined);
((options?.remoteTriggered && typeof window !== 'undefined') ? (() => {
    window.setTimeout(() => {
      ((document.activeElement === editor) ? (() => {
        void Keyboard.show().catch(() => undefined);
      })() : undefined);
    }, 60);
  })() : undefined);
})();
})();
}

export interface RemoteWindowBottomDocksProps {
  workspace?: boolean;
  inputBlocked?: boolean;
  suppressCornerTriggers?: boolean;
  leftRailInsetPx?: number;
  rightRailInsetPx?: number;
  openCorner?: RemoteWindowCorner | null;
  onToggleCorner?: (corner: RemoteWindowCorner) => void;
  onInputExpandedChange?: (expanded: boolean) => void;
  onScreenshot?: () => void;
  screenshotBusy?: boolean;
  onToggleMore?: () => void;
  moreOpen?: boolean;
  displayOrientation?: RemoteWindowOrientationPolicy;
  onToggleOrientation?: () => void;
  landscapeFloating?: boolean;
  activeSessionId?: string | null;
  streamId?: string | null;
  activeTarget: RemoteWindowStreamTargetManifest;
  targets: RemoteWindowStreamTargetManifest[];
  browserOnly?: boolean;
  imeOpen: boolean;
  bottomInsetPx: number;
  bottomChromeInsetPx: number;
  pasteShortcut: RemoteWindowPasteShortcut;
  quickBarExpanded: boolean;
  onToggleQuickBar: () => void;
  quickBarPillButtonRef: RefObject<HTMLButtonElement | null>;
  quickBarPillHandlers: SharedDragHandlers;
  suppressQuickBarPillClickRef: RefObject<boolean>;
  quickBarDockRef: RefObject<HTMLDivElement | null>;
  suppressBackgroundCloseUntilRef: RefObject<number>;
  onRequestKeyboard: (owner?: 'composer') => void;
  remoteTextInputFocusNonce?: number;
  remoteTextInputBlurNonce?: number;
  onStageRelayout?: () => void;
  onMoveAppToDisplay?: (target: RemoteWindowStreamTargetManifest, fullscreen: boolean) => boolean | void;
  onRefreshTargets?: () => void;
  onSelectTarget: (target: RemoteWindowStreamTargetManifest) => void;
  onBottomOcclusionChange?: (heightPx: number) => void;
  streamDebugInfo?: {
    frameSize?: { width: number; height: number } | null;
    fps?: number | null;
    uplinkBps?: number | null;
    downlinkBps?: number | null;
    sample?: {
      rttMs?: number | null;
      receivedPacketLossRatio?: number | null;
      availableOutgoingBitrateBps?: number | null;
    } | null;
  } | null;
  sendInput?: (
    sessionId: string,
    payload: Omit<RemoteWindowInputEventPayload, 'requestId'> & { requestId?: string },
  ) => unknown;
  onImagePaste?: (
    sessionId: string,
    file: File,
    options?: {
      clipboardOnly?: boolean;
      pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string; pasteShortcut: RemoteWindowPasteShortcut };
    },
  ) => Promise<void> | void;
  onFileAttach?: (
    sessionId: string,
    file: File,
    options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string } | { kind: 'downloads-reveal' } },
  ) => Promise<void> | void;
  renderStreamQuickBar: (props: {
    activeSessionId?: string | null;
    keyboardVisible: boolean;
    keyboardInsetPx: number;
    onToggleKeyboard: () => void;
    pcKeyboardOpen?: boolean;
    onTogglePcKeyboard?: () => void;
    onStageRelayout?: () => void;
    onImagePaste: (sessionId: string, file: File, options?: { clipboardOnly?: boolean }) => Promise<void> | void;
    onFileAttach: (sessionId: string, file: File, options?: { pasteTarget?: { kind: 'downloads-reveal' } }) => Promise<void> | void;
  }) => ReactNode;
}

const pillBaseStyle = {
  position: 'absolute' as const,
  zIndex: 112,
  minHeight: 36,
  padding: '6px 14px',
  borderRadius: 999,
  border: '1px solid var(--zterm-panel-border)',
  background: 'var(--zterm-panel-bg)',
  color: 'var(--zterm-panel-text)',
  fontSize: 13,
  fontWeight: 600,
};

interface QueuedOfflineSendItem {
  readonly draftKey: string | null;
  readonly text: string;
  readonly sequence: string;
  readonly targetId: string;
  readonly appendEnter?: boolean;
}

// @table:decisions object=RemoteWindowStream module=remote_window_bottom_docks
const OFFLINE_INPUT_DISPATCH_RULES = Object.freeze([
  { transportReady: true, action: 'send-now' as const },
  { transportReady: false, action: 'enqueue-fifo' as const },
]);

function decideOfflineInputDispatch(transportReady: boolean): 'send-now' | 'enqueue-fifo' {
  return decideWorkspaceExact(
    OFFLINE_INPUT_DISPATCH_RULES,
    { transportReady },
  ).action;
}

const PC_KEYBOARD_FLOATING_CELL = createStorageSchemaTable({
  floating: {
    kind: 'boolean',
    key: 'zterm:pc-keyboard-floating:v1',
    fallback: false,
    trueLiteral: '1',
    falseLiteral: '0',
  },
}).floating;

export function RemoteWindowBottomDocks({
  workspace = false,
  inputBlocked = false,
  suppressCornerTriggers = false,
  leftRailInsetPx = 0,
  rightRailInsetPx = 0,
  openCorner,
  onToggleCorner,
  onInputExpandedChange,
  onScreenshot,
  screenshotBusy = false,
  onToggleMore,
  moreOpen = false,
  landscapeFloating = false,
  activeSessionId,
  streamId,
  activeTarget,
  targets,
  browserOnly = false,
  imeOpen,
  bottomInsetPx,
  bottomChromeInsetPx,
  pasteShortcut,
  quickBarExpanded,
  onToggleQuickBar,
  quickBarPillButtonRef,
  quickBarPillHandlers,
  suppressQuickBarPillClickRef,
  quickBarDockRef,
  suppressBackgroundCloseUntilRef,
  onRequestKeyboard,
  remoteTextInputFocusNonce = 0,
  remoteTextInputBlurNonce = 0,
  onStageRelayout,
  onMoveAppToDisplay,
  onRefreshTargets,
  onSelectTarget,
  onBottomOcclusionChange,
  sendInput,
  onImagePaste,
  onFileAttach,
  renderStreamQuickBar,
}: RemoteWindowBottomDocksProps) {
  const quickPhraseActions = useStoredRemoteWindowQuickPhrases();
  const [localInputExpanded, setLocalInputExpanded] = useState(false);
  const [transferHubOpen, setTransferHubOpen] = useState(false);
  const [stagedHubItems, setStagedHubItems] = useState<StagedTransferHubItem[]>([]);
  const [directImeInput, setDirectImeInput] = useState<boolean>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.directIme.read(),
  );
  const directImeInputRef = useRef(directImeInput);
  const inputDockExpanded = onInputExpandedChange ? openCorner === 'input' : localInputExpanded;
  const setInputDockExpanded = onInputExpandedChange ?? setLocalInputExpanded;
  const showInputCard = inputDockExpanded && !!onInputExpandedChange;
  const toolsDrag = useStreamCornerDrag('bottom', openCorner === 'tools' || imeOpen);
  const inputDrag = useStreamCornerDrag('bottom', showInputCard || imeOpen);
  const lastRemoteTextInputFocusNonceRef = useRef(remoteTextInputFocusNonce);
  const lastRemoteTextInputBlurNonceRef = useRef(remoteTextInputBlurNonce);
  const draftKey = workspace ? JSON.stringify([activeSessionId, activeTarget.streamTargetId]) : null;
  const inputOwner = useRef({ draftKey, streamId });
  useLayoutEffect(() => {
return (!workspace || (inputOwner.current.draftKey === draftKey && inputOwner.current.streamId === streamId)) ? (() => { return; })() : (() => {
inputOwner.current = { draftKey, streamId };
lastRemoteTextInputFocusNonceRef.current = remoteTextInputFocusNonce;
lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
})();
}, [workspace, draftKey, streamId, remoteTextInputFocusNonce, remoteTextInputBlurNonce]);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const directImeProxyRef = useRef<HTMLTextAreaElement>(null);
  const directImeComposingRef = useRef(false);
  const composerComposingRef = useRef(false);
  const lastComposerEnterHandledAtRef = useRef(0);
  const focusComposerOnOpen = useRef(false);
  const focusComposerRemoteTriggeredRef = useRef(false);
  directImeInputRef.current = directImeInput;
  const setDirectImeInputPersisted = (next: boolean) => {
return (!REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.directIme.write(next)) ? (() => { return; })() : (() => {
setDirectImeInput(next);
remoteWindowDirectImeSignalChannel.publish(next);
})();
};
  useEffect(() => {
    return remoteWindowDirectImeSignalChannel.subscribe((next) => {
      setDirectImeInput(next);
      ((next) ? (() => {
        setInputDockExpanded(false);
      })() : (() => {
        // Leaving direct-IME mode: release native ImeAnchor focus lock so WebView
        // floating composer textarea can focus and receive typing without focus-stealing loops.
        void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
      })());
    });
  }, [setInputDockExpanded]);

  const wasInputDockExpandedRef = useRef(inputDockExpanded);
  const skipNextCloseHideRef = useRef(false);
  const hideKeyboardOnInputCollapse = () => {
    ((inputDockExpanded) ? (() => { skipNextCloseHideRef.current = true; })() : undefined);
    hideKeyboard();
  };
  useLayoutEffect(() => {
const wasExpanded = wasInputDockExpandedRef.current;
wasInputDockExpandedRef.current = inputDockExpanded;
((wasExpanded && !inputDockExpanded) ? (() => {
      const skip = skipNextCloseHideRef.current;
      skipNextCloseHideRef.current = false;
      ((!skip && !directImeInputRef.current) ? (() => {
        hideKeyboard();
      })() : undefined);
    })() : undefined);
return (!inputDockExpanded) ? (() => {
      return undefined;
    })() : (() => {
directImeProxyRef.current?.blur();
void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
return () => {
      void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
    };
})();
}, [inputDockExpanded]);

  const summonDirectImeOnly = useCallback(() => {
    setInputDockExpanded(false);
    setPcKeyboardOpen(false);
    const proxy = directImeProxyRef.current;
    ((proxy && !inputBlocked) ? (() => {
      resetDirectImeProxyValue(proxy);
      proxy.focus({ preventScroll: true });
    })() : undefined);
    onRequestKeyboard();
    const bridge = keyboardBridge();
    ((bridge?.showRemoteIme) ? (() => { bridge.showRemoteIme(); })() : (() => { showKeyboard(); })());
  }, [inputBlocked, onRequestKeyboard, setInputDockExpanded]);

  useLayoutEffect(() => {
return (remoteTextInputFocusNonce <= 0 || remoteTextInputFocusNonce === lastRemoteTextInputFocusNonceRef.current) ? (() => {
      return undefined;
    })() : (() => {
lastRemoteTextInputFocusNonceRef.current = remoteTextInputFocusNonce;
return (directImeInputRef.current) ? (() => {
      summonDirectImeOnly();
      return undefined;
    })() : (() => {
focusComposerOnOpen.current = true;
focusComposerRemoteTriggeredRef.current = true;
setPcKeyboardOpen(false);
setInputDockExpanded(true);
((composerRef.current) ? (() => {
      focusComposerOnOpen.current = false;
      focusComposerRemoteTriggeredRef.current = false;
      focusComposer(composerRef.current, { remoteTriggered: true });
    })() : undefined);
})();
})();
}, [remoteTextInputFocusNonce, setInputDockExpanded, summonDirectImeOnly]);

  // ArkWeb needs the actual editor focused at commit. Upload previews also
  // expand this dock, but must not summon the keyboard.
  useLayoutEffect(() => {
return (!focusComposerOnOpen.current || !composerRef.current) ? (() => { return; })() : (() => {
const remoteTriggered = focusComposerRemoteTriggeredRef.current;
focusComposerOnOpen.current = false;
focusComposerRemoteTriggeredRef.current = false;
focusComposer(composerRef.current, { remoteTriggered });
})();
}, [inputDockExpanded, openCorner, remoteTextInputFocusNonce]);

  useLayoutEffect(() => {
return (remoteTextInputBlurNonce <= 0 || remoteTextInputBlurNonce === lastRemoteTextInputBlurNonceRef.current) ? (() => {
      return undefined;
    })() : (() => {
lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
focusComposerOnOpen.current = false;
focusComposerRemoteTriggeredRef.current = false;
hideKeyboardOnInputCollapse();
setInputDockExpanded(false);
setPcKeyboardOpen(false);
const active = document.activeElement;
((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) ? (() => {
      active.blur();
    })() : (() => {
      const el = composerRef.current;
      ((el && active === el) ? (() => {
        el.blur();
      })() : undefined);
    })());
directImeProxyRef.current?.blur();
void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
((directImeInputRef.current) ? (() => {
      void ImeAnchor?.hide?.()?.catch?.(() => undefined);
    })() : undefined);
return undefined;
})();
}, [remoteTextInputBlurNonce, setInputDockExpanded]);
  const [pcKeyboardOpen, setPcKeyboardOpen] = useState(false);
  const [pcKeyboardView, setPcKeyboardView] = useState<PcKeyboardView>('main');
  const [pcKeyboardFloatingPref, setPcKeyboardFloatingPref] = useState<boolean>(() =>
    PC_KEYBOARD_FLOATING_CELL.read());
  const [pcKeyboardFloatingPos, setPcKeyboardFloatingPos] = useState<{ left: number; top: number } | undefined>(undefined);
  const [pcViewportSize, setPcViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));
  useEffect(() => {
return (typeof window === 'undefined') ? (() => { return undefined; })() : (() => {
const syncViewport = () => setPcViewportSize({ width: window.innerWidth, height: window.innerHeight });
syncViewport();
window.addEventListener('resize', syncViewport);
return () => window.removeEventListener('resize', syncViewport);
})();
}, []);
  const pcKeyboardWideScreen = pcViewportSize.width >= 700;
  const pcKeyboardFloating = pcKeyboardWideScreen && pcKeyboardFloatingPref;
  const togglePcKeyboardFloating = useCallback(() => {
    setPcKeyboardFloatingPref((prev) => {
      const next = !prev;
      PC_KEYBOARD_FLOATING_CELL.write(next);
      return next;
    });
  }, []);
  const [pcComboMode, setPcComboMode] = useState(false);
  const [pcMods, setPcMods] = useState<{ ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }>({
    ctrl: false,
    shift: false,
    alt: false,
    meta: false,
  });
  const [measuredInputDockHeightPx, setMeasuredInputDockHeightPx] = useState(0);
  const [drafts, setDrafts] = useState(() =>
    new Map<string, string>(Object.entries(REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.workspaceDrafts.read())),
  );
  const [standaloneDraft, setStandaloneDraft] = useState<string>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.read(),
  );
  const inputDockDraft = draftKey ? drafts.get(draftKey) ?? '' : standaloneDraft;
  const setInputDockDraft = useCallback((text: string) => {
return (!draftKey) ? (() => {
      setStandaloneDraft(text);
      return;
    })() : (() => {
setDrafts(previous => {
      const next = new Map(previous);
      ((text) ? (() => {
        next.delete(draftKey);
        next.set(draftKey, text);
      })() : (() => {
        next.delete(draftKey);
      })());
      REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.workspaceDrafts.write(Object.fromEntries(next));
      return next;
    });
})();
}, [draftKey]);
  const inputDockDraftRef = useRef(inputDockDraft);
  inputDockDraftRef.current = inputDockDraft;
  useEffect(() => {
return (workspace) ? (() => { return; })() : (() => {
((inputDockDraft || queuedOfflineSendsRef.current.length === 0) ? (() => {
      REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.write(inputDockDraft);
    })() : undefined);
})();
}, [workspace, inputDockDraft]);
  const pendingDraftSendRef = useRef<{
    text: string;
    sequence: string;
    targetId: string;
    attempts: number;
    retryTimerId: number | null;
  } | null>(null);
  const queuedOfflineSendsRef = useRef<QueuedOfflineSendItem[]>([]);
  const [dialogUploadPreviews, setDialogUploadPreviews] = useState<Array<{
    id: string;
    url: string;
    name: string;
    kind?: 'image' | 'file';
    status: 'uploading' | 'done' | 'error';
    error?: string;
  }>>([]);
  const [dialogTransferStatus, setDialogTransferStatus] = useState<string | null>(null);
  const dialogImageInputRef = useRef<HTMLInputElement | null>(null);
  const dialogFileInputRef = useRef<HTMLInputElement | null>(null);
  const [lastSentDraft, setLastSentDraft] = useState<string>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.lastSentDraft.read(),
  );
  const [autoCollapseAfterSend, setAutoCollapseAfterSend] = useState<boolean>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.autoCollapseAfterSend.read(),
  );
  const [favoriteApps, setFavoriteApps] = useState<Record<string, RemoteWindowFavoriteAppEntry>>(() => readRemoteWindowFavoriteApps());
  const showQuickBar = !pcKeyboardOpen && (openCorner !== undefined
    ? openCorner === 'tools' && (landscapeFloating || !inputDockExpanded)
    : quickBarExpanded && (landscapeFloating || !inputDockExpanded));
  const inputDockRef = useRef<HTMLDivElement | null>(null);
  const pcKeyboardPanelRef = useRef<HTMLDivElement | null>(null);
  const pcSwipeRef = useRef<{ startX: number; startY: number; handled: boolean } | null>(null);
  const pcSwipeConsumedAtRef = useRef(0);
  const pendingEnterTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => () => {
    ((pendingEnterTimerRef.current !== null) ? (() => {
      window.clearTimeout(pendingEnterTimerRef.current);
      pendingEnterTimerRef.current = null;
    })() : undefined);
    ((pendingDraftSendRef.current?.retryTimerId != null) ? (() => {
      window.clearTimeout(pendingDraftSendRef.current.retryTimerId);
      pendingDraftSendRef.current.retryTimerId = null;
    })() : undefined);
    pendingDraftSendRef.current = null;
  }, [draftKey]);

  useLayoutEffect(() => {
const pending = pendingDraftSendRef.current;
return (!pending) ? (() => { return; })() : (inputBlocked) ? (() => {
      ((pending.retryTimerId != null) ? (() => {
        window.clearTimeout(pending.retryTimerId);
        pending.retryTimerId = null;
      })() : undefined);
      pendingDraftSendRef.current = null;
      return;
    })() : (() => {
((!streamId || !sendInput) ? (() => {
      ((pending.retryTimerId != null) ? (() => {
        window.clearTimeout(pending.retryTimerId);
        pending.retryTimerId = null;
      })() : undefined);
      ((!queuedOfflineSendsRef.current.some((item) => item.sequence === pending.sequence)) ? (() => {
        queuedOfflineSendsRef.current.push({
          draftKey,
          text: pending.text,
          sequence: pending.sequence,
          targetId: pending.targetId,
        });
      })() : undefined);
      pendingDraftSendRef.current = null;
      setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
    })() : undefined);
})();
}, [draftKey, inputBlocked, streamId, Boolean(sendInput)]);

  const inputDockDraftRefForIme = inputDockDraftRef;
  useEffect(() => {
return (typeof window === 'undefined' || !keyboardBridge()) ? (() => {
      return undefined;
    })() : (() => {
const targetId = activeTarget.streamTargetId;
const handler = {
      onText(text: string) {
const textKind = classifyHarmonyImeText(text);
const editor = composerRef.current;
const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(inputBlocked),
          inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind,
        });
return (route === 'ignore') ? (() => { return; })() : (route === 'composer' && editor) ? (() => {
const cur = inputDockDraftRefForIme.current;
const selectionAligned = editor.value === cur;
const start = selectionAligned ? (editor.selectionStart ?? cur.length) : cur.length;
const end = selectionAligned ? (editor.selectionEnd ?? start) : start;
return (textKind === 'enter-only') ? (() => {
            ((cur.trimEnd()) ? (() => {
              submitStandaloneTextRef.current();
            })() : (() => { ((activeSessionId && streamId && sendInput) ? (() => {
              dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
            })() : undefined); })());
            return;
          })() : (textKind === 'text-with-trailing-enter') ? (() => {
            const body = text.replace(/[\r\n]+$/, '');
            const next = `${cur.slice(0, start)}${body}${cur.slice(end)}`;
            setInputDockDraft(next);
            inputDockDraftRefForIme.current = next;
            ((next.trim()) ? (() => {
              submitStandaloneTextRef.current();
            })() : undefined);
            return;
          })() : (() => {
const next = `${cur.slice(0, start)}${text}${cur.slice(end)}`;
inputDockDraftRefForIme.current = next;
setInputDockDraft(next);
return;
})();
})() : (decideOfflineInputDispatch(Boolean(activeSessionId && streamId && sendInput)) === 'enqueue-fifo') ? (() => {
          const body = textKind === 'text-with-trailing-enter' ? text.replace(/[\r\n]+$/, '') : text;
          ((body) ? (() => {
            queuedOfflineSendsRef.current.push({
              draftKey,
              text: body,
              sequence: `ime-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              targetId,
              appendEnter: textKind === 'text-with-trailing-enter',
            });
            setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
          })() : undefined);
          return;
        })() : (route === 'direct-enter') ? (() => {
          dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
          return;
        })() : (route === 'direct-text-then-enter') ? (() => {
          const body = text.replace(/[\r\n]+$/, '');
          for (let __policyOnce6 = (body) ? 1 : 0; __policyOnce6-- > 0;) {
            const sent = dispatchRemoteWindowStandaloneText({
              activeSessionId,
              streamId,
              targetId,
              text: body,
              sendInput,
            });
            for (let __policyOnce24 = (!sent) ? 1 : 0; __policyOnce24-- > 0;) {
              setDialogTransferStatus('发送失败，请检查远端连接');
              return;
            }
          }
          dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
          return;
        })() : (() => {
const sent = dispatchRemoteWindowStandaloneText({
          activeSessionId,
          streamId,
          targetId,
          text,
          sendInput,
        });
((!sent) ? (() => {
          setDialogTransferStatus('发送失败，请检查远端连接');
        })() : undefined);
})();
},
      onDelete(length: number) {
const editor = composerRef.current;
const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(inputBlocked),
          inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind: 'plain-text',
        });
return (route === 'ignore') ? (() => { return; })() : (() => {
const count = Math.max(1, Math.min(256, Math.trunc(length) || 1));
return (route === 'composer' && editor) ? (() => {
          const cur = inputDockDraftRefForIme.current;
          const selectionAligned = editor.value === cur;
          const start = selectionAligned ? (editor.selectionStart ?? cur.length) : cur.length;
          const end = selectionAligned ? (editor.selectionEnd ?? start) : start;
          const next = start !== end
            ? `${cur.slice(0, start)}${cur.slice(end)}`
            : `${cur.slice(0, Math.max(0, start - count))}${cur.slice(end)}`;
          inputDockDraftRefForIme.current = next;
          setInputDockDraft(next);
          return;
        })() : (!activeSessionId || !streamId || !sendInput) ? (() => { return; })() : (() => {
for (let i = 0; i < count; i += 1) {
          sendInput(activeSessionId, {
            streamId,
            targetId,
            event: { kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' },
          });
          sendInput(activeSessionId, {
            streamId,
            targetId,
            event: { kind: 'key', phase: 'up', key: 'Backspace', code: 'Backspace' },
          });
        }
})();
})();
},
      onEnter() {
const editor = composerRef.current;
const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(inputBlocked),
          inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind: 'enter-only',
        });
return (route === 'ignore') ? (() => { return; })() : (route === 'composer' && editor) ? (() => {
          const cur = inputDockDraftRefForIme.current.trimEnd();
          ((cur) ? (() => {
            submitStandaloneTextRef.current();
          })() : (() => { ((activeSessionId && streamId && sendInput) ? (() => {
            dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
          })() : undefined); })());
          return;
        })() : (!activeSessionId || !streamId || !sendInput) ? (() => {
          setDialogTransferStatus('输入连接未就绪，回车未发送');
          return;
        })() : (() => {
dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
})();
},
    };
const imeWin = window as HarmonyImeWindow;
imeWin.ZTermHarmonyIme = handler;
return () => {
      ((imeWin.ZTermHarmonyIme === handler) ? (() => {
        delete imeWin.ZTermHarmonyIme;
      })() : undefined);
    };
})();
}, [activeSessionId, activeTarget.streamTargetId, inputBlocked, inputDockExpanded, sendInput, setInputDockDraft, streamId]);

  // Only clear persisted draft once daemon confirms receipt via remote-window-input-ack.
  useEffect(() => {
return (typeof window === 'undefined') ? (() => { return undefined; })() : (() => {
const onInputAck = (detail: { sequence?: string; streamId?: string; targetId?: string }) => {
const pending = pendingDraftSendRef.current;
const settlement = decideRemoteWindowDraftAckSettle({
        pending: pending ? { text: pending.text, sequence: pending.sequence, targetId: pending.targetId } : null,
        ackSequence: detail?.sequence,
        ackStreamId: detail?.streamId,
        ackTargetId: detail?.targetId,
        workspace,
        activeStreamId: streamId,
        currentDraftText: inputDockDraftRef.current,
      });
return (settlement.action === 'ignore-unmatched-ack' || !pending) ? (() => {
        return;
      })() : (() => {
((pending.retryTimerId !== null) ? (() => {
        window.clearTimeout(pending.retryTimerId);
      })() : undefined);
pendingDraftSendRef.current = null;
((settlement.shouldClearDraft) ? (() => {
        ((!workspace) ? (() => { REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.clear(); })() : undefined);
        setInputDockDraft('');
      })() : undefined);
setDialogTransferStatus(null);
((settlement.shouldScheduleAutoEnter) ? (() => {
        ((pendingEnterTimerRef.current !== null) ? (() => {
          window.clearTimeout(pendingEnterTimerRef.current);
        })() : undefined);
        const ackTargetId = pending.targetId;
        pendingEnterTimerRef.current = window.setTimeout(() => {
          pendingEnterTimerRef.current = null;
          dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId: ackTargetId, sendInput });
        }, REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.autoEnterDelayMs);
      })() : undefined);
})();
};
return remoteWindowInputAckSignalChannel.subscribe(onInputAck);
})();
}, [activeSessionId, sendInput, streamId, draftKey]);

  useEffect(() => {
    return remoteWindowFavoritesSignalChannel.subscribe(() => setFavoriteApps(readRemoteWindowFavoriteApps()));
  }, []);

  useLayoutEffect(() => {
const reportInputHeight = () => {
      const inputH = inputDockExpanded ? (inputDockRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const nextInputH = inputH > 0 ? Math.ceil(inputH) : 0;
      setMeasuredInputDockHeightPx((prev) => (prev === nextInputH ? prev : nextInputH));
    };
reportInputHeight();
return (!inputDockExpanded || typeof ResizeObserver !== 'function' || !inputDockRef.current) ? (() => { return undefined; })() : (() => {
const observer = new ResizeObserver(reportInputHeight);
observer.observe(inputDockRef.current);
return () => observer.disconnect();
})();
}, [inputDockExpanded]);

  useLayoutEffect(() => {
const report = () => {
      
      const quickH = showQuickBar ? (quickBarDockRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const pcRect = pcKeyboardOpen ? pcKeyboardPanelRef.current?.getBoundingClientRect() : null;
      const pcViewportOcclusion = pcRect
        && pcRect.height > 0
        && typeof window !== 'undefined'
        && window.innerHeight > 0
        && pcRect.top > 0
        && pcRect.bottom <= window.innerHeight + 2
          ? Math.ceil(window.innerHeight - pcRect.top)
          : 0;
      const pcH = pcRect && pcRect.height > 0
        ? Math.max(Math.ceil(pcRect.height), pcViewportOcclusion)
        : 0;
      const baseOcclusion = resolveRemoteWindowBottomOcclusionPx({
        quickBarExpanded: openCorner === undefined && showQuickBar,
        inputDockExpanded,
        quickBarMeasuredHeightPx: quickH,
        inputDockMeasuredHeightPx: measuredInputDockHeightPx,
      });
      const plan = decideRemoteWindowDockOcclusionPlan({
        landscapeFloating,
        baseOcclusionPx: baseOcclusion,
        pcKeyboardOpen,
        pcKeyboardFloating,
        pcMeasuredHeightPx: pcH,
      });
      onBottomOcclusionChange?.(plan.occlusionPx);
    };
report();
return (typeof ResizeObserver !== 'function') ? (() => { return undefined; })() : (() => {
const observer = new ResizeObserver(report);
((quickBarDockRef.current) ? (() => { observer.observe(quickBarDockRef.current); })() : undefined);
((pcKeyboardPanelRef.current) ? (() => { observer.observe(pcKeyboardPanelRef.current); })() : undefined);
return () => observer.disconnect();
})();
}, [landscapeFloating, onBottomOcclusionChange, pcKeyboardFloating, pcKeyboardOpen, pcKeyboardView, quickBarDockRef, showQuickBar, openCorner, inputDockExpanded, measuredInputDockHeightPx]);

  const layout = resolveRemoteWindowBottomDockLayout({
    imeOpen,
    bottomInsetPx,
    bottomChromeInsetPx,
    quickBarExpanded: showQuickBar,
    inputDockExpanded: inputDockExpanded && !landscapeFloating,
    inputDockMeasuredHeightPx: measuredInputDockHeightPx,
  });
  const { quickSlots, currentAppGroup } = resolveRemoteWindowFavoriteQuickSlots(targets, activeTarget, favoriteApps);

  const dispatchTextWithRetry = useCallback((text: string, targetId: string, sequenceKey: string, appendEnter = false) => {
const ready = Boolean(activeSessionId && streamId && sendInput);
const dispatchedSeq = decideOfflineInputDispatch(ready) === 'send-now'
      ? dispatchRemoteWindowStandaloneText({
          activeSessionId,
          streamId,
          targetId,
          text,
          idempotencyKey: sequenceKey,
          sendInput,
        })
      : null;
return (!dispatchedSeq) ? (() => {
      ((!queuedOfflineSendsRef.current.some((item) => item.sequence === sequenceKey)) ? (() => {
        queuedOfflineSendsRef.current.push({ draftKey, text, sequence: sequenceKey, targetId, appendEnter });
      })() : undefined);
      setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
      return false;
    })() : (() => {
((appendEnter && activeSessionId && streamId && sendInput) ? (() => {
      dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
    })() : undefined);
const MAX_IDEMPOTENT_ATTEMPTS = 6;
const RETRY_INTERVAL_MS = 2500;
const record = {
      text,
      sequence: dispatchedSeq,
      targetId,
      attempts: 1,
      retryTimerId: null as number | null,
    };
pendingDraftSendRef.current = record;
const scheduleRetry = () => {
      record.retryTimerId = window.setTimeout(() => {
return (pendingDraftSendRef.current !== record) ? (() => { return; })() : (record.attempts >= MAX_IDEMPOTENT_ATTEMPTS) ? (() => {
          record.retryTimerId = null;
          setDialogTransferStatus('发送未确认，草稿已保留，可重试');
          return;
        })() : (() => {
record.attempts += 1;
setDialogTransferStatus(`等待远端确认，重试中 (${record.attempts}/${MAX_IDEMPOTENT_ATTEMPTS})…`);
try {
          dispatchRemoteWindowStandaloneText({
            activeSessionId,
            streamId,
            targetId: record.targetId,
            text: record.text,
            idempotencyKey: record.sequence,
            sendInput,
          });
        } catch {
          // Keep retrying with the same idempotencyKey until budget expires.
        }
scheduleRetry();
})();
}, RETRY_INTERVAL_MS);
    };
scheduleRetry();
return true;
})();
}, [activeSessionId, draftKey, sendInput, streamId]);

  const submitStandaloneText = () => {
const text = inputDockDraft;
return (!text.trim()) ? (() => { return; })() : (() => {
setLastSentDraft(text);
REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.lastSentDraft.write(text);
((!workspace) ? (() => { REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.write(text); })() : undefined);
const prevPending = pendingDraftSendRef.current;
((prevPending?.retryTimerId != null) ? (() => {
      window.clearTimeout(prevPending.retryTimerId);
    })() : undefined);
const targetId = activeTarget.streamTargetId;
const idempotencyKey = prevPending && prevPending.text === text
      ? prevPending.sequence
      : `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const dispatched = dispatchTextWithRetry(text, targetId, idempotencyKey);
return (!dispatched) ? (() => {
      // Keep the input box and IME open so the user can keep typing continuously during reconnect.
      inputDockDraftRef.current = '';
      setInputDockDraft('');
      return;
    })() : (() => {
((dispatched && autoCollapseAfterSend) ? (() => {
      hideKeyboardOnInputCollapse();
      const standaloneTextarea = composerRef.current;
      standaloneTextarea?.blur();
      const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      ((activeEl && activeEl !== standaloneTextarea && typeof activeEl.blur === 'function') ? (() => {
        activeEl.blur();
      })() : undefined);
      setInputDockExpanded(false);
    })() : undefined);
})();
})();
};
  const submitStandaloneTextRef = useRef(submitStandaloneText);
  submitStandaloneTextRef.current = submitStandaloneText;

  const handleComposerEnterSubmit = (isComposing = false) => {
const action = decideRemoteWindowComposerEnterAction({
      inputBlocked: Boolean(inputBlocked),
      isComposing: isComposing || composerComposingRef.current,
      hasNonEmptyDraft: Boolean(inputDockDraftRef.current.trim()),
      canSendDirectEnter: Boolean(activeSessionId && streamId && sendInput),
    });
return (action === 'ignore') ? (() => { return; })() : (() => {
const now = Date.now();
return (now - lastComposerEnterHandledAtRef.current < 80) ? (() => { return; })() : (() => {
lastComposerEnterHandledAtRef.current = now;
return (action === 'submit-draft') ? (() => {
      submitStandaloneText();
      ((composerRef.current) ? (() => {
        composerRef.current.style.height = '62px';
      })() : undefined);
      return;
    })() : (() => {
dispatchRemoteWindowStandaloneEnter({
      activeSessionId,
      streamId,
      targetId: activeTarget.streamTargetId,
      sendInput,
    });
})();
})();
})();
};
  const handleComposerEnterSubmitRef = useRef(handleComposerEnterSubmit);
  handleComposerEnterSubmitRef.current = handleComposerEnterSubmit;

  useEffect(() => {
return (!inputDockExpanded) ? (() => { return undefined; })() : (() => {
const editor = composerRef.current;
return (!editor) ? (() => { return undefined; })() : (() => {
const onBeforeInput = (event: InputEvent) => {
      ((!event.isComposing
        && !composerComposingRef.current
        && isMobileImeEnterBeforeInput(event.inputType, event.data)) ? (() => {
        ((!inputBlocked) ? (() => {
          event.preventDefault();
          handleComposerEnterSubmitRef.current(false);
        })() : undefined);
      })() : undefined);
    };
editor.addEventListener('beforeinput', onBeforeInput);
return () => {
      editor.removeEventListener('beforeinput', onBeforeInput);
    };
})();
})();
}, [inputBlocked, inputDockExpanded]);

  useEffect(() => {
return (inputBlocked || !activeSessionId || !streamId || !sendInput) ? (() => {
      return;
    })() : (() => {
const pendingQueue = queuedOfflineSendsRef.current;
return (pendingQueue.length === 0) ? (() => {
      return;
    })() : (() => {
const matching: QueuedOfflineSendItem[] = [];
const remaining: QueuedOfflineSendItem[] = [];
for (const item of pendingQueue) {
      ((item.draftKey === draftKey && item.targetId === activeTarget.streamTargetId) ? (() => {
        matching.push(item);
      })() : (() => {
        remaining.push(item);
      })());
    }
return (matching.length === 0) ? (() => {
      return;
    })() : (() => {
queuedOfflineSendsRef.current = remaining;
for (const item of matching) {
      const sentSeq = dispatchRemoteWindowStandaloneText({
        activeSessionId,
        streamId,
        targetId: item.targetId,
        text: item.text,
        idempotencyKey: item.sequence,
        sendInput,
      });
      for (let __policyOnce41 = (!sentSeq) ? 1 : 0; __policyOnce41-- > 0;) {
        queuedOfflineSendsRef.current = [item, ...matching.slice(matching.indexOf(item) + 1), ...remaining];
        setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
        return;
      }
      ((item.appendEnter) ? (() => {
        dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId: item.targetId, sendInput });
      })() : undefined);
    }
setDialogTransferStatus((cur) => (cur?.startsWith('已排队待发送') ? null : cur));
((!workspace && remaining.length === 0 && !inputDockDraftRef.current) ? (() => {
      REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.clear();
    })() : undefined);
})();
})();
})();
}, [activeSessionId, activeTarget.streamTargetId, draftKey, inputBlocked, sendInput, streamId, workspace]);

  const handleTrackedImagePaste = async (
    sid: string,
    file: File,
    opts?: { clipboardOnly?: boolean; expandDock?: boolean },
  ) => {
    ((opts?.expandDock) ? (() => { setInputDockExpanded(true); })() : undefined);
    const id = `dlg-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : '';
    setDialogUploadPreviews((prev) => [...prev, { id, url, name: file.name || 'image.png', status: 'uploading' }]);
    setDialogTransferStatus(opts?.clipboardOnly ? '正在写入剪贴板…' : '传图中…');
    try {
      await onImagePaste?.(sid, file, {
        ...(opts?.clipboardOnly ? { clipboardOnly: true } : {}),
        ...(streamId ? { pasteTarget: { kind: 'remote-window', streamId, targetId: activeTarget.streamTargetId, pasteShortcut } } : {}),
      });
      setDialogUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'done' } : p)));
      setDialogTransferStatus(opts?.clipboardOnly ? '已写入剪贴板' : '图片已粘贴');
      window.setTimeout(() => {
        setDialogUploadPreviews((prev) => {
          prev.filter((p) => p.id === id && p.status === 'done').forEach((p) => {
            try { URL.revokeObjectURL(p.url); } catch { /* ignore */ }
          });
          return prev.filter((p) => !(p.id === id && p.status === 'done'));
        });
        setDialogTransferStatus((cur) => (cur === '图片已粘贴' || cur === '已写入剪贴板' ? null : cur));
      }, 6000);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '传图失败';
      setDialogUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'error', error: msg } : p)));
      setDialogTransferStatus(`传图失败：${msg}`);
      throw error;
    }
  };

  const handleTrackedFileSend = async (
    sid: string,
    file: File,
    opts?: { expandDock?: boolean },
  ) => {
    ((opts?.expandDock) ? (() => { setInputDockExpanded(true); })() : undefined);
    const id = `dlg-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const name = file.name || 'attachment';
    setDialogUploadPreviews((prev) => [...prev, { id, url: '', name, kind: 'file', status: 'uploading' }]);
    setDialogTransferStatus(`发文件中：${name}…`);
    try {
      await onFileAttach?.(
        sid,
        file,
        streamId
          ? { pasteTarget: { kind: 'remote-window', streamId, targetId: activeTarget.streamTargetId } }
          : { pasteTarget: { kind: 'downloads-reveal' } },
      );
      const doneText = streamId ? `文件路径已粘贴：${name}` : `已发送到远端：${name}`;
      setDialogUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'done' } : p)));
      setDialogTransferStatus(doneText);
      window.setTimeout(() => {
        setDialogUploadPreviews((prev) => prev.filter((p) => !(p.id === id && p.status === 'done')));
        setDialogTransferStatus((cur) => (cur === doneText ? null : cur));
      }, 6000);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '发文件失败';
      setDialogUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'error', error: msg } : p)));
      setDialogTransferStatus(`发文件失败：${msg}`);
      throw error;
    }
  };

  const runSequentialPickedTransfers = async (files: File[], transferOne: (sid: string, file: File) => Promise<void>) => {
const targetSessionId = activeSessionId?.trim();
return (!targetSessionId || files.length === 0) ? (() => { return; })() : (async () => {
for (let i = 0; i < files.length; i += 1) {
      try {
        await transferOne(targetSessionId, files[i]!);
      } catch {
        // Error state already surfaced inside dialog preview strip.
      }
      for (let __policyOnce46 = (i + 1 < files.length) ? 1 : 0; __policyOnce46-- > 0;) {
        await new Promise((resolve) => window.setTimeout(resolve, 260));
      }
    }
})();
};

  const dispatchHubItem = async (item: StagedTransferHubItem) => {
const sid = activeSessionId?.trim();
return (!sid || inputBlocked) ? (() => { return; })() : (async () => {
setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'sending', error: undefined } : it)));
try {
      for (const __policyCond1 of [(item.kind === 'text' && item.text)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
        dispatchTextWithRetry(item.text!, activeTarget.streamTargetId, `hub-text-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
      } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond12 of [(item.kind === 'image' && item.file)]) { for (let __policyOnce12 = __policyCond12 ? 1 : 0; __policyOnce12-- > 0;) {
        await handleTrackedImagePaste(sid, item.file!);
      } for (let __policyElse12 = __policyCond12 ? 0 : 1; __policyElse12-- > 0;) { for (let __policyOnce47 = (item.kind === 'file' && item.file) ? 1 : 0; __policyOnce47-- > 0;) {
        await handleTrackedFileSend(sid, item.file!);
      } } } } }
      setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'done' } : it)));
    } catch (error) {
      const msg = error instanceof Error ? error.message : '发送失败';
      setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it)));
    }
})();
};
  const dispatchHubItemRef = useRef(dispatchHubItem);
  dispatchHubItemRef.current = dispatchHubItem;

  useEffect(() => {
return (!activeSessionId || inputBlocked) ? (() => {
      return undefined;
    })() : (() => {
return registerActiveRemoteWindowDropTarget();
})();
}, [activeSessionId, inputBlocked]);

  useEffect(() => {
    return remoteWindowDirectDropChannel.subscribe((dropped) => {
return (!activeSessionId || inputBlocked || dropped.length === 0) ? (() => {
        return;
      })() : (() => {
void (async () => {
        for (const entry of dropped) {
          const id = `hub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const staged: StagedTransferHubItem = entry.kind === 'text'
            ? {
                id,
                kind: 'text',
                label: entry.label || entry.text || '',
                text: entry.text,
                status: 'staged',
              }
            : {
                id,
                kind: entry.kind,
                label: entry.file?.name || entry.label,
                file: entry.file,
                previewUrl: entry.previewUrl,
                status: 'staged',
              };
          setStagedHubItems((prev) => [staged, ...prev.slice(0, 19)]);
          await dispatchHubItemRef.current(staged);
        }
      })();
})();
});
  }, [activeSessionId, inputBlocked]);

  const toggleInputDock = () => {
    ((!landscapeFloating) ? (() => { setPcKeyboardOpen(false); })() : undefined);
    focusComposerRemoteTriggeredRef.current = false;
    focusComposerOnOpen.current = !inputDockExpanded;
    setInputDockExpanded(!inputDockExpanded);
  };

  const applyPcKeyboardTransition = useCallback((event: PcKeyboardOverlayEvent) => {
    const plan = decideRemoteWindowPcKeyboardTransition(event);
    ((plan.hideSystemIme) ? (() => {
      hideKeyboardOnInputCollapse();
    })() : undefined);
    ((plan.collapseInputDock) ? (() => {
      setInputDockExpanded(false);
    })() : undefined);
    ((plan.closeCorner && openCorner && !(plan.collapseInputDock && onInputExpandedChange && openCorner === 'input')) ? (() => {
      onToggleCorner?.(openCorner);
    })() : undefined);
    setPcKeyboardOpen(plan.pcKeyboardOpen);
    ((plan.openInputCorner) ? (() => {
      focusComposerRemoteTriggeredRef.current = false;
      focusComposerOnOpen.current = true;
      ((openCorner !== undefined) ? (() => {
        ((openCorner !== 'input') ? (() => { onToggleCorner?.('input'); })() : undefined);
      })() : (() => {
        setInputDockExpanded(true);
      })());
    })() : undefined);
  }, [openCorner, onToggleCorner]);

  useEffect(() => {
    ((openCorner) ? (() => {
      setPcKeyboardOpen(false);
    })() : undefined);
  }, [openCorner]);

  useEffect(() => {
    ((inputDockExpanded && !landscapeFloating) ? (() => {
      setPcKeyboardOpen(false);
    })() : undefined);
  }, [inputDockExpanded, landscapeFloating]);

  useEffect(() => {
    remoteWindowPcKeyboardStateSignalChannel.publish(pcKeyboardOpen);
  }, [pcKeyboardOpen]);

  useEffect(() => () => {
    remoteWindowPcKeyboardStateSignalChannel.publish(false);
  }, []);

  const triggerImagePicker = () => {
    suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
    dialogImageInputRef.current?.click();
  };

  const triggerFilePicker = () => {
    suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
    dialogFileInputRef.current?.click();
  };

  const openComposerPanel = () => {
focusComposerRemoteTriggeredRef.current = false;
focusComposerOnOpen.current = true;
return (onToggleCorner) ? (() => {
      flushSync(() => {
        ((openCorner !== 'input') ? (() => { onToggleCorner('input'); })() : undefined);
        setPcKeyboardOpen(false);
      });
      ((!workspace && composerRef.current === document.activeElement) ? (() => { onRequestKeyboard('composer'); })() : undefined);
      return;
    })() : (() => {
((!landscapeFloating) ? (() => { setPcKeyboardOpen(false); })() : undefined);
setInputDockExpanded(true);
})();
};

  const flushDirectImeProxy = useCallback((el: HTMLTextAreaElement) => {
return (inputBlocked || inputDockExpanded) ? (() => {
      resetDirectImeProxyValue(el);
      return;
    })() : (() => {
const targetId = activeTarget.streamTargetId;
const raw = el.value;
return (raw === '') ? (() => {
      ((activeSessionId && streamId && sendInput) ? (() => {
        sendInput(activeSessionId, {
          streamId,
          targetId,
          event: { kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' },
        });
        sendInput(activeSessionId, {
          streamId,
          targetId,
          event: { kind: 'key', phase: 'up', key: 'Backspace', code: 'Backspace' },
        });
      })() : undefined);
      resetDirectImeProxyValue(el);
      return;
    })() : (() => {
const text = raw.replace(/\u200b/g, '');
resetDirectImeProxyValue(el);
return (!text) ? (() => { return; })() : (() => {
const textKind = classifyHarmonyImeText(text);
return (decideOfflineInputDispatch(Boolean(activeSessionId && streamId && sendInput)) === 'enqueue-fifo') ? (() => {
      const body = textKind === 'text-with-trailing-enter' ? text.replace(/[\r\n]+$/, '') : text;
      ((body) ? (() => {
        queuedOfflineSendsRef.current.push({
          draftKey,
          text: body,
          sequence: `ime-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          targetId,
          appendEnter: textKind === 'text-with-trailing-enter',
        });
        setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
      })() : undefined);
      return;
    })() : (textKind === 'enter-only') ? (() => {
      dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
      return;
    })() : (textKind === 'text-with-trailing-enter') ? (() => {
      const body = text.replace(/[\r\n]+$/, '');
      for (let __policyOnce14 = (body) ? 1 : 0; __policyOnce14-- > 0;) {
        const sent = dispatchRemoteWindowStandaloneText({
          activeSessionId,
          streamId,
          targetId,
          text: body,
          sendInput,
        });
        for (let __policyOnce60 = (!sent) ? 1 : 0; __policyOnce60-- > 0;) {
          setDialogTransferStatus('发送失败，请检查远端连接');
          return;
        }
      }
      dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
      return;
    })() : (() => {
const sent = dispatchRemoteWindowStandaloneText({
      activeSessionId,
      streamId,
      targetId,
      text,
      sendInput,
    });
((!sent) ? (() => {
      setDialogTransferStatus('发送失败，请检查远端连接');
    })() : undefined);
})();
})();
})();
})();
}, [activeSessionId, activeTarget.streamTargetId, draftKey, inputBlocked, inputDockExpanded, sendInput, streamId]);

  const triggerInputCornerToggle = () => {
const action = decideRemoteWindowInputTriggerAction({
      inputOpen: inputDockExpanded,
      directImeInput: directImeInputRef.current,
      imeOpen,
    });
((action === 'open-composer') ? (() => {
      directImeProxyRef.current?.blur();
    })() : undefined);
return (onToggleCorner) ? (() => {
      focusComposerRemoteTriggeredRef.current = false;
      focusComposerOnOpen.current = action === 'open-composer';
      // Commit before the trusted tap returns. onRequestKeyboard targets
      // the terminal's direct IME anchor and would steal composer focus.
      flushSync(() => {
        onToggleCorner('input');
        setPcKeyboardOpen(false);
      });
      // Standalone hosts also use this notification to publish the input context.
      ((!workspace && composerRef.current === document.activeElement) ? (() => { onRequestKeyboard('composer'); })() : undefined);
      return;
    })() : (() => {
toggleInputDock();
})();
};

  const triggerPcKeyboardToggle = () => {
    applyPcKeyboardTransition(pcKeyboardOpen ? 'close-pc-keyboard' : 'open-pc-keyboard');
  };

  const quickInputHandlersRef = useRef({
    activeSessionId,
    streamId,
    inputBlocked,
    hasImagePaste: Boolean(onImagePaste),
    hasFileAttach: Boolean(onFileAttach),
    triggerInputCornerToggle,
    triggerPcKeyboardToggle,
    triggerImagePicker,
    triggerFilePicker,
  });
  quickInputHandlersRef.current = {
    activeSessionId,
    streamId,
    inputBlocked,
    hasImagePaste: Boolean(onImagePaste),
    hasFileAttach: Boolean(onFileAttach),
    triggerInputCornerToggle,
    triggerPcKeyboardToggle,
    triggerImagePicker,
    triggerFilePicker,
  };

  // Synchronous subscription keeps WebView/ArkWeb file-picker activation inside the click stack.
  useEffect(() => {
    return remoteWindowQuickInputCommandChannel.subscribe((cmd) => {
const h = quickInputHandlersRef.current;
return (cmd.sessionId && h.activeSessionId && cmd.sessionId !== h.activeSessionId) ? (() => { return; })() : (cmd.streamId && h.streamId && cmd.streamId !== h.streamId) ? (() => { return; })() : (() => {
((cmd.kind === 'toggle-input') ? (() => {
        h.triggerInputCornerToggle();
      })() : (() => { ((cmd.kind === 'toggle-pc-keyboard') ? (() => {
        h.triggerPcKeyboardToggle();
      })() : (() => { ((cmd.kind === 'pick-image') ? (() => {
        ((h.hasImagePaste && !h.inputBlocked) ? (() => { h.triggerImagePicker(); })() : undefined);
      })() : (() => { ((cmd.kind === 'pick-file') ? (() => {
        ((h.hasFileAttach && !h.inputBlocked) ? (() => { h.triggerFilePicker(); })() : undefined);
      })() : undefined); })()); })()); })());
})();
});
  }, []);

  const inputTriggerPresentation = resolveRemoteWindowInputTriggerPresentation({
    inputOpen: inputDockExpanded,
    directImeInput,
  });
  const canQuickImagePaste = Boolean(onImagePaste && !inputBlocked);
  const canQuickFileAttach = Boolean(onFileAttach && !inputBlocked);
  const visibleQuickTransfers = REMOTE_WINDOW_QUICK_TRANSFER_ACTIONS_TABLE.filter((item) =>
    item.commandKind === 'pick-image' ? canQuickImagePaste : canQuickFileAttach,
  );
  const hostClipboardShortcuts = resolveRemoteWindowHostClipboardShortcuts({
    coordinateSpace: activeTarget.capture.coordinateSpace,
    preferredShortcut: pasteShortcut,
  });
  const isBrowserStream = isRemoteWindowBrowserStreamTarget({
    browserOnly,
    activeTarget,
  });
  const browserNavShortcuts = isBrowserStream && sendInput
    ? resolveRemoteWindowBrowserNavShortcuts({
        coordinateSpace: activeTarget.capture.coordinateSpace,
        preferredShortcut: pasteShortcut,
      })
    : [];
  const showBottomQuickStrip = !suppressCornerTriggers
    && !imeOpen
    && !landscapeFloating
    && openCorner == null
    && !showInputCard
    && (
      browserNavShortcuts.length > 0
      || visibleQuickTransfers.length > 0
      || (Boolean(sendInput) && (hostClipboardShortcuts.length > 0 || quickPhraseActions.length > 0))
    );

  const windowButtons = quickSlots.map((slot) => {
const target = slot.targets[0];
return (!target) ? (() => { return null; })() : (() => {
const selected = slot.targets.some((item) => item.streamTargetId === activeTarget.streamTargetId);
return (
      <button key={slot.groupId} type="button" className="stream-action stream-window"
        data-testid={`remote-window-quickbar-slot-${target.streamTargetId}`}
        aria-pressed={selected} title={slot.displayTitle}
        onClick={() => { ((!selected) ? (() => { onSelectTarget(target); })() : undefined); }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {slot.favorite ? <RemoteWindowIcon name="star-filled" size={12} /> : null}
          <span>{slot.displayTitle}</span>
        </span>
      </button>
    );
})();
});

  return (
    <>
      <textarea
        ref={directImeProxyRef}
        data-testid="remote-window-direct-ime-proxy"
        data-no-drag="true"
        aria-hidden="true"
        tabIndex={-1}
        readOnly={Boolean(inputBlocked)}
        defaultValue={DIRECT_IME_SENTINEL}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="send"
        inputMode="text"
        onCompositionStart={() => {
          directImeComposingRef.current = true;
        }}
        onCompositionEnd={(event) => {
          directImeComposingRef.current = false;
          flushDirectImeProxy(event.currentTarget);
        }}
        onChange={(event) => {
          ((!directImeComposingRef.current) ? (() => {
            flushDirectImeProxy(event.currentTarget);
          })() : undefined);
        }}
        onKeyDown={(event) => {
return (directImeComposingRef.current || inputBlocked) ? (() => { return; })() : (() => {
((event.key === 'Enter' && !event.shiftKey) ? (() => {
            event.preventDefault();
            dispatchRemoteWindowStandaloneEnter({
              activeSessionId,
              streamId,
              targetId: activeTarget.streamTargetId,
              sendInput,
            });
            resetDirectImeProxyValue(event.currentTarget);
          })() : (() => { ((event.key === 'Backspace') ? (() => {
            event.preventDefault();
            ((activeSessionId && streamId && sendInput) ? (() => {
              sendInput(activeSessionId, {
                streamId,
                targetId: activeTarget.streamTargetId,
                event: { kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' },
              });
              sendInput(activeSessionId, {
                streamId,
                targetId: activeTarget.streamTargetId,
                event: { kind: 'key', phase: 'up', key: 'Backspace', code: 'Backspace' },
              });
            })() : undefined);
            resetDirectImeProxyValue(event.currentTarget);
          })() : undefined); })());
})();
}}
        style={{
          position: 'fixed',
          left: 0,
          bottom: 0,
          width: 1,
          height: 1,
          opacity: 0,
          pointerEvents: 'none',
          border: 0,
          padding: 0,
          margin: 0,
          resize: 'none',
          background: 'transparent',
          color: 'transparent',
          caretColor: 'transparent',
          fontSize: 16,
          zIndex: -1,
        }}
      />
      <input
        ref={dialogImageInputRef}
        type="file"
        accept="image/*"
        multiple
        data-testid="remote-window-dialog-image-input"
        style={{ display: 'none' }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          ((files.length > 0) ? (() => {
            void runSequentialPickedTransfers(files, handleTrackedImagePaste);
          })() : undefined);
        }}
      />
      <input
        ref={dialogFileInputRef}
        type="file"
        multiple
        data-testid="remote-window-dialog-file-input"
        style={{ display: 'none' }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          ((files.length > 0) ? (() => {
            void runSequentialPickedTransfers(files, handleTrackedFileSend);
          })() : undefined);
        }}
      />
      {!inputDockExpanded && (dialogUploadPreviews.length > 0 || dialogTransferStatus) ? (
        <div
          data-testid="remote-window-floating-transfer-status"
          data-no-drag="true"
          style={{
            position: 'absolute',
            zIndex: 113,
            right: layout.dockHorizontalInsetPx + rightRailInsetPx,
            bottom: (openCorner !== undefined ? layout.inputPillBottom : layout.inputDockBottom) + layout.imeLift + (suppressCornerTriggers ? 0 : 54),
            maxWidth: `min(340px, calc(100% - ${layout.dockHorizontalInsetPx * 2 + leftRailInsetPx + rightRailInsetPx}px))`,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '6px 10px',
            borderRadius: 12,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            border: '1px solid var(--zterm-panel-border)',
            boxShadow: 'var(--zterm-settings-shadow)',
          }}
        >
          {dialogUploadPreviews.length > 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', scrollbarWidth: 'none' }}>
              {dialogUploadPreviews.map((item) => (
                <div
                  key={item.id}
                  style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', gap: 5, padding: '2px 4px 2px 2px', borderRadius: 8 }}
                  className="stream-upload"
                  data-status={item.status}
                >
                  {item.url ? (
                    <img src={item.url} alt={item.name} style={{ width: 22, height: 22, borderRadius: 4, objectFit: 'cover', display: 'block' }} />
                  ) : item.kind === 'file' ? (
                    <RemoteWindowIcon name="file" size={13} />
                  ) : null}
                  <span style={{ fontSize: 11, fontWeight: 650, whiteSpace: 'nowrap', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {item.kind === 'file'
                      ? (item.status === 'uploading' ? `${item.name}…` : item.status === 'done' ? `✓ ${item.name}` : `失败 ${item.name}`)
                      : (item.status === 'uploading' ? '传图中…' : item.status === 'done' ? '✓ 已粘贴' : '失败')}
                  </span>
                  <button
                    type="button"
                    aria-label="关闭传输状态"
                    onClick={() => {
                      ((item.url) ? (() => {
                        try { URL.revokeObjectURL(item.url); } catch { /* ignore */ }
                      })() : undefined);
                      setDialogUploadPreviews((prev) => prev.filter((p) => p.id !== item.id));
                    }}
                    style={{ background: 'transparent', border: 'none', color: 'inherit', fontSize: 14, padding: '0 4px', cursor: 'pointer' }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {dialogTransferStatus ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span data-testid="remote-window-dialog-transfer-status" style={{ fontSize: 11, color: 'var(--zterm-settings-accent)' }}>
                {dialogTransferStatus}
              </span>
              {dialogUploadPreviews.length === 0 ? (
                <button
                  type="button"
                  aria-label="关闭状态提示"
                  onClick={() => setDialogTransferStatus(null)}
                  style={{ background: 'transparent', border: 'none', color: 'inherit', fontSize: 14, padding: '0 4px', cursor: 'pointer' }}
                >
                  ×
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {!inputDockExpanded && !isAndroidRemoteTarget(activeTarget) ? (
        <RemoteDisplayAppMover
          activeTarget={activeTarget}
          targets={targets}
          streamId={streamId}
          bottomOffsetPx={(openCorner !== undefined ? layout.inputPillBottom : layout.inputDockBottom) + layout.imeLift + 52}
          onMoveAppToDisplay={onMoveAppToDisplay}
          onRefreshTargets={onRefreshTargets}
        />
      ) : null}
      <style>{`
        .rw-tool-card [data-testid="remote-window-quickbar"] {
          --rw-key-height: 36px;
          --rw-key-inset: 6px;
          --rw-key-min: 0px;
          --rw-key-font: 12px;
          display: flex !important;
          flex-direction: column !important;
          gap: 10px !important;
          width: 100%;
          max-width: 100%;
          position: static !important;
          background: transparent !important;
          border: 0 !important;
          padding: 0 !important;
          box-shadow: none !important;
        }
        .rw-tool-card [data-testid="remote-window-quickbar-row-1"],
        .rw-tool-card [data-testid="remote-window-quickbar-row-2"] {
          display: flex !important;
          flex-direction: column !important;
          align-items: stretch !important;
          gap: 6px !important;
          width: 100%;
          padding-top: 8px;
          border-top: 1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent);
        }
        .rw-tool-card [data-testid="remote-window-quickbar-row-1"]::before,
        .rw-tool-card [data-testid="remote-window-quickbar-row-2"]::before {
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 0.02em;
          color: var(--zterm-panel-muted);
        }
        .rw-tool-card [data-testid="remote-window-quickbar-row-1"]::before {
          content: '键盘与传输';
        }
        .rw-tool-card [data-testid="remote-window-quickbar-row-2"]::before {
          content: '组合键与扩展';
        }
        .rw-tool-card [data-testid="remote-window-quickbar"] button {
          border-radius: 9px !important;
          min-height: 36px !important;
          height: 36px !important;
          min-width: 0 !important;
          width: 100%;
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .rw-tool-card [data-testid="remote-window-quickbar-window-strip"] .stream-window {
          flex: 1 1 0 !important;
          min-width: 0 !important;
          width: auto !important;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .rw-tool-card [data-testid="remote-window-tool-primary-grid"] > button {
          width: 100% !important;
          min-width: 0 !important;
          height: 36px !important;
          min-height: 36px !important;
          border-radius: 10px !important;
          padding: 0 8px !important;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
      `}</style>
      {!suppressCornerTriggers && openCorner !== 'tools' ? <button
        ref={quickBarPillButtonRef}
        type="button"
        data-no-drag="true"
        className="stream-entry"
        data-testid="remote-window-quickbar-toggle-pill"
        aria-label="工具"
        aria-expanded={openCorner === undefined && quickBarExpanded}
        {...(openCorner === undefined ? quickBarPillHandlers : toolsDrag.handlers)}
        onClick={() => {
return (suppressQuickBarPillClickRef.current) ? (() => { return; })() : (onToggleCorner) ? (() => {
            onToggleCorner('tools');
            return;
          })() : (() => {
for (let __policyOnce17 = (!landscapeFloating && inputDockExpanded) ? 1 : 0; __policyOnce17-- > 0;) {
            setInputDockExpanded(false);
            for (let __policyOnce72 = (quickBarExpanded) ? 1 : 0; __policyOnce72-- > 0;) { return; }
          }
onToggleQuickBar();
})();
}}
        style={{
          ...pillBaseStyle,
          minWidth: 48,
          minHeight: 48,
          height: 48,
          left: layout.horizontalInsetPx,
          padding: '0 12px',
          borderRadius: 10,
          background: 'var(--zterm-panel-surface)',
          fontSize: 13,
          bottom: layout.shortcutPillBottom,
          transform: imeOpen ? `translate3d(0, -${layout.imeLift}px, 0)` : undefined,
          color: 'var(--zterm-panel-text)',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          ...toolsDrag.style,
        }}
      >
        <RemoteWindowIcon name="sliders" size={15} />
        <span>工具</span>
      </button> : null}
      {showBottomQuickStrip ? (
        <div
          data-testid="remote-window-bottom-quick-phrases"
          data-no-drag="true"
          style={{
            position: 'absolute',
            zIndex: 112,
            left: '50%',
            bottom: layout.shortcutPillBottom + 4,
            transform: 'translateX(-50%)',
            height: 38,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 6px',
            borderRadius: 10,
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-surface)',
            maxWidth: 'calc(100vw - 176px)',
            overflowX: 'auto',
          }}
        >
          {sendInput ? browserNavShortcuts.map((item) => (
            <button
              key={item.actionId}
              type="button"
              data-testid={`remote-window-quick-browser-${item.actionId}`}
              aria-label={item.label}
              title={item.title}
              onClick={() => {
return (!activeSessionId || !streamId) ? (() => { return; })() : (() => {
sendInput(activeSessionId, {
                  streamId,
                  targetId: activeTarget.streamTargetId,
                  event: {
                    kind: 'key',
                    phase: 'down',
                    key: item.key,
                    code: item.code,
                    ctrlKey: item.ctrlKey,
                    shiftKey: false,
                    altKey: item.altKey,
                    metaKey: item.metaKey,
                  },
                });
sendInput(activeSessionId, {
                  streamId,
                  targetId: activeTarget.streamTargetId,
                  event: {
                    kind: 'key',
                    phase: 'up',
                    key: item.key,
                    code: item.code,
                    ctrlKey: item.ctrlKey,
                    shiftKey: false,
                    altKey: item.altKey,
                    metaKey: item.metaKey,
                  },
                });
})();
}}
              style={{
                minHeight: 30,
                padding: '0 8px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 650,
                whiteSpace: 'nowrap',
                border: '1px solid var(--zterm-panel-border)',
                background: 'transparent',
                color: 'var(--zterm-panel-text)',
                flexShrink: 0,
                cursor: 'pointer',
              }}
            >
              {item.label}
            </button>
          )) : null}
          {visibleQuickTransfers.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`remote-window-quick-strip-${item.id}`}
              aria-label={item.ariaLabel}
              title={item.title}
              onClick={() => {
                ((item.commandKind === 'pick-image') ? (() => { triggerImagePicker(); })() : (() => { triggerFilePicker(); })());
              }}
              style={{
                minHeight: 30,
                padding: '0 8px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 650,
                whiteSpace: 'nowrap',
                border: '1px solid var(--zterm-panel-border)',
                background: 'transparent',
                color: 'var(--zterm-panel-text)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flexShrink: 0,
                cursor: 'pointer',
              }}
            >
              <RemoteWindowIcon name={item.iconName} size={13} />
              <span>{item.label}</span>
            </button>
          ))}
          {sendInput ? hostClipboardShortcuts.map((item) => (
            <button
              key={item.actionId}
              type="button"
              data-testid={`remote-window-quick-clipboard-${item.actionId}`}
              aria-label={item.label}
              title={item.title}
              onClick={() => {
return (!activeSessionId || !streamId) ? (() => { return; })() : (() => {
sendInput(activeSessionId, {
                  streamId,
                  targetId: activeTarget.streamTargetId,
                  event: {
                    kind: 'key',
                    phase: 'down',
                    key: item.key,
                    code: item.code,
                    ctrlKey: item.ctrlKey,
                    shiftKey: false,
                    altKey: false,
                    metaKey: item.metaKey,
                  },
                });
sendInput(activeSessionId, {
                  streamId,
                  targetId: activeTarget.streamTargetId,
                  event: {
                    kind: 'key',
                    phase: 'up',
                    key: item.key,
                    code: item.code,
                    ctrlKey: item.ctrlKey,
                    shiftKey: false,
                    altKey: false,
                    metaKey: item.metaKey,
                  },
                });
})();
}}
              style={{
                minHeight: 30,
                padding: '0 10px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 650,
                whiteSpace: 'nowrap',
                border: '1px solid var(--zterm-panel-border)',
                background: 'transparent',
                color: 'var(--zterm-panel-text)',
                flexShrink: 0,
                cursor: 'pointer',
              }}
            >
              {item.label}
            </button>
          )) : null}
          {sendInput ? quickPhraseActions.map((action) => (
            <button
              key={action.id}
              type="button"
              data-testid={`remote-window-quick-phrase-${action.id}`}
              onClick={() => {
const sequence = action.sequence ?? '';
return (!sequence) ? (() => { return; })() : (() => {
const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(sequence);
((text) ? (() => {
                  dispatchRemoteWindowStandaloneText({
                    activeSessionId,
                    streamId,
                    targetId: activeTarget.streamTargetId,
                    text,
                    sendInput,
                  });
                })() : undefined);
((hasTrailingEnter) ? (() => {
                  dispatchRemoteWindowStandaloneEnter({
                    activeSessionId,
                    streamId,
                    targetId: activeTarget.streamTargetId,
                    sendInput,
                  });
                })() : undefined);
})();
}}
              style={{
                minHeight: 30,
                padding: '0 10px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 650,
                whiteSpace: 'nowrap',
                border: '1px solid var(--zterm-panel-border)',
                background: 'transparent',
                color: 'var(--zterm-panel-text)',
                flexShrink: 0,
              }}
            >
              {action.label}
            </button>
          )) : null}
        </div>
      ) : null}
      {!suppressCornerTriggers && !showInputCard ? <button
        type="button"
        data-no-drag="true"
        className="stream-entry"
        data-testid="remote-window-input-fav-toggle-pill"
        aria-label="输入"
        aria-expanded={openCorner === undefined && inputDockExpanded}
        {...inputDrag.handlers}
        onClick={triggerInputCornerToggle}
        style={{
          position: 'absolute',
          zIndex: 114,
          right: layout.horizontalInsetPx,
          bottom: layout.inputPillBottom + layout.imeLift,
          minWidth: 48,
          height: 48,
          minHeight: 48,
          padding: '0 12px',
          borderRadius: 10,
          border: '1px solid var(--zterm-panel-border)',
          background: 'var(--zterm-panel-surface)',
          color: 'var(--zterm-panel-text)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          fontSize: 13,
          fontWeight: 600,
          whiteSpace: 'nowrap',
          ...inputDrag.style,
          userSelect: 'none',
        }}
        title="输入"
      >
        <RemoteWindowIcon name={inputTriggerPresentation.iconName} size={15} />
        <span>{inputTriggerPresentation.label}</span>
      </button> : null}
      {showQuickBar ? (
        <div
          ref={quickBarDockRef}
          data-no-drag="true"
          data-testid="remote-window-own-quickbar-dock"
          onPointerDown={(e) => e.stopPropagation()}
          onClickCapture={(e) => {
            (((e.target as HTMLElement | null)?.closest?.('[data-testid="remote-window-quickbar-image"],[data-testid="remote-window-quickbar-clipboard"],[data-testid="remote-window-quickbar-file"],[data-testid="remote-window-quickbar-send-file"]')) ? (() => {
              suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
            })() : undefined);
          }}
          style={{
            position: 'absolute',
            left: layout.dockHorizontalInsetPx + leftRailInsetPx,
            right: openCorner === 'tools' ? 'auto' : layout.dockHorizontalInsetPx + rightRailInsetPx,
            width: openCorner === 'tools' ? 'calc(100% - 104px)' : undefined,
            maxWidth: openCorner === 'tools' ? 440 : undefined,
            display: openCorner === 'tools' ? 'flex' : undefined,
            flexDirection: 'column',
            maxHeight: openCorner === 'tools'
              ? `min(56dvh, calc(100% - var(--workspace-header-edge, 0px) - ${layout.shortcutPillBottom + layout.imeLift + 40}px))`
              : undefined,
            bottom: openCorner === 'tools' ? layout.shortcutPillBottom : layout.quickBarBottom,
            transform: imeOpen ? `translate3d(0, -${layout.imeLift}px, 0)` : undefined,
            pointerEvents: 'none',
            zIndex: 110,
          }}
        >
          <div className={openCorner === 'tools' ? 'rw-tool-card' : undefined} data-testid={openCorner === 'tools' ? 'remote-window-corner-panel-tools' : undefined}
            style={{ pointerEvents: 'auto', display: 'flex', flexDirection: 'column', gap: openCorner === 'tools' ? 10 : 6, minWidth: 0,
              minHeight: 0, overflow: openCorner === 'tools' ? 'hidden' : undefined,
              padding: openCorner === 'tools' ? 12 : 0, border: openCorner === 'tools' ? '1px solid var(--zterm-panel-border)' : 'none',
              borderRadius: 16, background: openCorner === 'tools' ? 'var(--zterm-panel-bg)' : 'transparent',
              color: 'var(--zterm-panel-text)', boxShadow: openCorner === 'tools' ? 'var(--zterm-settings-shadow)' : 'none', boxSizing: 'border-box' }}>
            {openCorner === 'tools' ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 6, borderBottom: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--zterm-panel-text)' }}>快捷工具</span>
                <button
                  type="button"
                  data-testid="remote-window-tools-collapse-bar"
                  aria-label="工具"
                  aria-expanded="true"
                  className="stream-action"
                  onClick={() => onToggleCorner?.('tools')}
                  style={{ minHeight: 28, padding: '0 10px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                >
                  收起
                </button>
              </div>
            ) : null}
            <div data-testid={openCorner === 'tools' ? 'remote-window-tools-scroll' : undefined}
              style={openCorner === 'tools'
                ? { minHeight: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', display: 'flex', flexDirection: 'column', gap: 10 }
                : { display: 'contents' }}>
            {openCorner === 'tools' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.02em', color: 'var(--zterm-panel-muted)' }}>快捷操作</span>
                <div data-testid="remote-window-tool-action-strip" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0, width: '100%' }}>
                  <div
                    data-testid="remote-window-tool-primary-grid"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: decideFourCornerToolSurface({
                        workspace: Boolean(workspace),
                        hasTopNetworkHud: Boolean(workspace),
                        hasTopFloatingToggle: Boolean(workspace),
                      }).showToolsSettingsButton ? 'repeat(3, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))',
                      gap: 6,
                      width: '100%',
                    }}
                  >
                    <button type="button" aria-label="截屏远程窗口" aria-busy={screenshotBusy} data-no-drag="true" disabled={screenshotBusy} onClick={onScreenshot}
                      style={{ ...pillBaseStyle, position: 'static', minHeight: 36, height: 36, borderRadius: 10, padding: '0 8px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, cursor: screenshotBusy ? 'wait' : 'pointer' }}>
                      <RemoteWindowIcon name="screenshot" size={15} /> 截图
                    </button>
                    <button
                      type="button"
                      aria-label="打开中转站"
                      data-testid="remote-window-tools-hub-toggle"
                      data-no-drag="true"
                      aria-expanded={transferHubOpen}
                      onClick={() => setTransferHubOpen((prev) => !prev)}
                      style={{
                        ...pillBaseStyle,
                        position: 'static',
                        minHeight: 36,
                        height: 36,
                        borderRadius: 10,
                        padding: '0 8px',
                        fontSize: 12,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        cursor: 'pointer',
                        ...(transferHubOpen ? {
                          background: 'var(--zterm-settings-accent)',
                          color: 'var(--zterm-settings-accent-text)',
                          borderColor: 'transparent',
                        } : {}),
                      }}
                    >
                      <RemoteWindowIcon name="file-hub" size={15} /> 中转站{stagedHubItems.length > 0 ? `(${stagedHubItems.length})` : ''}
                    </button>
                    {decideFourCornerToolSurface({
                      workspace: Boolean(workspace),
                      hasTopNetworkHud: Boolean(workspace),
                      hasTopFloatingToggle: Boolean(workspace),
                    }).showToolsSettingsButton ? (
                      <button type="button" aria-label="更多远程窗口控制" data-testid="remote-window-more-toggle" data-no-drag="true"
                        aria-expanded={moreOpen} onClick={onToggleMore}
                        style={{ ...pillBaseStyle, position: 'static', minHeight: 36, height: 36, borderRadius: 10, padding: '0 8px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, cursor: 'pointer' }}>
                        <RemoteWindowIcon name="settings" size={15} /> 设置
                      </button>
                    ) : null}
                  </div>
                  {decideFourCornerToolSurface({
                    workspace: Boolean(workspace),
                    hasTopNetworkHud: Boolean(workspace),
                    hasTopFloatingToggle: Boolean(workspace),
                  }).showToolsDirectImeControls ? (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, width: '100%' }}>
                      <button
                        type="button"
                        data-testid="remote-window-tools-direct-ime-toggle"
                        data-no-drag="true"
                        aria-pressed={directImeInput}
                        onClick={() => {
                          const next = !directImeInput;
                          setDirectImeInputPersisted(next);
                          ((next) ? (() => { summonDirectImeOnly(); })() : undefined);
                        }}
                        style={{
                          ...pillBaseStyle,
                          position: 'static',
                          minHeight: 34,
                          height: 34,
                          borderRadius: 10,
                          padding: '0 8px',
                          fontSize: 12,
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          ...(directImeInput ? {
                            background: 'var(--zterm-settings-accent)',
                            color: 'var(--zterm-settings-accent-text)',
                            borderColor: 'transparent',
                          } : {}),
                        }}
                      >
                        {directImeInput ? '直输模式：已开' : '直输模式：已关'}
                      </button>
                      <button
                        type="button"
                        data-testid="remote-window-tools-open-composer"
                        data-no-drag="true"
                        onClick={openComposerPanel}
                        style={{
                          ...pillBaseStyle,
                          position: 'static',
                          minHeight: 34,
                          height: 34,
                          borderRadius: 10,
                          padding: '0 8px',
                          fontSize: 12,
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        草稿输入框
                      </button>
                    </div>
                  ) : null}
                  {decideFourCornerToolSurface({
                    workspace: Boolean(workspace),
                    hasTopNetworkHud: Boolean(workspace),
                    hasTopFloatingToggle: Boolean(workspace),
                  }).showToolsWindowStrip && !inputDockExpanded && quickSlots.length >= 2 ? (
                    <div data-testid="remote-window-quickbar-window-strip" style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', paddingTop: 2 }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>窗口</span>
                      {windowButtons}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
            {openCorner !== 'tools' && !inputDockExpanded && quickSlots.length >= 2 ? (
              <div
                data-testid="remote-window-quickbar-window-strip"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  overflowX: 'auto',
                  scrollbarWidth: 'none',
                  padding: '4px 8px',
                  borderRadius: 12,
                  background: 'var(--zterm-panel-bg)',
                  border: '1px solid var(--zterm-panel-border)',
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>窗口</span>
                {windowButtons}
              </div>
            ) : null}
            {openCorner === 'tools' && transferHubOpen ? (
              <RemoteTransferHubPanel
                items={stagedHubItems}
                onPickImage={onImagePaste ? () => {
                  suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
                  dialogImageInputRef.current?.click();
                } : undefined}
                onPickFile={onFileAttach ? () => {
                  suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
                  dialogFileInputRef.current?.click();
                } : undefined}
                onOpenFileHub={() => openFileHubSignalChannel.publish(undefined)}
                onPushItemToFileHub={(item) => {
                  openFileHubSignalChannel.publish({
                    stagedItems: [{
                      id: item.id,
                      kind: item.kind,
                      label: item.label,
                      text: item.text,
                      file: item.file,
                      previewUrl: item.previewUrl,
                      mimeType: item.file?.type || (item.kind === 'image' ? 'image/png' : 'text/plain;charset=utf-8'),
                      size: item.file?.size ?? (item.text?.length ?? 0),
                    }],
                  });
                }}
                onAddTextItem={(text) => {
                  const staged: StagedTransferHubItem = {
                    id: `hub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    kind: 'text',
                    label: text,
                    text,
                    status: 'staged',
                  };
                  setStagedHubItems((prev) => [staged, ...prev.slice(0, 19)]);
                }}
                onSendItem={(id) => {
                  const found = stagedHubItems.find((it) => it.id === id);
                  ((found) ? (() => { void dispatchHubItem(found); })() : undefined);
                }}
                onRemoveItem={(id) => {
                  setStagedHubItems((prev) => {
                    prev.filter((it) => it.id === id && it.previewUrl).forEach((it) => {
                      try { URL.revokeObjectURL(it.previewUrl!); } catch { /* ignore */ }
                    });
                    return prev.filter((it) => it.id !== id);
                  });
                }}
                onClearItems={() => {
                  stagedHubItems.forEach((it) => {
                    ((it.previewUrl) ? (() => {
                      try { URL.revokeObjectURL(it.previewUrl); } catch { /* ignore */ }
                    })() : undefined);
                  });
                  setStagedHubItems([]);
                }}
                onClose={() => setTransferHubOpen(false)}
              />
            ) : null}
            {renderStreamQuickBar({
              activeSessionId,
              keyboardVisible: imeOpen,
              keyboardInsetPx: Math.max(0, bottomInsetPx - bottomChromeInsetPx),
              onToggleKeyboard: onRequestKeyboard,
              pcKeyboardOpen: false,
              onTogglePcKeyboard: undefined,
              onStageRelayout,
              onImagePaste: (sid, file, opts) => handleTrackedImagePaste(sid, file, opts),
              onFileAttach: (sid, file, opts) => onFileAttach?.(sid, file, opts?.pasteTarget
                ? { pasteTarget: opts.pasteTarget }
                : (streamId ? { pasteTarget: { kind: 'remote-window', streamId, targetId: activeTarget.streamTargetId } } : {})),
            })}
            </div>
          </div>
        </div>
      ) : null}
      {inputDockExpanded ? (
        <div
          ref={inputDockRef}
          data-no-drag="true"
          data-testid="remote-window-input-fav-dock"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: showInputCard ? 'auto' : layout.dockHorizontalInsetPx + leftRailInsetPx,
            width: showInputCard ? `min(calc(100% - ${104 + leftRailInsetPx + rightRailInsetPx}px), 360px)` : undefined,
            right: layout.dockHorizontalInsetPx + rightRailInsetPx,
            bottom: (openCorner !== undefined ? layout.inputPillBottom : layout.inputDockBottom) + layout.imeLift,
            maxHeight: `calc(100% - ${(openCorner !== undefined ? layout.inputPillBottom : layout.inputDockBottom) + layout.imeLift + 8}px)`,
            overflowY: 'auto',
            boxSizing: 'border-box',
            zIndex: 113,
            padding: '12px',
            borderRadius: 16,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            border: '1px solid var(--zterm-panel-border)',
            boxShadow: 'var(--zterm-settings-shadow)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 6, borderBottom: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--zterm-panel-text)' }}>输入与发送</span>
              {directImeInput ? (
                <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'color-mix(in srgb, var(--zterm-settings-accent) 18%, transparent)', color: 'var(--zterm-settings-accent)' }}>
                  直输已开
                </span>
              ) : null}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                data-testid="remote-window-pc-keyboard-pill"
                aria-label="电脑键盘"
                aria-pressed={pcKeyboardOpen}
                title="切换到完整电脑键盘"
                className="stream-action"
                onClick={() => applyPcKeyboardTransition('open-pc-keyboard')}
                style={{
                  minHeight: 28,
                  padding: '0 9px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  border: 'none',
                }}
              >
                <RemoteWindowIcon name="keyboard" size={14} />
                <span>电脑键盘</span>
              </button>
              <button
                type="button"
                data-testid="remote-window-input-collapse-bar"
                aria-label="输入"
                aria-expanded="true"
                className="stream-action"
                onClick={() => {
                  hideKeyboardOnInputCollapse();
                  setInputDockExpanded(false);
                }}
                style={{ minHeight: 28, padding: '0 10px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer', border: 'none' }}
              >
                收起
              </button>
            </div>
          </div>
          <details
            data-testid={resolveFourCornerLayerSpec('inputSecondaryOptions').testId}
            open={resolveFourCornerLayerSpec('inputSecondaryOptions').defaultOpen || undefined}
            style={{
              padding: '6px 8px',
              borderRadius: 10,
              border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)',
              background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
            }}
          >
            <summary style={{ fontSize: 11, fontWeight: 700, color: 'var(--zterm-panel-muted)', cursor: 'pointer', listStylePosition: 'inside' }}>
              {resolveFourCornerLayerSpec('inputSecondaryOptions').summaryLabel}
            </summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6 }}>
              <div data-testid="remote-window-favorite-slots" className="stream-window-row">
                {windowButtons}
                {!inputDockDraft && lastSentDraft ? (
                  <button
                    type="button"
                    data-testid="remote-window-restore-last-draft"
                    onClick={() => setInputDockDraft(lastSentDraft)}
                    className="stream-action stream-window"
                    title="恢复刚才发送的文本到输入框，防止断网丢失"
                  >
                    找回上次
                  </button>
                ) : null}
                {currentAppGroup ? (
                  <button
                    type="button"
                    data-testid="remote-window-fav-current-toggle"
                    onClick={() => setFavoriteApps((prev) => toggleRemoteWindowFavoriteApp(prev, currentAppGroup.favoriteKey, !currentAppGroup.favorite))}
                    aria-pressed={currentAppGroup.favorite}
                    className="stream-action stream-window"
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <RemoteWindowIcon name={currentAppGroup.favorite ? 'star-filled' : 'star'} size={13} />
                      <span>{currentAppGroup.favorite ? '已收藏' : '收藏'}</span>
                    </span>
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="remote-window-auto-collapse-toggle"
                  aria-pressed={autoCollapseAfterSend}
                  title="开启后，发送文本会自动收起输入框与键盘"
                  onClick={() => {
                    setAutoCollapseAfterSend((prev) => {
                      const next = !prev;
                      REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.autoCollapseAfterSend.write(next);
                      return next;
                    });
                  }}
                  className="stream-action"
                >
                  {autoCollapseAfterSend ? '发后收起✓' : '发后收起'}
                </button>
              </div>
            </div>
          </details>
          {dialogUploadPreviews.length > 0 || dialogTransferStatus ? (
            <div
              data-testid="remote-window-dialog-upload-preview"
              style={{
                flex: 'none',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                paddingBottom: 4,
                borderBottom: '1px solid var(--zterm-panel-border)',
              }}
            >
              {dialogUploadPreviews.length > 0 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', scrollbarWidth: 'none' }}>
                  {dialogUploadPreviews.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        flex: '0 0 auto',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '3px 6px 3px 3px',
                        borderRadius: 8,
                      }}
                      className="stream-upload" data-status={item.status}
                    >
                      {item.url ? (
                        <img
                          src={item.url}
                          alt={item.name}
                          style={{ width: 28, height: 28, borderRadius: 5, objectFit: 'cover', display: 'block' }}
                        />
                      ) : item.kind === 'file' ? (
                        <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', paddingLeft: 4, color: 'var(--zterm-panel-muted)' }}>
                          <RemoteWindowIcon name="file" size={14} />
                        </span>
                      ) : null}
                      <span style={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.kind === 'file'
                          ? (item.status === 'uploading' ? `${item.name}…` : item.status === 'done' ? `✓ ${item.name}` : `失败 ${item.name}`)
                          : (item.status === 'uploading' ? '传图中…' : item.status === 'done' ? '✓ 已粘贴' : '失败')}
                      </span>
                      <button
                        type="button"
                        aria-label="关闭图片预览"
                        onClick={() => {
                          try { URL.revokeObjectURL(item.url); } catch { /* ignore */ }
                          setDialogUploadPreviews((prev) => prev.filter((p) => p.id !== item.id));
                        }}
                        style={{ background: 'transparent', border: 'none', color: 'inherit', fontSize: 16, padding: '0 5px', cursor: 'pointer' }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              {dialogTransferStatus ? (
                <span data-testid="remote-window-dialog-transfer-status" style={{ fontSize: 11, color: 'var(--zterm-settings-accent)' }}>
                  {dialogTransferStatus}
                </span>
              ) : null}
            </div>
          ) : null}
          <div style={{ display: 'flex', flexDirection: 'column', flex: 'none', gap: 8 }}>
            <textarea
              ref={composerRef}
              rows={2}
              className="stream-compose-input"
              data-testid="remote-window-standalone-input"
              readOnly={Boolean(inputBlocked)}
              enterKeyHint="send"
              value={inputDockDraft}
              onClick={event => focusComposer(event.currentTarget)}
              onCompositionStart={() => { composerComposingRef.current = true; }}
              onCompositionEnd={() => { composerComposingRef.current = false; }}
              onFocus={event => {
                void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
                ((!isFocusingComposer && typeof keyboardBridge()?.show === 'function') ? (() => {
                  focusComposer(event.currentTarget);
                })() : undefined);
              }}
              onChange={(e) => {
                setInputDockDraft(e.target.value);
                const el = e.currentTarget;
                el.style.height = 'auto';
                el.style.height = `${Math.min(168, Math.max(62, el.scrollHeight))}px`;
              }}
              onKeyDown={(e) => {
                ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composerComposingRef.current) ? (() => {
                  e.preventDefault();
                  handleComposerEnterSubmit(false);
                })() : undefined);
              }}
              placeholder="输入文本发送到远端（自动换行）..."
              style={{
                width: '100%',
                minWidth: 0,
                minHeight: 62,
                maxHeight: 168,
                borderRadius: 12,
                border: '1px solid var(--zterm-panel-border)',
                background: 'var(--zterm-panel-surface)',
                color: 'var(--zterm-panel-text)',
                padding: '10px 12px',
                fontSize: 15,
                lineHeight: 1.45,
                resize: 'none',
                overflowY: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                boxSizing: 'border-box',
              }}
            />
            <div className="stream-compose-actions">
              {onImagePaste ? (
                <button
                  type="button"
                  data-testid="remote-window-dialog-image-btn"
                  aria-label="选择图片并粘贴"
                  title="多选图片并粘贴到远端窗口"
                  onClick={triggerImagePicker}
                  className="stream-action"
                >
                  传图
                </button>
              ) : null}
              {onFileAttach ? (
                <button
                  type="button"
                  data-testid="remote-window-dialog-file-btn"
                  aria-label="发送文件并打开目录"
                  title="选择本地文件发送到目标主机并打开所在目录聚焦"
                  onClick={triggerFilePicker}
                  className="stream-action"
                >
                  文件
                </button>
              ) : null}
              <button
                type="button"
                data-testid="remote-window-direct-ime-toggle"
                aria-pressed={directImeInput}
                title="开启后点击远端输入框仅弹系统输入法（点右下角输入图标仍打开此框）"
                onClick={() => {
                  const next = !directImeInput;
                  setDirectImeInputPersisted(next);
                  ((next) ? (() => {
                    summonDirectImeOnly();
                  })() : undefined);
                }}
                className="stream-action"
              >
                {directImeInput ? '直输✓' : '直输'}
              </button>
              <button
                type="button"
                data-testid="remote-window-standalone-send"
                disabled={Boolean(inputBlocked) || !inputDockDraft.trim()}
                onClick={() => {
                  submitStandaloneText();
                  const el = inputDockRef.current?.querySelector('textarea');
                  ((el) ? (() => { el.style.height = '62px'; })() : undefined);
                }}
                className="stream-action stream-send"
              >
                发送
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {pcKeyboardOpen ? (() => {
        const isMacHost = pasteShortcut === 'cmd+v';
        const safeDispatchPcKey = (
          key: string,
          code: string,
          explicitMods?: PcKeyboardModifiers,
        ) => {
const plan = decideRemoteWindowPcKeyDispatch({
            canSendInput: Boolean(activeSessionId && streamId && sendInput),
            elapsedSinceSwipeMs:
              pcSwipeConsumedAtRef.current > 0
                ? Date.now() - pcSwipeConsumedAtRef.current
                : Number.MAX_SAFE_INTEGER,
            explicitMods,
            stickyMods: pcMods,
            pcComboMode,
          });
return (!plan.shouldDispatch || !activeSessionId || !streamId || !sendInput) ? (() => { return; })() : (() => {
const targetId = activeTarget.streamTargetId;
const { ctrlKey, shiftKey, altKey, metaKey } = plan;
sendInput(activeSessionId, {
            streamId,
            targetId,
            event: { kind: 'key', phase: 'down', key, code, ctrlKey, shiftKey, altKey, metaKey },
          });
sendInput(activeSessionId, {
            streamId,
            targetId,
            event: { kind: 'key', phase: 'up', key, code, ctrlKey, shiftKey, altKey, metaKey },
          });
((plan.resetStickyMods) ? (() => {
            setPcMods({ ctrl: false, shift: false, alt: false, meta: false });
          })() : undefined);
})();
};
        return (
          <RemoteWindowPcKeyboard
            panelRef={pcKeyboardPanelRef}
            view={pcKeyboardView}
            onViewChange={setPcKeyboardView}
            isMacHost={isMacHost}
            comboMode={pcComboMode}
            onToggleComboMode={() => setPcComboMode((v) => !v)}
            mods={pcMods}
            onToggleMod={(mod) => setPcMods((prev) => ({ ...prev, [mod]: !prev[mod] }))}
            onDispatchKey={safeDispatchPcKey}
            onSwitchToTextInput={() => applyPcKeyboardTransition('switch-to-text-input')}
            onClose={() => applyPcKeyboardTransition('close-pc-keyboard')}
            swipeRef={pcSwipeRef}
            swipeConsumedAtRef={pcSwipeConsumedAtRef}
            wideScreen={pcKeyboardWideScreen}
            floating={pcKeyboardFloating}
            onToggleFloating={togglePcKeyboardFloating}
            floatingPosition={pcKeyboardFloatingPos}
            onFloatingPositionChange={setPcKeyboardFloatingPos}
            viewportWidth={pcViewportSize.width}
            viewportHeight={pcViewportSize.height}
          />
        );
      })() : null}
    </>
  );
}
