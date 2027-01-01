import { OFFLINE_INPUT_DISPATCH_RULES } from './RemoteWindowBottomDocks.tables.generated';
// @policy-pep
import { createStorageSchemaTable, isAndroidRemoteTarget } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  remoteWindowDirectImeSignalChannel,
  remoteWindowFavoritesSignalChannel,
  remoteWindowInputAckSignalChannel,
} from '@zterm/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { ImeAnchor } from '../../plugins/ImeAnchorPlugin';
import { RemoteDisplayAppMover } from './RemoteDisplayAppMover';
import { RemoteTransferHubPanel, type StagedTransferHubItem } from './RemoteTransferHubPanel';
import { RemoteWindowIcon } from './remote-window-icons';
import { RemoteWindowPcKeyboard } from './RemoteWindowPcKeyboard';
import { RemoteWindowShortcutEditorOverlay } from './RemoteWindowShortcutEditorOverlay';
import {
  openFileHubSignalChannel,
  registerActiveRemoteWindowDropTarget,
  remoteWindowDirectDropChannel,
} from '../../lib/harmony-drop-bridge';
import {
  useStoredRemoteWindowStripActions,
  writeStoredRemoteWindowShortcutActions,
} from '../../hooks/useRemoteWindowShortcutStorage';
import {
  createDefaultRemoteWindowShortcutActions,
  togglePcShortcutCardInCatalog,
  type RemoteWindowShortcutAction,
} from '../../lib/remote-window-shortcut-actions';
import type { RemoteWindowInputEventPayload, RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { SharedDragHandlers } from './draggable-bubble-shared';
import { useStreamCornerDrag } from './useStreamCornerDrag';
import { useDraggableFloatingPanel } from './useDraggableFloatingPanel';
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
  decideBottomQuickStripLayout,
  decideBottomQuickStripOrder,
  decideBottomQuickStripVisibility,
  decideHarmonyWebImeSummon,
  resolveRemoteWindowInputTriggerPresentation,
  type HarmonyWebImeSummonAction,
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

import {
  DIRECT_IME_MAX_BACKSPACE_BURST,
  DIRECT_IME_SENTINEL,
  computeDirectImeDelta,
  decideDirectImeFlushAction,
  decideDirectImeTextDispatch,
  dropLastCodePoint,
  shouldSuppressDirectImeDuplicateCommit,
  type DirectImeCommitRecord,
  type DirectImeCommitSource,
  type DirectImeFlushAction,
  type DirectImeTextDispatchRoute,
} from './remote-window-direct-ime';
import {
  createDirectImeStabilizerRuntime,
  remoteWindowDirectImePreviewSignalChannel,
  type DirectImePreviewSnapshot,
  type DirectImeStabilizerRuntime,
} from './remote-window-direct-ime-runtime';

function setDirectImeProxyValueWithCaret(el: HTMLTextAreaElement, text: string) {
  const next = `${DIRECT_IME_SENTINEL}${text}`;
  if (el.value !== next) {
    el.value = next;
  }
  const end = el.value.length;
  try {
    el.setSelectionRange(end, end);
  } catch {
    // ignore selection errors on detached inputs
  }
}

function resetDirectImeProxyValue(el: HTMLTextAreaElement) {
  setDirectImeProxyValueWithCaret(el, '');
}

function readHarmonyKeyboardInsetPx(): number {
  if (typeof window === 'undefined') return 0;
  const raw = Number((window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX || 0);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
}

let harmonyRemoteImeRetryTimerId: number | null = null;

function clearHarmonyRemoteImeRetryTimer(): void {
  if (typeof window !== 'undefined' && harmonyRemoteImeRetryTimerId !== null) {
    window.clearTimeout(harmonyRemoteImeRetryTimerId);
    harmonyRemoteImeRetryTimerId = null;
  }
}

function showKeyboard() {
  const bridge = keyboardBridge();
  if ((bridge?.show)) { bridge.show(); } else { void Keyboard.show().catch(() => undefined); }
}

function hideKeyboard() {
  clearHarmonyRemoteImeRetryTimer();
  const bridge = keyboardBridge();
  if ((bridge?.hide)) { bridge.hide(); } else { void Keyboard.hide().catch(() => undefined); }
}

let isFocusingComposer = false;

function scheduleHarmonyRemoteImeRetry(
  target: HTMLElement | null,
  bridge: ReturnType<typeof keyboardBridge>,
  isStillAllowed: () => boolean,
  refocusTarget: boolean,
): void {
  if (typeof window === 'undefined') return;
  clearHarmonyRemoteImeRetryTimer();
  // Delay past ArkTS KeyboardBridge's 30ms + 120ms = 150ms fallback window so a
  // retry never aborts an in-flight native IMF attach.
  harmonyRemoteImeRetryTimerId = window.setTimeout(() => {
    harmonyRemoteImeRetryTimerId = null;
    const shouldRetry = Boolean(target) && isStillAllowed() && document.activeElement === target && readHarmonyKeyboardInsetPx() <= 0;
    if (!shouldRetry) return;
    if (refocusTarget && target) {
      isFocusingComposer = true;
      try {
        target.focus({ preventScroll: true });
      } finally {
        isFocusingComposer = false;
      }
    }
    bridge?.showRemoteIme?.();
  }, 280);
}

function focusComposer(editor: HTMLTextAreaElement, options?: { remoteTriggered?: boolean }) {
const bridge = keyboardBridge();
const action = decideRemoteWindowComposerIme({
    readOnly: editor.readOnly,
    hasHarmonyShowBridge: typeof bridge?.show === 'function',
  });
if ((action === 'none')) return undefined;
if ((options?.remoteTriggered && action !== 'arkweb')) void ImeAnchor?.setEditorActive?.({ active: true, showKeyboard: true })?.catch?.(() => undefined);
isFocusingComposer = true;
try {
    editor.focus({ preventScroll: true });
    const end = editor.value.length;
    try { editor.setSelectionRange(end, end); } catch { /* ignore selection errors */ }
  } finally {
    isFocusingComposer = false;
  }
if ((document.activeElement !== editor)) return undefined;
if ((action === 'arkweb')) {
  // Keep an already-open HarmonyOS keyboard session intact; re-calling show()/
  // showRemoteIme() on existing HAP builds detaches live native IMF listeners.
  const hasRemoteIme = typeof bridge?.showRemoteIme === 'function';
  const summonAction = decideHarmonyWebImeSummon({
    keyboardAlreadyVisible: readHarmonyKeyboardInsetPx() > 0,
    hasRemoteImeBridge: hasRemoteIme,
    preferRemoteIme: Boolean(options?.remoteTriggered),
  });
  const summonHandlers: Record<HarmonyWebImeSummonAction, () => void> = {
    'keep-open': () => undefined,
    'call-remote-ime-and-retry': () => {
      bridge?.showRemoteIme?.();
      scheduleHarmonyRemoteImeRetry(editor, bridge, () => true, true);
    },
    'call-show-and-retry': () => {
      bridge?.show();
      scheduleHarmonyRemoteImeRetry(editor, bridge, () => true, false);
    },
    'call-show-only': () => {
      bridge?.show();
    },
  };
  summonHandlers[summonAction]();
  return;
}
void Keyboard.show().catch(() => undefined);
if ((options?.remoteTriggered && typeof window !== 'undefined')) window.setTimeout(() => {
        if ((document.activeElement === editor)) void Keyboard.show().catch(() => undefined);
  }, 60);
}

export interface RemoteWindowBottomDocksProps {
  workspace?: boolean;
  inputBlocked?: boolean;
  suppressCornerTriggers?: boolean;
  leftRailInsetPx?: number;
  rightRailInsetPx?: number;
  stageWidthPx?: number;
  stageHeightPx?: number;
  bottomBlankPx?: number;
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
  pointerEvents: 'auto' as const,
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
  stageWidthPx = 0,
  stageHeightPx = 0,
  bottomBlankPx,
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
  const { allActions: allStoredShortcuts, stripActions: quickPhraseActions } = useStoredRemoteWindowStripActions();
  const [quickStripEditorOpen, setQuickStripEditorOpen] = useState(false);
  const [quickStripEditorMode, setQuickStripEditorMode] = useState<'list' | 'form'>('form');
  const [relayoutFeedback, setRelayoutFeedback] = useState(false);
  const relayoutTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (relayoutTimerRef.current !== null) {
      window.clearTimeout(relayoutTimerRef.current);
      relayoutTimerRef.current = null;
    }
  }, []);
  const triggerStageRelayout = useCallback(() => {
    if (!onStageRelayout) return;
    onStageRelayout();
    setRelayoutFeedback(true);
    if (relayoutTimerRef.current !== null) {
      window.clearTimeout(relayoutTimerRef.current);
    }
    relayoutTimerRef.current = window.setTimeout(() => {
      relayoutTimerRef.current = null;
      setRelayoutFeedback(false);
    }, 1500);
  }, [onStageRelayout]);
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
  useLayoutEffect(() => (!workspace || (inputOwner.current.draftKey === draftKey && inputOwner.current.streamId === streamId)) ? undefined : (() => {
inputOwner.current = { draftKey, streamId };
lastRemoteTextInputFocusNonceRef.current = remoteTextInputFocusNonce;
lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
})(), [workspace, draftKey, streamId, remoteTextInputFocusNonce, remoteTextInputBlurNonce]);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const directImeProxyRef = useRef<HTMLTextAreaElement>(null);
  const directImeComposingRef = useRef(false);
  const directImeCommittedTextRef = useRef('');
  const lastDirectImeCommitRef = useRef<DirectImeCommitRecord | null>(null);
  const [directImePreview, setDirectImePreview] = useState<DirectImePreviewSnapshot>(() =>
    remoteWindowDirectImePreviewSignalChannel.getSnapshot(),
  );
  useEffect(() => remoteWindowDirectImePreviewSignalChannel.subscribe(setDirectImePreview), []);
  const directImeCommitContextRef = useRef<{
    activeSessionId?: string | null;
    streamId?: string | null;
    targetId: string;
    draftKey: string | null;
    sendInput?: RemoteWindowBottomDocksProps['sendInput'];
    sendDirectImeBackspaces: (count: number, targetId: string) => void;
    dispatchDirectImeText: (params: {
      readonly activeSessionId?: string | null;
      readonly streamId?: string | null;
      readonly targetId: string;
      readonly draftKey: string | null;
      readonly text: string;
      readonly textKind: ReturnType<typeof classifyHarmonyImeText>;
      readonly source: DirectImeCommitSource;
      readonly sendInput?: RemoteWindowBottomDocksProps['sendInput'];
      readonly onResetBuffer?: () => void;
      readonly onSyncBuffer?: () => void;
    }) => void;
  }>({
    activeSessionId,
    streamId,
    targetId: activeTarget.streamTargetId,
    draftKey,
    sendInput,
    sendDirectImeBackspaces: () => undefined,
    dispatchDirectImeText: () => undefined,
  });
  const directImeStabilizerRef = useRef<DirectImeStabilizerRuntime | null>(null);
  if (!directImeStabilizerRef.current) {
    directImeStabilizerRef.current = createDirectImeStabilizerRuntime({
      ownerId: 'bottom-docks',
      onCommit: ({ deleteCount, insertText, appendEnter, source }) => {
        const ctx = directImeCommitContextRef.current;
        if (deleteCount > 0) {
          ctx.sendDirectImeBackspaces(deleteCount, ctx.targetId);
        }
        const textKind = appendEnter
          ? (insertText.length > 0 ? 'text-with-trailing-enter' : 'enter-only')
          : 'plain-text';
        const text = appendEnter ? `${insertText}\n` : insertText;
        if (!text) return;
        ctx.dispatchDirectImeText({
          activeSessionId: ctx.activeSessionId,
          streamId: ctx.streamId,
          targetId: ctx.targetId,
          draftKey: ctx.draftKey,
          text,
          textKind,
          source,
          sendInput: ctx.sendInput,
          onResetBuffer: () => {
            directImeCommittedTextRef.current = '';
            const targetEl = directImeProxyRef.current;
            if (targetEl) resetDirectImeProxyValue(targetEl);
          },
        });
      },
      onDiscard: (remoteCommittedTail) => {
        directImeCommittedTextRef.current = remoteCommittedTail;
        const targetEl = directImeProxyRef.current;
        if (targetEl) setDirectImeProxyValueWithCaret(targetEl, remoteCommittedTail);
      },
    });
  }
  const resetDirectImeShadowBuffer = useCallback((el?: HTMLTextAreaElement | null) => {
    directImeCommittedTextRef.current = '';
    const targetEl = el ?? directImeProxyRef.current;
    if (targetEl) resetDirectImeProxyValue(targetEl);
  }, []);
  useEffect(() => () => {
    directImeStabilizerRef.current?.dispose();
  }, []);
  useEffect(() => {
    directImeStabilizerRef.current?.resetAll(false);
    resetDirectImeShadowBuffer();
    lastDirectImeCommitRef.current = null;
  }, [activeTarget.streamTargetId, streamId, resetDirectImeShadowBuffer]);
  const composerComposingRef = useRef(false);
  const lastComposerEnterHandledAtRef = useRef(0);
  const focusComposerOnOpen = useRef(false);
  const focusComposerRemoteTriggeredRef = useRef(false);
  directImeInputRef.current = directImeInput;
  const setDirectImeInputPersisted = (next: boolean) => (!REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.directIme.write(next)) ? undefined : (() => {
setDirectImeInput(next);
remoteWindowDirectImeSignalChannel.publish(next);
})();
  useEffect(() => {
    return remoteWindowDirectImeSignalChannel.subscribe((next) => {
      setDirectImeInput(next);
            if ((next)) setInputDockExpanded(false); else {
      // Leaving direct-IME mode: release native ImeAnchor focus lock so WebView
      // floating composer textarea can focus and receive typing without focus-stealing loops.
      void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
      }
    });
  }, [setInputDockExpanded]);

  const wasInputDockExpandedRef = useRef(inputDockExpanded);
  const skipNextCloseHideRef = useRef(false);
  const hideKeyboardOnInputCollapse = () => {
    if ((inputDockExpanded)) { skipNextCloseHideRef.current = true; }
    hideKeyboard();
  };
  useLayoutEffect(() => {
const wasExpanded = wasInputDockExpandedRef.current;
wasInputDockExpandedRef.current = inputDockExpanded;
if ((wasExpanded && !inputDockExpanded)) {
  const skip = skipNextCloseHideRef.current;
  skipNextCloseHideRef.current = false;
    if ((!skip && !directImeInputRef.current)) hideKeyboard();
}
if ((!inputDockExpanded)) return undefined;
directImeProxyRef.current?.blur();
void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
return () => {
      void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
    };
}, [inputDockExpanded]);

  const summonDirectImeOnly = useCallback(() => {
    setInputDockExpanded(false);
    setPcKeyboardOpen(false);
    const bridge = keyboardBridge();
    const hasRemoteImeBridge = typeof bridge?.showRemoteIme === 'function';
    const isNativeCapacitor = !hasRemoteImeBridge && Capacitor.isNativePlatform();
    const proxy = directImeProxyRef.current;
    if (proxy && !inputBlocked && !isNativeCapacitor) {
      resetDirectImeProxyValue(proxy);
      proxy.focus({ preventScroll: true });
    }
    onRequestKeyboard();
    if (hasRemoteImeBridge) {
      const summonAction = decideHarmonyWebImeSummon({
        keyboardAlreadyVisible: readHarmonyKeyboardInsetPx() > 0,
        hasRemoteImeBridge: true,
        preferRemoteIme: true,
      });
      const handlers: Record<HarmonyWebImeSummonAction, () => void> = {
        'keep-open': () => undefined,
        'call-remote-ime-and-retry': () => {
          bridge?.showRemoteIme?.();
          scheduleHarmonyRemoteImeRetry(proxy, bridge, () => !inputBlocked, false);
        },
        'call-show-and-retry': () => {
          bridge?.show();
          scheduleHarmonyRemoteImeRetry(proxy, bridge, () => !inputBlocked, false);
        },
        'call-show-only': () => {
          bridge?.show();
        },
      };
      handlers[summonAction]();
      return;
    }
    !isNativeCapacitor && showKeyboard();
  }, [inputBlocked, onRequestKeyboard, setInputDockExpanded]);

  useLayoutEffect(() => (remoteTextInputFocusNonce <= 0 || remoteTextInputFocusNonce === lastRemoteTextInputFocusNonceRef.current) ? (undefined) : (() => {
lastRemoteTextInputFocusNonceRef.current = remoteTextInputFocusNonce;
if ((directImeInputRef.current)) {
  summonDirectImeOnly();
  return undefined;
}
focusComposerOnOpen.current = true;
focusComposerRemoteTriggeredRef.current = true;
setPcKeyboardOpen(false);
setInputDockExpanded(true);
if ((composerRef.current)) {
  focusComposerOnOpen.current = false;
  focusComposerRemoteTriggeredRef.current = false;
  focusComposer(composerRef.current, { remoteTriggered: true });
}
})(), [remoteTextInputFocusNonce, setInputDockExpanded, summonDirectImeOnly]);

  // ArkWeb needs the actual editor focused at commit. Upload previews also
  // expand this dock, but must not summon the keyboard.
  useLayoutEffect(() => (!focusComposerOnOpen.current || !composerRef.current) ? undefined : (() => {
const remoteTriggered = focusComposerRemoteTriggeredRef.current;
focusComposerOnOpen.current = false;
focusComposerRemoteTriggeredRef.current = false;
focusComposer(composerRef.current, { remoteTriggered });
})(), [inputDockExpanded, openCorner, remoteTextInputFocusNonce]);

  useLayoutEffect(() => (remoteTextInputBlurNonce <= 0 || remoteTextInputBlurNonce === lastRemoteTextInputBlurNonceRef.current) ? (undefined) : (() => {
lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
focusComposerOnOpen.current = false;
focusComposerRemoteTriggeredRef.current = false;
hideKeyboardOnInputCollapse();
setInputDockExpanded(false);
setPcKeyboardOpen(false);
const active = document.activeElement;
if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) active.blur(); else {
  const el = composerRef.current;
    if ((el && active === el)) el.blur();
}
directImeProxyRef.current?.blur();
void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
if ((directImeInputRef.current)) void ImeAnchor?.hide?.()?.catch?.(() => undefined);
return undefined;
})(), [remoteTextInputBlurNonce, setInputDockExpanded]);
  const [pcKeyboardOpen, setPcKeyboardOpen] = useState(false);
  const [pcKeyboardView, setPcKeyboardView] = useState<PcKeyboardView>('main');
  const [pcKeyboardFloatingPref, setPcKeyboardFloatingPref] = useState<boolean>(() =>
    PC_KEYBOARD_FLOATING_CELL.read());
  const [pcKeyboardFloatingPos, setPcKeyboardFloatingPos] = useState<{ left: number; top: number } | undefined>(undefined);
  const [pcViewportSize, setPcViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));
  useEffect(() => (typeof window === 'undefined') ? (undefined) : (() => {
const syncViewport = () => setPcViewportSize({ width: window.innerWidth, height: window.innerHeight });
syncViewport();
window.addEventListener('resize', syncViewport);
return () => window.removeEventListener('resize', syncViewport);
})(), []);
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
  const setInputDockDraft = useCallback((text: string) => (!draftKey) ? (() => {
      setStandaloneDraft(text);
      return;
    })() : (() => {
setDrafts(previous => {
      const next = new Map(previous);
            if ((text)) {
      next.delete(draftKey);
      next.set(draftKey, text);
      } else next.delete(draftKey);
      REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.workspaceDrafts.write(Object.fromEntries(next));
      return next;
    });
})(), [draftKey]);
  const inputDockDraftRef = useRef(inputDockDraft);
  inputDockDraftRef.current = inputDockDraft;
  useEffect(() => (workspace) ? undefined : (() => {
if ((inputDockDraft || queuedOfflineSendsRef.current.length === 0)) REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.write(inputDockDraft);
})(), [workspace, inputDockDraft]);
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
  const toolsCardDrag = useDraggableFloatingPanel({ enabled: openCorner === 'tools', resetKey: openCorner === 'tools' ? 1 : 0 });
  const inputCardDrag = useDraggableFloatingPanel({ enabled: inputDockExpanded && showInputCard, resetKey: inputDockExpanded ? 1 : 0 });
  const inputDockRef = useRef<HTMLDivElement | null>(null);
  const pcKeyboardPanelRef = useRef<HTMLDivElement | null>(null);
  const pcSwipeRef = useRef<{ startX: number; startY: number; handled: boolean } | null>(null);
  const pcSwipeConsumedAtRef = useRef(0);
  const pendingEnterTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => () => {
        if ((pendingEnterTimerRef.current !== null)) {
    window.clearTimeout(pendingEnterTimerRef.current);
    pendingEnterTimerRef.current = null;
    }
        if ((pendingDraftSendRef.current?.retryTimerId != null)) {
    window.clearTimeout(pendingDraftSendRef.current.retryTimerId);
    pendingDraftSendRef.current.retryTimerId = null;
    }
    pendingDraftSendRef.current = null;
  }, [draftKey]);

  useLayoutEffect(() => {
const pending = pendingDraftSendRef.current;
if ((!pending)) return undefined;
if ((inputBlocked)) {
    if ((pending.retryTimerId != null)) {
  window.clearTimeout(pending.retryTimerId);
  pending.retryTimerId = null;
  }
  pendingDraftSendRef.current = null;
  return;
}
if ((!streamId || !sendInput)) {
    if ((pending.retryTimerId != null)) {
  window.clearTimeout(pending.retryTimerId);
  pending.retryTimerId = null;
  }
    if ((!queuedOfflineSendsRef.current.some((item) => item.sequence === pending.sequence))) queuedOfflineSendsRef.current.push({
    draftKey,
    text: pending.text,
    sequence: pending.sequence,
    targetId: pending.targetId,
  });
  pendingDraftSendRef.current = null;
  setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
}
}, [draftKey, inputBlocked, streamId, Boolean(sendInput)]);

  const dispatchDirectImeText = useCallback((params: {
    readonly activeSessionId?: string | null;
    readonly streamId?: string | null;
    readonly targetId: string;
    readonly draftKey: string | null;
    readonly text: string;
    readonly textKind: ReturnType<typeof classifyHarmonyImeText>;
    readonly source: DirectImeCommitSource;
    readonly sendInput?: RemoteWindowBottomDocksProps['sendInput'];
    readonly onResetBuffer?: () => void;
    readonly onSyncBuffer?: () => void;
  }) => {
    const { text, textKind, source, targetId } = params;
    const plan = decideDirectImeTextDispatch({
      transportReady: Boolean(params.activeSessionId && params.streamId && params.sendInput),
      textKind,
    });
    const settle = () => (plan.resetBufferOnSuccess ? params.onResetBuffer?.() : params.onSyncBuffer?.());
    const handlers: Record<DirectImeTextDispatchRoute, () => void> = {
      'enqueue-fifo': () => {
        const body = textKind === 'text-with-trailing-enter' ? text.replace(/[\r\n]+$/, '') : text;
        if (body) {
          queuedOfflineSendsRef.current.push({
            draftKey: params.draftKey,
            text: body,
            sequence: `ime-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            targetId,
            appendEnter: textKind === 'text-with-trailing-enter',
          });
          setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
          lastDirectImeCommitRef.current = { text: body, atMs: Date.now(), source };
        }
        settle();
      },
      'send-enter-only': () => {
        dispatchRemoteWindowStandaloneEnter({
          activeSessionId: params.activeSessionId,
          streamId: params.streamId,
          targetId,
          sendInput: params.sendInput,
        });
        settle();
      },
      'send-text-then-enter': () => {
        const body = text.replace(/[\r\n]+$/, '');
        if (body) {
          const sent = dispatchRemoteWindowStandaloneText({
            activeSessionId: params.activeSessionId,
            streamId: params.streamId,
            targetId,
            text: body,
            sendInput: params.sendInput,
          });
          if (!sent) {
            setDialogTransferStatus('发送失败，请检查远端连接');
            params.onSyncBuffer?.();
            return;
          }
          lastDirectImeCommitRef.current = { text: body, atMs: Date.now(), source };
        }
        dispatchRemoteWindowStandaloneEnter({
          activeSessionId: params.activeSessionId,
          streamId: params.streamId,
          targetId,
          sendInput: params.sendInput,
        });
        settle();
      },
      'send-text-only': () => {
        const sent = dispatchRemoteWindowStandaloneText({
          activeSessionId: params.activeSessionId,
          streamId: params.streamId,
          targetId,
          text,
          sendInput: params.sendInput,
        });
        if (!sent) {
          setDialogTransferStatus('发送失败，请检查远端连接');
        } else {
          lastDirectImeCommitRef.current = { text, atMs: Date.now(), source };
        }
        settle();
      },
    };
    handlers[plan.route]();
  }, []);
  const dispatchDirectImeTextRef = useRef(dispatchDirectImeText);
  dispatchDirectImeTextRef.current = dispatchDirectImeText;

  const inputDockDraftRefForIme = inputDockDraftRef;
  const harmonyImeStateRef = useRef({
    activeSessionId,
    targetId: activeTarget.streamTargetId,
    draftKey,
    inputBlocked,
    inputDockExpanded,
    sendInput,
    setInputDockDraft,
    streamId,
  });
  harmonyImeStateRef.current = {
    activeSessionId,
    targetId: activeTarget.streamTargetId,
    draftKey,
    inputBlocked,
    inputDockExpanded,
    sendInput,
    setInputDockDraft,
    streamId,
  };
  useEffect(() => (typeof window === 'undefined' || !keyboardBridge()) ? (undefined) : (() => {
const handler = {
      onText(text: string) {
const s = harmonyImeStateRef.current;
const targetId = s.targetId;
const textKind = classifyHarmonyImeText(text);
const editor = composerRef.current;
const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(s.inputBlocked),
          inputDockExpanded: s.inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind,
        });
if ((route === 'ignore')) return undefined;
if ((route === 'composer' && editor)) {
  const cur = inputDockDraftRefForIme.current;
  const selectionAligned = editor.value === cur;
  const start = selectionAligned ? (editor.selectionStart ?? cur.length) : cur.length;
  const end = selectionAligned ? (editor.selectionEnd ?? start) : start;
    if ((textKind === 'enter-only')) {
        if ((cur.trimEnd())) submitStandaloneTextRef.current(); else if ((s.activeSessionId && s.streamId && s.sendInput)) dispatchRemoteWindowStandaloneEnter({ activeSessionId: s.activeSessionId, streamId: s.streamId, targetId, sendInput: s.sendInput });
    return;
  }
  if ((textKind === 'text-with-trailing-enter')) {
    const body = text.replace(/[\r\n]+$/, '');
    const next = `${cur.slice(0, start)}${body}${cur.slice(end)}`;
    s.setInputDockDraft(next);
    inputDockDraftRefForIme.current = next;
        if ((next.trim())) submitStandaloneTextRef.current();
    return;
  }
  {
    const next = `${cur.slice(0, start)}${text}${cur.slice(end)}`;
    inputDockDraftRefForIme.current = next;
    s.setInputDockDraft(next);
    return;
  }
}
if ((route !== 'direct-enter' && shouldSuppressDirectImeDuplicateCommit({
  text,
  deleteCount: 0,
  source: 'harmony-native',
  nowMs: Date.now(),
  lastCommit: lastDirectImeCommitRef.current,
}))) {
  return;
}
const hasTrailingEnter = textKind === 'enter-only' || textKind === 'text-with-trailing-enter';
const sanitizedText = hasTrailingEnter ? text.replace(/[\r\n]+$/, '') : text;
if ((sanitizedText.length > 0)) {
  lastDirectImeCommitRef.current = { text: sanitizedText, atMs: Date.now(), source: 'harmony-native' };
}
directImeStabilizerRef.current?.ingestEdit({
  deleteCount: 0,
  insertText: text,
  hasTrailingEnter,
  source: 'harmony-native',
});
},
      onDelete(length: number) {
const s = harmonyImeStateRef.current;
const editor = composerRef.current;
const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(s.inputBlocked),
          inputDockExpanded: s.inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind: 'plain-text',
        });
if ((route === 'ignore')) return undefined;
{
  const count = Math.max(1, Math.min(256, Math.trunc(length) || 1));
    if ((route === 'composer' && editor)) {
    const cur = inputDockDraftRefForIme.current;
    const selectionAligned = editor.value === cur;
    const start = selectionAligned ? (editor.selectionStart ?? cur.length) : cur.length;
    const end = selectionAligned ? (editor.selectionEnd ?? start) : start;
    const next = start !== end
      ? `${cur.slice(0, start)}${cur.slice(end)}`
      : `${cur.slice(0, Math.max(0, start - count))}${cur.slice(end)}`;
    inputDockDraftRefForIme.current = next;
    s.setInputDockDraft(next);
    return;
  }
  directImeStabilizerRef.current?.ingestEdit({
    deleteCount: count,
    insertText: '',
    hasTrailingEnter: false,
    source: 'harmony-native',
  });
}
},
      onEnter() {
const s = harmonyImeStateRef.current;
const targetId = s.targetId;
const editor = composerRef.current;
const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(s.inputBlocked),
          inputDockExpanded: s.inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind: 'enter-only',
        });
if ((route === 'ignore')) return undefined;
if ((route === 'composer' && editor)) {
  const cur = inputDockDraftRefForIme.current.trimEnd();
    if ((cur)) submitStandaloneTextRef.current(); else if ((s.activeSessionId && s.streamId && s.sendInput)) dispatchRemoteWindowStandaloneEnter({ activeSessionId: s.activeSessionId, streamId: s.streamId, targetId, sendInput: s.sendInput });
  return;
}
if ((!s.activeSessionId || !s.streamId || !s.sendInput)) {
  setDialogTransferStatus('输入连接未就绪，回车未发送');
  return;
}
directImeStabilizerRef.current?.flushNow(true);
},
    };
const imeWin = window as HarmonyImeWindow;
imeWin.ZTermHarmonyIme = handler;
return () => {
            if ((imeWin.ZTermHarmonyIme === handler)) delete imeWin.ZTermHarmonyIme;
    };
})(), []);

  // Only clear persisted draft once daemon confirms receipt via remote-window-input-ack.
  useEffect(() => (typeof window === 'undefined') ? (undefined) : (() => {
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
if ((settlement.action === 'ignore-unmatched-ack' || !pending)) return undefined;
if ((pending.retryTimerId !== null)) window.clearTimeout(pending.retryTimerId);
pendingDraftSendRef.current = null;
if ((settlement.shouldClearDraft)) {
  if ((!workspace)) { REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.clear(); }
  setInputDockDraft('');
}
setDialogTransferStatus(null);
if ((settlement.shouldScheduleAutoEnter)) {
    if ((pendingEnterTimerRef.current !== null)) window.clearTimeout(pendingEnterTimerRef.current);
  const ackTargetId = pending.targetId;
  pendingEnterTimerRef.current = window.setTimeout(() => {
    pendingEnterTimerRef.current = null;
    dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId: ackTargetId, sendInput });
  }, REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.autoEnterDelayMs);
}
};
return remoteWindowInputAckSignalChannel.subscribe(onInputAck);
})(), [activeSessionId, sendInput, streamId, draftKey]);

  useEffect(() => remoteWindowFavoritesSignalChannel.subscribe(() => setFavoriteApps(readRemoteWindowFavoriteApps())), []);

  useLayoutEffect(() => {
const reportInputHeight = () => {
      const inputH = inputDockExpanded ? (inputDockRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const nextInputH = inputH > 0 ? Math.ceil(inputH) : 0;
      setMeasuredInputDockHeightPx((prev) => (prev === nextInputH ? prev : nextInputH));
    };
reportInputHeight();
if ((!inputDockExpanded || typeof ResizeObserver !== 'function' || !inputDockRef.current)) return undefined;
{
  const observer = new ResizeObserver(reportInputHeight);
  observer.observe(inputDockRef.current);
  return () => observer.disconnect();
}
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
if ((typeof ResizeObserver !== 'function')) return undefined;
{
  const observer = new ResizeObserver(report);
  if ((quickBarDockRef.current)) { observer.observe(quickBarDockRef.current); }
  if ((pcKeyboardPanelRef.current)) { observer.observe(pcKeyboardPanelRef.current); }
  return () => observer.disconnect();
}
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
if ((!dispatchedSeq)) {
    if ((!queuedOfflineSendsRef.current.some((item) => item.sequence === sequenceKey))) queuedOfflineSendsRef.current.push({ draftKey, text, sequence: sequenceKey, targetId, appendEnter });
  setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
  return false;
}
{
    if ((appendEnter && activeSessionId && streamId && sendInput)) dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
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
        record.retryTimerId = window.setTimeout(() => (pendingDraftSendRef.current !== record) ? undefined : (record.attempts >= MAX_IDEMPOTENT_ATTEMPTS) ? (() => {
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
  })(), RETRY_INTERVAL_MS);
      };
  scheduleRetry();
  return true;
}
}, [activeSessionId, draftKey, sendInput, streamId]);

  const submitStandaloneText = () => {
const text = inputDockDraft;
if ((!text.trim())) return undefined;
{
  setLastSentDraft(text);
  REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.lastSentDraft.write(text);
  if ((!workspace)) { REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.write(text); }
  const prevPending = pendingDraftSendRef.current;
    if ((prevPending?.retryTimerId != null)) window.clearTimeout(prevPending.retryTimerId);
  const targetId = activeTarget.streamTargetId;
  const idempotencyKey = prevPending && prevPending.text === text
        ? prevPending.sequence
        : `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const dispatched = dispatchTextWithRetry(text, targetId, idempotencyKey);
    if ((!dispatched)) {
    // Keep the input box and IME open so the user can keep typing continuously during reconnect.
    inputDockDraftRef.current = '';
    setInputDockDraft('');
    return;
  }
    if ((dispatched && autoCollapseAfterSend)) {
  hideKeyboardOnInputCollapse();
  const standaloneTextarea = composerRef.current;
  standaloneTextarea?.blur();
  const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    if ((activeEl && activeEl !== standaloneTextarea && typeof activeEl.blur === 'function')) activeEl.blur();
  setInputDockExpanded(false);
  }
}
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
if ((action === 'ignore')) return undefined;
{
  const now = Date.now();
    if ((now - lastComposerEnterHandledAtRef.current < 80)) return undefined;
  lastComposerEnterHandledAtRef.current = now;
    if ((action === 'submit-draft')) {
    submitStandaloneText();
        if ((composerRef.current)) composerRef.current.style.height = '62px';
    return;
  }
  dispatchRemoteWindowStandaloneEnter({
        activeSessionId,
        streamId,
        targetId: activeTarget.streamTargetId,
        sendInput,
      });
}
};
  const handleComposerEnterSubmitRef = useRef(handleComposerEnterSubmit);
  handleComposerEnterSubmitRef.current = handleComposerEnterSubmit;

  useEffect(() => (!inputDockExpanded) ? (undefined) : (() => {
const editor = composerRef.current;
if ((!editor)) return undefined;
{
  const onBeforeInput = (event: InputEvent) => {
                if ((!event.isComposing
          && !composerComposingRef.current
          && isMobileImeEnterBeforeInput(event.inputType, event.data))) if ((!inputBlocked)) {
        event.preventDefault();
        handleComposerEnterSubmitRef.current(false);
        }
      };
  editor.addEventListener('beforeinput', onBeforeInput);
  return () => {
        editor.removeEventListener('beforeinput', onBeforeInput);
      };
}
})(), [inputBlocked, inputDockExpanded]);

  useEffect(() => (inputBlocked || !activeSessionId || !streamId || !sendInput) ? undefined : (() => {
const pendingQueue = queuedOfflineSendsRef.current;
if ((pendingQueue.length === 0)) return undefined;
{
  const matching: QueuedOfflineSendItem[] = [];
  const remaining: QueuedOfflineSendItem[] = [];
  for (const item of pendingQueue)   if ((item.draftKey === draftKey && item.targetId === activeTarget.streamTargetId)) matching.push(item); else remaining.push(item);
    if ((matching.length === 0)) return undefined;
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
                if ((!sentSeq)) {
          queuedOfflineSendsRef.current = [item, ...matching.slice(matching.indexOf(item) + 1), ...remaining];
          setDialogTransferStatus(`已排队待发送 (${queuedOfflineSendsRef.current.length})`);
          return;
        }
                if ((item.appendEnter)) dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId: item.targetId, sendInput });
      }
  setDialogTransferStatus((cur) => (cur?.startsWith('已排队待发送') ? null : cur));
    if ((!workspace && remaining.length === 0 && !inputDockDraftRef.current)) REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.clear();
}
})(), [activeSessionId, activeTarget.streamTargetId, draftKey, inputBlocked, sendInput, streamId, workspace]);

  const handleTrackedImagePaste = async (
    sid: string,
    file: File,
    opts?: { clipboardOnly?: boolean; expandDock?: boolean },
  ) => {
    if ((opts?.expandDock)) { setInputDockExpanded(true); }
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
    if ((opts?.expandDock)) { setInputDockExpanded(true); }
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
return (!targetSessionId || files.length === 0) ? undefined : (async () => {
for (let i = 0; i < files.length; i += 1) {
      try {
        await transferOne(targetSessionId, files[i]!);
      } catch {
        // Error state already surfaced inside dialog preview strip.
      }
            if ((i + 1 < files.length)) await new Promise((resolve) => window.setTimeout(resolve, 260));
    }
})();
};

  const dispatchHubItem = async (item: StagedTransferHubItem) => {
const sid = activeSessionId?.trim();
return (!sid || inputBlocked) ? undefined : (async () => {
setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'sending', error: undefined } : it)));
try {
            if ((item.kind === 'text' && item.text)) dispatchTextWithRetry(item.text!, activeTarget.streamTargetId, `hub-text-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`); else if ((item.kind === 'image' && item.file)) await handleTrackedImagePaste(sid, item.file!); else if ((item.kind === 'file' && item.file)) await handleTrackedFileSend(sid, item.file!);
      setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'done' } : it)));
    } catch (error) {
      const msg = error instanceof Error ? error.message : '发送失败';
      setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it)));
    }
})();
};
  const dispatchHubItemRef = useRef(dispatchHubItem);
  dispatchHubItemRef.current = dispatchHubItem;

  useEffect(() => (!activeSessionId || inputBlocked) ? (undefined) : (registerActiveRemoteWindowDropTarget()), [activeSessionId, inputBlocked]);

  useEffect(() => remoteWindowDirectDropChannel.subscribe((dropped) => (!activeSessionId || inputBlocked || dropped.length === 0) ? undefined : (() => {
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
})()), [activeSessionId, inputBlocked]);

  const toggleInputDock = () => {
    if ((!landscapeFloating)) { setPcKeyboardOpen(false); }
    focusComposerRemoteTriggeredRef.current = false;
    focusComposerOnOpen.current = !inputDockExpanded;
    setInputDockExpanded(!inputDockExpanded);
  };

  const applyPcKeyboardTransition = useCallback((event: PcKeyboardOverlayEvent) => {
    const plan = decideRemoteWindowPcKeyboardTransition(event);
        if ((plan.hideSystemIme)) hideKeyboardOnInputCollapse();
        if ((plan.collapseInputDock)) setInputDockExpanded(false);
        if ((plan.closeCorner && openCorner && !(plan.collapseInputDock && onInputExpandedChange && openCorner === 'input'))) onToggleCorner?.(openCorner);
    setPcKeyboardOpen(plan.pcKeyboardOpen);
        if ((plan.openInputCorner)) {
    focusComposerRemoteTriggeredRef.current = false;
    focusComposerOnOpen.current = true;
        if ((openCorner !== undefined)) {
    if ((openCorner !== 'input')) { onToggleCorner?.('input'); }
    } else setInputDockExpanded(true);
    }
  }, [openCorner, onToggleCorner]);

  useEffect(() => {
        if ((openCorner)) setPcKeyboardOpen(false);
  }, [openCorner]);

  useEffect(() => {
        if ((inputDockExpanded && !landscapeFloating)) setPcKeyboardOpen(false);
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
if ((onToggleCorner)) {
  flushSync(() => {
    if ((openCorner !== 'input')) { onToggleCorner('input'); }
    setPcKeyboardOpen(false);
  });
  if ((!workspace && composerRef.current === document.activeElement)) { onRequestKeyboard('composer'); }
  return;
}
if ((!landscapeFloating)) { setPcKeyboardOpen(false); }
setInputDockExpanded(true);
};

  const sendDirectImeBackspaces = useCallback((count: number, targetId: string) => {
    if (!activeSessionId || !streamId || !sendInput) return;
    const bounded = Math.max(0, Math.min(DIRECT_IME_MAX_BACKSPACE_BURST, Math.trunc(count) || 0));
    for (let i = 0; i < bounded; i += 1) {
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
  }, [activeSessionId, sendInput, streamId]);

  directImeCommitContextRef.current = {
    activeSessionId,
    streamId,
    targetId: activeTarget.streamTargetId,
    draftKey,
    sendInput,
    sendDirectImeBackspaces,
    dispatchDirectImeText,
  };

  const flushDirectImeProxy = useCallback((
    el: HTMLTextAreaElement,
    options?: { nativeIsComposing?: boolean; inputType?: string; forceImmediateBulkDelete?: boolean },
  ) => {
    const delta = computeDirectImeDelta({
      prevCommitted: directImeCommittedTextRef.current,
      rawValue: el.value,
      sentinel: DIRECT_IME_SENTINEL,
    });
    const action = decideDirectImeFlushAction({
      inputBlocked: Boolean(inputBlocked),
      inputDockExpanded,
      isComposingRef: directImeComposingRef.current,
      nativeIsComposing: Boolean(options?.nativeIsComposing),
      inputType: options?.inputType ?? '',
      deltaKind: delta.kind,
      deleteCount: delta.deleteCount,
      insertTextLength: delta.insertText.length,
      forceImmediateBulkDelete: Boolean(options?.forceImmediateBulkDelete),
    });
    const syncCommittedValue = () => {
      directImeCommittedTextRef.current = delta.nextCommitted;
      if (delta.needsSentinelRestore) {
        setDirectImeProxyValueWithCaret(el, delta.nextCommitted);
      }
    };
    const ingestProxyDelta = () => {
      if (delta.deleteCount === 0 && delta.insertText.length > 0 && shouldSuppressDirectImeDuplicateCommit({
        text: delta.insertText,
        deleteCount: 0,
        source: 'proxy',
        nowMs: Date.now(),
        lastCommit: lastDirectImeCommitRef.current,
      })) {
        syncCommittedValue();
        return;
      }
      const textKind = classifyHarmonyImeText(delta.insertText);
      const hasTrailingEnter = textKind === 'enter-only' || textKind === 'text-with-trailing-enter';
      const sanitizedInsert = hasTrailingEnter ? delta.insertText.replace(/[\r\n]+$/, '') : delta.insertText;
      if (delta.deleteCount === 0 && sanitizedInsert.length > 0) {
        lastDirectImeCommitRef.current = { text: sanitizedInsert, atMs: Date.now(), source: 'proxy' };
      }
      directImeStabilizerRef.current?.ingestEdit({
        deleteCount: delta.deleteCount,
        insertText: delta.insertText,
        hasTrailingEnter,
        source: 'proxy',
      });
      if (!hasTrailingEnter) {
        syncCommittedValue();
      }
    };
    const flushHandlers: Record<DirectImeFlushAction, () => void> = {
      'reset-only': () => {
        directImeStabilizerRef.current?.resetAll(false);
        resetDirectImeShadowBuffer(el);
      },
      'defer-composing': () => undefined,
      noop: () => {
        if (delta.needsSentinelRestore) {
          setDirectImeProxyValueWithCaret(el, directImeCommittedTextRef.current);
        }
      },
      'send-backspace-and-reset': () => {
        directImeStabilizerRef.current?.ingestEdit({
          deleteCount: 1,
          insertText: '',
          hasTrailingEnter: false,
          source: 'proxy',
        });
        resetDirectImeShadowBuffer(el);
      },
      'coalesce-bulk-delete': ingestProxyDelta,
      'dispatch-delta': ingestProxyDelta,
    };
    flushHandlers[action]();
  }, [inputBlocked, inputDockExpanded, resetDirectImeShadowBuffer]);

  const triggerInputCornerToggle = () => {
const action = decideRemoteWindowInputTriggerAction({
      inputOpen: inputDockExpanded,
      directImeInput: directImeInputRef.current,
      imeOpen,
    });
if ((action === 'open-composer')) directImeProxyRef.current?.blur();
if ((onToggleCorner)) {
  focusComposerRemoteTriggeredRef.current = false;
  focusComposerOnOpen.current = action === 'open-composer';
  // Commit before the trusted tap returns. onRequestKeyboard targets
  // the terminal's direct IME anchor and would steal composer focus.
  flushSync(() => {
    onToggleCorner('input');
    setPcKeyboardOpen(false);
  });
  // Standalone hosts also use this notification to publish the input context.
  if ((!workspace && composerRef.current === document.activeElement)) { onRequestKeyboard('composer'); }
  return;
}
toggleInputDock();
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
  useEffect(() => remoteWindowQuickInputCommandChannel.subscribe((cmd) => {
const h = quickInputHandlersRef.current;
if ((cmd.sessionId && h.activeSessionId && cmd.sessionId !== h.activeSessionId)) return undefined;
if ((cmd.streamId && h.streamId && cmd.streamId !== h.streamId)) return undefined;
if ((cmd.kind === 'toggle-input')) h.triggerInputCornerToggle(); else if ((cmd.kind === 'toggle-pc-keyboard')) h.triggerPcKeyboardToggle(); else if ((cmd.kind === 'pick-image')) {
  if ((h.hasImagePaste && !h.inputBlocked)) { h.triggerImagePicker(); }
  } else if ((cmd.kind === 'pick-file')) if ((h.hasFileAttach && !h.inputBlocked)) { h.triggerFilePicker(); }
}), []);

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
  const showBottomQuickStrip = decideBottomQuickStripVisibility({
    suppressCornerTriggers: Boolean(suppressCornerTriggers),
    pcKeyboardOpen,
    hasOpenCorner: openCorner != null,
    showInputCard,
    hasStripContent:
      Boolean(onStageRelayout)
      || browserNavShortcuts.length > 0
      || visibleQuickTransfers.length > 0
      || (Boolean(sendInput) && (hostClipboardShortcuts.length > 0 || quickPhraseActions.length > 0)),
  });
  const quickStripItemCount =
    (onStageRelayout ? 1 : 0)
    + (sendInput ? browserNavShortcuts.length : 0)
    + visibleQuickTransfers.length
    + (sendInput ? hostClipboardShortcuts.length : 0)
    + (sendInput ? quickPhraseActions.length : 0);
  const quickStripLayout = decideBottomQuickStripLayout({
    stageWidthPx,
    stageHeightPx,
    bottomBlankPx: imeOpen ? 0 : bottomBlankPx,
    itemCount: quickStripItemCount,
    landscapeFloating,
    hasSideRails: leftRailInsetPx > 0 || rightRailInsetPx > 0,
  });
  const quickStripOrder = decideBottomQuickStripOrder({ imeOpen });
  const isNarrowFoldedPortrait = stageWidthPx > 0 && stageWidthPx < 430;
  const cornerPillReservePx = isNarrowFoldedPortrait ? 70 : 82;
  const cornerPillMinWidthPx = isNarrowFoldedPortrait ? 44 : 48;
  const cornerPillPadding = isNarrowFoldedPortrait ? '0 9px' : '0 12px';
  const quickStripPrimaryNodes: ReactNode[] = showBottomQuickStrip ? [
    ...(onStageRelayout ? [(
      <button
        key="stage-relayout"
        type="button"
        data-testid="remote-window-quick-strip-stage-relayout"
        aria-label="一键排版"
        title="一键排版远端桌面窗口（按比例对齐位置与尺寸）"
        onClick={triggerStageRelayout}
        style={{
          minHeight: 32,
          padding: quickStripLayout.buttonPadding,
          borderRadius: 8,
          fontSize: 12,
          fontWeight: 650,
          whiteSpace: 'nowrap',
          border: '1px solid var(--zterm-panel-border)',
          background: relayoutFeedback ? 'var(--zterm-panel-active)' : 'transparent',
          color: relayoutFeedback ? 'var(--zterm-panel-active-text, var(--zterm-panel-text))' : 'var(--zterm-panel-text)',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          flexShrink: 0,
          cursor: 'pointer',
        }}
      >
        <RemoteWindowIcon name="grid" size={13} />
        <span>{relayoutFeedback ? '已排版' : '一键排版'}</span>
      </button>
    )] : []),
    ...(sendInput ? browserNavShortcuts.map((item) => (
      <button
        key={`browser-${item.actionId}`}
        type="button"
        data-testid={`remote-window-quick-browser-${item.actionId}`}
        aria-label={item.label}
        title={item.title}
        onClick={() => (!activeSessionId || !streamId) ? undefined : (() => {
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
})()}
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
    )) : []),
    ...visibleQuickTransfers.map((item) => (
      <button
        key={`transfer-${item.id}`}
        type="button"
        data-testid={`remote-window-quick-strip-${item.id}`}
        aria-label={item.ariaLabel}
        title={item.title}
        onClick={() => {
          if ((item.commandKind === 'pick-image')) { triggerImagePicker(); } else { triggerFilePicker(); }
        }}
        style={{
          minHeight: 30,
          padding: quickStripLayout.buttonPadding,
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
    )),
    ...(sendInput ? hostClipboardShortcuts.map((item) => (
      <button
        key={`clipboard-${item.actionId}`}
        type="button"
        data-testid={`remote-window-quick-clipboard-${item.actionId}`}
        aria-label={item.label}
        title={item.title}
        onClick={() => (!activeSessionId || !streamId) ? undefined : (() => {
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
})()}
        style={{
          minHeight: 30,
          padding: quickStripLayout.buttonPadding,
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
    )) : []),
  ] : [];
  const quickStripUserNodes: ReactNode[] = showBottomQuickStrip && sendInput ? quickPhraseActions.map((action) => (
    <button
      key={`phrase-${action.id}`}
      type="button"
      data-testid={`remote-window-quick-phrase-${action.id}`}
      onClick={() => {
const keyInput = action.keyInput;
const dispatchKey = () => (!activeSessionId || !streamId || !keyInput) ? undefined : (() => {
sendInput(activeSessionId, {
            streamId,
            targetId: activeTarget.streamTargetId,
            event: {
              kind: 'key',
              phase: 'down',
              key: keyInput.key,
              code: keyInput.code,
              ctrlKey: Boolean(keyInput.ctrlKey),
              shiftKey: Boolean(keyInput.shiftKey),
              altKey: Boolean(keyInput.altKey),
              metaKey: Boolean(keyInput.metaKey),
            },
          });
sendInput(activeSessionId, {
            streamId,
            targetId: activeTarget.streamTargetId,
            event: {
              kind: 'key',
              phase: 'up',
              key: keyInput.key,
              code: keyInput.code,
              ctrlKey: Boolean(keyInput.ctrlKey),
              shiftKey: Boolean(keyInput.shiftKey),
              altKey: Boolean(keyInput.altKey),
              metaKey: Boolean(keyInput.metaKey),
            },
          });
})();
const dispatchPhrase = () => {
const sequence = action.sequence ?? '';
if ((!sequence)) return undefined;
{
  const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(sequence);
    if ((text)) dispatchRemoteWindowStandaloneText({
    activeSessionId,
    streamId,
    targetId: activeTarget.streamTargetId,
    text,
    sendInput,
  });
    if ((hasTrailingEnter)) dispatchRemoteWindowStandaloneEnter({
    activeSessionId,
    streamId,
    targetId: activeTarget.streamTargetId,
    sendInput,
  });
}
};
return keyInput ? dispatchKey() : dispatchPhrase();
}}
      style={{
        minHeight: 30,
        padding: quickStripLayout.buttonPadding,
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
      {action.label}
    </button>
  )) : [];
  const quickStripScrollTrackStyle = {
    display: 'flex',
    flexDirection: 'row' as const,
    alignItems: 'center',
    justifyContent: 'flex-start',
    flex: 1,
    minWidth: 0,
    gap: 5,
    overflowX: 'auto' as const,
    overflowY: 'hidden' as const,
    overscrollBehaviorX: 'contain' as const,
    touchAction: 'pan-x' as const,
    scrollbarWidth: 'none' as const,
  };
  const quickStripAddButton = sendInput ? (
    <button
      type="button"
      data-testid="remote-window-quick-strip-add"
      aria-label="添加快捷短语或组合键"
      title="添加自定义短语或组合键"
      onClick={() => {
        setQuickStripEditorMode('form');
        setQuickStripEditorOpen(true);
      }}
      style={{
        minWidth: 30,
        minHeight: 30,
        height: 30,
        padding: '0 8px',
        borderRadius: 8,
        fontSize: 15,
        fontWeight: 600,
        lineHeight: 1,
        border: '1px solid var(--zterm-panel-border)',
        background: 'var(--zterm-panel-active)',
        color: 'var(--zterm-panel-text)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        cursor: 'pointer',
      }}
    >
      +
    </button>
  ) : null;

  const windowButtons = quickSlots.map((slot) => {
const target = slot.targets[0];
if ((!target)) return null;
{
  const selected = slot.targets.some((item) => item.streamTargetId === activeTarget.streamTargetId);
  return (
        <button key={slot.groupId} type="button" className="stream-action stream-window"
          data-testid={`remote-window-quickbar-slot-${target.streamTargetId}`}
          aria-pressed={selected} title={slot.displayTitle}
          onClick={() => { if ((!selected)) { onSelectTarget(target); } }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {slot.favorite ? <RemoteWindowIcon name="star-filled" size={12} /> : null}
            <span>{slot.displayTitle}</span>
          </span>
        </button>
      );
}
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
          flushDirectImeProxy(event.currentTarget, { nativeIsComposing: false, inputType: 'compositionend' });
        }}
        onBlur={(event) => {
          directImeComposingRef.current = false;
          directImeStabilizerRef.current?.resetAll(!inputBlocked);
          resetDirectImeShadowBuffer(event.currentTarget);
        }}
        onChange={(event) => {
          const ne = event.nativeEvent as InputEvent | undefined;
          flushDirectImeProxy(event.currentTarget, {
            nativeIsComposing: Boolean(ne?.isComposing),
            inputType: typeof ne?.inputType === 'string' ? ne.inputType : '',
          });
        }}
        onKeyDown={(event) => (directImeComposingRef.current || inputBlocked) ? undefined : (() => {
if ((event.key === 'Enter' && !event.shiftKey)) {
  event.preventDefault();
  directImeStabilizerRef.current?.flushNow(true);
  resetDirectImeShadowBuffer(event.currentTarget);
} else if ((event.key === 'Backspace')) {
  event.preventDefault();
  directImeStabilizerRef.current?.ingestEdit({
    deleteCount: 1,
    insertText: '',
    hasTrailingEnter: false,
    source: 'proxy',
  });
  const nextCommitted = dropLastCodePoint(directImeCommittedTextRef.current);
  directImeCommittedTextRef.current = nextCommitted;
  setDirectImeProxyValueWithCaret(event.currentTarget, nextCommitted);
  }
})()}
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
                    if ((files.length > 0)) void runSequentialPickedTransfers(files, handleTrackedImagePaste);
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
                    if ((files.length > 0)) void runSequentialPickedTransfers(files, handleTrackedFileSend);
        }}
      />
      {!inputDockExpanded && (dialogUploadPreviews.length > 0 || dialogTransferStatus) ? (
        <div
          data-testid="remote-window-floating-transfer-status"
          data-no-drag="true"
          style={{
            position: 'absolute',
            zIndex: 113,
            pointerEvents: 'auto',
            right: layout.dockHorizontalInsetPx + rightRailInsetPx,
            bottom: (openCorner !== undefined ? layout.inputPillBottom : layout.inputDockBottom) + layout.imeLift + (suppressCornerTriggers ? 0 : 54),
            maxWidth: `min(340px, calc(100% - ${layout.dockHorizontalInsetPx * 2 + leftRailInsetPx + rightRailInsetPx}px))`,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '6px 10px',
            borderRadius: 8,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            border: '1px solid var(--zterm-panel-border)',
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
                                            if ((item.url)) {
                      try { URL.revokeObjectURL(item.url); } catch { /* ignore */ }
                      }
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
          --rw-key-height: 34px;
          --rw-key-inset: 10px;
          --rw-key-min: 40px;
          --rw-key-font: 13px;
          display: flex !important;
          flex-direction: column !important;
          gap: 10px !important;
          width: 100%;
          max-width: 100%;
          position: static !important;
          background: transparent !important;
          border: 0 !important;
          padding: 0 !important;
        }
        .rw-tool-card [data-testid="remote-window-quickbar"] button {
          border-radius: 8px !important;
          min-height: 34px !important;
          height: 34px !important;
          min-width: 40px;
          width: auto;
          padding: 0 10px !important;
          font-size: 13px !important;
          font-weight: 600 !important;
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
          width: auto !important;
          min-width: 0 !important;
          height: 32px !important;
          min-height: 32px !important;
          border-radius: 8px !important;
          padding: 0 10px !important;
          font-size: 13px !important;
          font-weight: 600 !important;
          white-space: nowrap;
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
        onClick={() => (suppressQuickBarPillClickRef.current) ? undefined : (onToggleCorner) ? (() => {
            onToggleCorner('tools');
            return;
          })() : (() => {
if ((!landscapeFloating && inputDockExpanded)) {
  setInputDockExpanded(false);
    if ((quickBarExpanded)) return;
}
onToggleQuickBar();
})()}
        style={{
          ...pillBaseStyle,
          minWidth: cornerPillMinWidthPx,
          minHeight: 48,
          height: 48,
          left: layout.horizontalInsetPx,
          padding: cornerPillPadding,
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
      {!inputDockExpanded && (directImePreview.text.length > 0 || directImePreview.pendingDeletes > 0) ? (
        <div
          data-testid="remote-window-direct-ime-staging-preview"
          data-no-drag="true"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.stopPropagation()}
          style={{
            position: 'absolute',
            zIndex: 113,
            pointerEvents: 'auto',
            left: layout.dockHorizontalInsetPx + leftRailInsetPx,
            right: layout.dockHorizontalInsetPx + rightRailInsetPx,
            bottom: layout.shortcutPillBottom + (showBottomQuickStrip ? (quickStripLayout.rows === 2 ? 84 : 46) : 54),
            transform: imeOpen ? `translate3d(0, -${layout.imeLift}px, 0)` : undefined,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            minHeight: 38,
            padding: '4px 8px',
            borderRadius: 8,
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-surface)',
            color: 'var(--zterm-panel-text)',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.72, whiteSpace: 'nowrap', flexShrink: 0 }}>
            待上屏
          </span>
          <span
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 13,
              lineHeight: 1.35,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {directImePreview.text || `待回删 ${directImePreview.pendingDeletes} 字`}
          </span>
          <button
            type="button"
            data-testid="remote-window-direct-ime-flush-now"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => directImePreview.flushNow?.()}
            style={{
              minHeight: 30,
              padding: '0 10px',
              borderRadius: 6,
              border: '1px solid var(--zterm-panel-border)',
              background: 'var(--zterm-panel-active)',
              color: 'var(--zterm-panel-text)',
              fontSize: 12,
              fontWeight: 600,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              cursor: 'pointer',
            }}
          >
            上屏
          </button>
          <button
            type="button"
            data-testid="remote-window-direct-ime-clear-staged"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => directImePreview.clearPending?.()}
            style={{
              minHeight: 30,
              padding: '0 10px',
              borderRadius: 6,
              border: '1px solid var(--zterm-panel-border)',
              background: 'transparent',
              color: 'var(--zterm-panel-text)',
              fontSize: 12,
              fontWeight: 600,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              cursor: 'pointer',
            }}
          >
            清空
          </button>
        </div>
      ) : null}
      {showBottomQuickStrip ? (
        <div
          data-testid="remote-window-bottom-quick-phrases"
          data-quick-strip-rows={String(quickStripLayout.rows)}
          data-quick-strip-order={quickStripOrder}
          data-no-drag="true"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            zIndex: 112,
            pointerEvents: 'auto',
            left: layout.horizontalInsetPx + cornerPillReservePx + leftRailInsetPx,
            right: layout.horizontalInsetPx + cornerPillReservePx + rightRailInsetPx,
            bottom: layout.shortcutPillBottom + quickStripLayout.bottomOffsetPx,
            transform: imeOpen ? `translate3d(0, -${layout.imeLift}px, 0)` : undefined,
            height: quickStripLayout.rows === 2 ? 'auto' : 38,
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: quickStripLayout.rows === 2 ? 'column' : 'row',
            alignItems: quickStripLayout.rows === 2 ? 'stretch' : 'center',
            gap: quickStripLayout.rows === 2 ? quickStripLayout.rowGapPx : 6,
            padding: quickStripLayout.containerPadding,
            borderRadius: 10,
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-surface)',
            overflow: 'hidden',
          }}
        >
          {quickStripLayout.rows === 2 ? (
            <>
              <div
                data-testid="remote-window-bottom-quick-phrases-row-1"
                style={quickStripScrollTrackStyle}
              >
                {quickStripPrimaryNodes}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                <div
                  data-testid="remote-window-bottom-quick-phrases-row-2"
                  style={quickStripScrollTrackStyle}
                >
                  {quickStripUserNodes}
                </div>
                {quickStripAddButton ? (
                  <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0, paddingLeft: 5, borderLeft: '1px solid var(--zterm-panel-border)' }}>
                    {quickStripAddButton}
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <>
              <div style={quickStripScrollTrackStyle}>
                {quickStripOrder === 'user-first' ? (
                  <>
                    {quickStripUserNodes}
                    {quickStripPrimaryNodes}
                  </>
                ) : (
                  <>
                    {quickStripPrimaryNodes}
                    {quickStripUserNodes}
                  </>
                )}
              </div>
              {quickStripAddButton ? (
                <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0, paddingLeft: 5, borderLeft: '1px solid var(--zterm-panel-border)' }}>
                  {quickStripAddButton}
                </div>
              ) : null}
            </>
          )}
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
          pointerEvents: 'auto',
          right: layout.horizontalInsetPx,
          bottom: layout.inputPillBottom + layout.imeLift,
          minWidth: cornerPillMinWidthPx,
          height: 48,
          minHeight: 48,
          padding: cornerPillPadding,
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
                        if (((e.target as HTMLElement | null)?.closest?.('[data-testid="remote-window-quickbar-image"],[data-testid="remote-window-quickbar-clipboard"],[data-testid="remote-window-quickbar-file"],[data-testid="remote-window-quickbar-send-file"]'))) suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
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
          <div
            ref={toolsCardDrag.panelRef}
            className={openCorner === 'tools' ? 'rw-tool-card' : undefined}
            data-testid={openCorner === 'tools' ? 'remote-window-corner-panel-tools' : undefined}
            onPointerDown={openCorner === 'tools' ? toolsCardDrag.bodyDragProps.onPointerDown : undefined}
            onClickCapture={openCorner === 'tools' ? toolsCardDrag.bodyDragProps.onClickCapture : undefined}
            style={{ pointerEvents: 'auto', display: 'flex', flexDirection: 'column', gap: openCorner === 'tools' ? 10 : 6, minWidth: 0,
              minHeight: 0, overflow: openCorner === 'tools' ? 'hidden' : undefined,
              padding: openCorner === 'tools' ? 12 : 0, border: openCorner === 'tools' ? '1px solid var(--zterm-panel-border)' : 'none',
              borderRadius: 10, background: openCorner === 'tools' ? 'var(--zterm-panel-bg)' : 'transparent',
              color: 'var(--zterm-panel-text)', boxSizing: 'border-box',
              ...(openCorner === 'tools' ? toolsCardDrag.panelStyle : undefined) }}>
            {openCorner === 'tools' ? (
              <div
                onPointerDown={toolsCardDrag.headerDragProps.onPointerDown}
                onDoubleClick={toolsCardDrag.headerDragProps.onDoubleClick}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  paddingBottom: 6,
                  borderBottom: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)',
                  ...toolsCardDrag.headerDragProps.style,
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: 'var(--zterm-panel-text)' }}>
                  <RemoteWindowIcon name="keyboard" size={15} />
                  <span>快捷工具</span>
                </span>
                <button
                  type="button"
                  data-testid="remote-window-tools-collapse-bar"
                  aria-label="工具"
                  aria-expanded="true"
                  className="stream-action"
                  onClick={() => onToggleCorner?.('tools')}
                  style={{ minHeight: 30, padding: '0 10px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                >
                  − 收起
                </button>
              </div>
            ) : null}
            <div data-testid={openCorner === 'tools' ? 'remote-window-tools-scroll' : undefined}
              style={openCorner === 'tools'
                ? { minHeight: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', display: 'flex', flexDirection: 'column', gap: 10 }
                : { display: 'contents' }}>
            {openCorner === 'tools' ? (
              <div data-testid="remote-window-tool-action-strip" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0, width: '100%' }}>
                <div
                  data-testid="remote-window-tool-primary-grid"
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 6,
                    width: '100%',
                    paddingBottom: 8,
                    borderBottom: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)',
                  }}
                >
                    <button type="button" aria-label="截屏远程窗口" aria-busy={screenshotBusy} data-no-drag="true" disabled={screenshotBusy} onClick={onScreenshot}
                      style={{ ...pillBaseStyle, position: 'static', minHeight: 32, height: 32, borderRadius: 8, padding: '0 10px', fontSize: 13, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, cursor: screenshotBusy ? 'wait' : 'pointer' }}>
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
                        minHeight: 32,
                        height: 32,
                        borderRadius: 8,
                        padding: '0 10px',
                        fontSize: 13,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        cursor: 'pointer',
                        ...(transferHubOpen ? {
                          background: 'var(--zterm-panel-active)',
                          color: 'var(--zterm-panel-active-text)',
                          borderColor: 'var(--zterm-panel-border)',
                        } : {}),
                      }}
                    >
                      <RemoteWindowIcon name="file-hub" size={15} /> 中转站{stagedHubItems.length > 0 ? `(${stagedHubItems.length})` : ''}
                    </button>
                    <button
                      type="button"
                      aria-label="打开中转站文件列表"
                      data-testid="remote-window-tools-file-hub-list-btn"
                      data-no-drag="true"
                      onClick={() => {
                        setTransferHubOpen(false);
                        if (openCorner === 'tools') onToggleCorner?.('tools');
                        openFileHubSignalChannel.publish(undefined);
                      }}
                      style={{
                        ...pillBaseStyle,
                        position: 'static',
                        minHeight: 32,
                        height: 32,
                        borderRadius: 8,
                        padding: '0 10px',
                        fontSize: 13,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        cursor: 'pointer',
                      }}
                    >
                      <RemoteWindowIcon name="file-hub" size={15} /> 文件列表
                    </button>
                    {decideFourCornerToolSurface({
                      workspace: Boolean(workspace),
                      hasTopNetworkHud: Boolean(workspace),
                      hasTopFloatingToggle: Boolean(workspace),
                    }).showToolsSettingsButton ? (
                      <button type="button" aria-label="更多远程窗口控制" data-testid="remote-window-more-toggle" data-no-drag="true"
                        aria-expanded={moreOpen} onClick={onToggleMore}
                        style={{ ...pillBaseStyle, position: 'static', minHeight: 32, height: 32, borderRadius: 8, padding: '0 10px', fontSize: 13, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, cursor: 'pointer' }}>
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
                          if ((next)) { summonDirectImeOnly(); }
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
                            background: 'var(--zterm-panel-active)',
                            color: 'var(--zterm-panel-active-text)',
                            borderColor: 'var(--zterm-panel-border)',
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
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>窗口</span>
                      {windowButtons}
                    </div>
                  ) : null}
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
                  borderRadius: 8,
                  background: 'var(--zterm-panel-bg)',
                  border: '1px solid var(--zterm-panel-border)',
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>窗口</span>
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
                  if ((found)) { void dispatchHubItem(found); }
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
                                        if ((it.previewUrl)) {
                    try { URL.revokeObjectURL(it.previewUrl); } catch { /* ignore */ }
                    }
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
          ref={(node) => {
            inputDockRef.current = node;
            inputCardDrag.panelRef(node);
          }}
          data-no-drag="true"
          data-testid="remote-window-input-fav-dock"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (showInputCard) inputCardDrag.bodyDragProps.onPointerDown(e);
          }}
          onClickCapture={showInputCard ? inputCardDrag.bodyDragProps.onClickCapture : undefined}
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
            pointerEvents: 'auto',
            padding: '12px',
            borderRadius: 10,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            border: '1px solid var(--zterm-panel-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            ...(showInputCard ? inputCardDrag.panelStyle : undefined),
          }}
        >
          <div
            onPointerDown={showInputCard ? inputCardDrag.headerDragProps.onPointerDown : undefined}
            onDoubleClick={showInputCard ? inputCardDrag.headerDragProps.onDoubleClick : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingBottom: 6,
              borderBottom: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)',
              ...(showInputCard ? inputCardDrag.headerDragProps.style : undefined),
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--zterm-panel-text)' }}>输入与发送</span>
              {directImeInput ? (
                <span style={{ fontSize: 11, fontWeight: 600, padding: '1px 6px', borderRadius: 999, background: 'color-mix(in srgb, var(--zterm-settings-accent) 18%, transparent)', color: 'var(--zterm-settings-accent)' }}>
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
            <summary style={{ fontSize: 11, fontWeight: 600, color: 'var(--zterm-panel-muted)', cursor: 'pointer', listStylePosition: 'inside' }}>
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
                      <span style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}>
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
              onBlur={() => { composerComposingRef.current = false; }}
              onFocus={event => {
                void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
                                if ((!isFocusingComposer && typeof keyboardBridge()?.show === 'function')) focusComposer(event.currentTarget);
              }}
              onChange={(e) => {
                setInputDockDraft(e.target.value);
                const el = e.currentTarget;
                el.style.height = 'auto';
                el.style.height = `${Math.min(168, Math.max(62, el.scrollHeight))}px`;
              }}
              onKeyDown={(e) => {
                                if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composerComposingRef.current)) {
                e.preventDefault();
                handleComposerEnterSubmit(false);
                }
              }}
              placeholder="输入文本发送到远端（自动换行）..."
              style={{
                width: '100%',
                minWidth: 0,
                minHeight: 62,
                maxHeight: 168,
                borderRadius: 8,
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
                                    if ((next)) summonDirectImeOnly();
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
                  if ((el)) { el.style.height = '62px'; }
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
if ((!plan.shouldDispatch || !activeSessionId || !streamId || !sendInput)) return undefined;
{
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
    if ((plan.resetStickyMods)) setPcMods({ ctrl: false, shift: false, alt: false, meta: false });
}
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
            storedShortcuts={allStoredShortcuts}
            onTogglePinToPanel={(card) => {
              writeStoredRemoteWindowShortcutActions(
                togglePcShortcutCardInCatalog(allStoredShortcuts, card),
              );
            }}
            onDispatchCustomShortcut={(action: RemoteWindowShortcutAction) => {
              const dispatchKey = () => (!action.keyInput) ? undefined : safeDispatchPcKey(action.keyInput.key, action.keyInput.code, {
                ctrl: action.keyInput.ctrlKey,
                shift: action.keyInput.shiftKey,
                alt: action.keyInput.altKey,
                meta: action.keyInput.metaKey,
              });
              const dispatchPhrase = () => {
                const sequence = action.sequence ?? '';
                if ((!sequence || !activeSessionId || !streamId || !sendInput)) return undefined;
                const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(sequence);
                if ((text)) dispatchRemoteWindowStandaloneText({ activeSessionId, streamId, targetId: activeTarget.streamTargetId, text, sendInput });
                if ((hasTrailingEnter)) dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId: activeTarget.streamTargetId, sendInput });
              };
              return action.keyInput ? dispatchKey() : dispatchPhrase();
            }}
            onOpenShortcutManager={() => {
              setQuickStripEditorMode('list');
              setQuickStripEditorOpen(true);
            }}
          />
        );
      })() : null}
      <RemoteWindowShortcutEditorOverlay
        open={quickStripEditorOpen}
        initialMode={quickStripEditorMode}
        actions={allStoredShortcuts}
        onChange={writeStoredRemoteWindowShortcutActions}
        onReset={() => writeStoredRemoteWindowShortcutActions(createDefaultRemoteWindowShortcutActions())}
        onClose={() => setQuickStripEditorOpen(false)}
        overlayBottomInsetStyle={`${Math.max(12, layout.shortcutPillBottom)}px`}
        overlaySheetHeightStyle="min(72vh, 520px)"
      />
    </>
  );
}

export { OFFLINE_INPUT_DISPATCH_RULES };
