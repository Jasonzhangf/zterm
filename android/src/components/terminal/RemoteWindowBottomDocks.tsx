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
import {
  openFileHubSignalChannel,
  registerActiveRemoteWindowDropTarget,
  remoteWindowDirectDropChannel,
} from '../../lib/harmony-drop-bridge';
import type { RemoteWindowInputEventPayload, RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { RemoteWindowBitrateTier } from '../../lib/remote-window-video-quality';
import type { RemoteWindowVideoRouteMode } from './remote-window-network-route-policy';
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
  PC_KEYBOARD_LAYOUT_TABLE,
  PC_VIEWS,
  decideRemoteWindowComposerIme,
  decideRemoteWindowComposerEnterAction,
  isMobileImeEnterBeforeInput,
  classifyHarmonyImeText,
  decideHarmonyImeRoute,
  decideRemoteWindowDockOcclusionPlan,
  decideRemoteWindowDraftAckSettle,
  decideRemoteWindowPcKeyDispatch,
  buildPcShortcutCards,
  resolvePcModifierLabel,
  stepPcKeyboardView,
  type PcKeyboardModifiers,
  type PcKeyboardView,
} from './remote-window-bottom-docks-policy';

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

function showKeyboard() {
  const bridge = keyboardBridge();
  if (bridge?.show) bridge.show();
  else void Keyboard.show().catch(() => undefined);
}

function hideKeyboard() {
  const bridge = keyboardBridge();
  if (bridge?.hide) bridge.hide();
  else void Keyboard.hide().catch(() => undefined);
}

let isFocusingComposer = false;

function focusComposer(editor: HTMLTextAreaElement, options?: { remoteTriggered?: boolean }) {
  const bridge = keyboardBridge();
  const action = decideRemoteWindowComposerIme({
    readOnly: editor.readOnly,
    hasHarmonyShowBridge: typeof bridge?.show === 'function',
  });
  if (action === 'none') return;
  if (options?.remoteTriggered) {
    void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
  }
  isFocusingComposer = true;
  try {
    editor.focus({ preventScroll: true });
  } finally {
    isFocusingComposer = false;
  }
  if (document.activeElement !== editor) return;
  if (action === 'arkweb') {
    if (options?.remoteTriggered && bridge?.showRemoteIme) bridge.showRemoteIme();
    else bridge!.show();
    return;
  }
  void Keyboard.show().catch(() => undefined);
  if (options?.remoteTriggered && typeof window !== 'undefined') {
    window.setTimeout(() => {
      if (document.activeElement === editor) {
        void Keyboard.show().catch(() => undefined);
      }
    }, 60);
  }
}

export interface RemoteWindowBottomDocksProps {
  workspace?: boolean;
  inputBlocked?: boolean;
  suppressCornerTriggers?: boolean;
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
  bitrateTier?: RemoteWindowBitrateTier;
  onBitrateTierChange?: (next: RemoteWindowBitrateTier) => void;
  videoRouteMode?: RemoteWindowVideoRouteMode;
  onVideoRouteModeChange?: (next: RemoteWindowVideoRouteMode) => void;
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

export function RemoteWindowBottomDocks({
  workspace = false,
  inputBlocked = false,
  suppressCornerTriggers = false,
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
  bitrateTier,
  onBitrateTierChange,
  videoRouteMode,
  onVideoRouteModeChange,
}: RemoteWindowBottomDocksProps) {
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
    if (!workspace || (inputOwner.current.draftKey === draftKey && inputOwner.current.streamId === streamId)) return;
    inputOwner.current = { draftKey, streamId };
    lastRemoteTextInputFocusNonceRef.current = remoteTextInputFocusNonce;
    lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
  }, [workspace, draftKey, streamId, remoteTextInputFocusNonce, remoteTextInputBlurNonce]);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const composerComposingRef = useRef(false);
  const lastComposerEnterHandledAtRef = useRef(0);
  const focusComposerOnOpen = useRef(false);
  const focusComposerRemoteTriggeredRef = useRef(false);
  directImeInputRef.current = directImeInput;
  const setDirectImeInputPersisted = (next: boolean) => {
    if (!REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.directIme.write(next)) return;
    setDirectImeInput(next);
    remoteWindowDirectImeSignalChannel.publish(next);
  };
  useEffect(() => {
    return remoteWindowDirectImeSignalChannel.subscribe((next) => {
      setDirectImeInput(next);
      if (next) {
        setInputDockExpanded(false);
      } else {
        // Leaving direct-IME mode: release native ImeAnchor focus lock so WebView
        // floating composer textarea can focus and receive typing without focus-stealing loops.
        void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
      }
    });
  }, [setInputDockExpanded]);

  const wasInputDockExpandedRef = useRef(inputDockExpanded);
  const skipNextCloseHideRef = useRef(false);
  const hideKeyboardOnInputCollapse = () => {
    if (inputDockExpanded) skipNextCloseHideRef.current = true;
    hideKeyboard();
  };
  useLayoutEffect(() => {
    const wasExpanded = wasInputDockExpandedRef.current;
    wasInputDockExpandedRef.current = inputDockExpanded;
    if (wasExpanded && !inputDockExpanded) {
      const skip = skipNextCloseHideRef.current;
      skipNextCloseHideRef.current = false;
      if (!skip && !directImeInputRef.current) {
        hideKeyboard();
      }
    }
    if (!inputDockExpanded) {
      return undefined;
    }
    void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
    return () => {
      void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
    };
  }, [inputDockExpanded]);

  useLayoutEffect(() => {
    if (remoteTextInputFocusNonce <= 0 || remoteTextInputFocusNonce === lastRemoteTextInputFocusNonceRef.current) {
      return undefined;
    }
    lastRemoteTextInputFocusNonceRef.current = remoteTextInputFocusNonce;
    if (directImeInputRef.current) {
      setInputDockExpanded(false);
      setPcKeyboardOpen(false);
      onRequestKeyboard();
      const bridge = keyboardBridge();
      if (bridge?.showRemoteIme) bridge.showRemoteIme();
      else showKeyboard();
      return undefined;
    }
    focusComposerOnOpen.current = true;
    focusComposerRemoteTriggeredRef.current = true;
    setPcKeyboardOpen(false);
    setInputDockExpanded(true);
    if (composerRef.current) {
      focusComposerOnOpen.current = false;
      focusComposerRemoteTriggeredRef.current = false;
      focusComposer(composerRef.current, { remoteTriggered: true });
    }
  }, [onRequestKeyboard, remoteTextInputFocusNonce, setInputDockExpanded]);

  // ArkWeb needs the actual editor focused at commit. Upload previews also
  // expand this dock, but must not summon the keyboard.
  useLayoutEffect(() => {
    if (!focusComposerOnOpen.current || !composerRef.current) return;
    const remoteTriggered = focusComposerRemoteTriggeredRef.current;
    focusComposerOnOpen.current = false;
    focusComposerRemoteTriggeredRef.current = false;
    focusComposer(composerRef.current, { remoteTriggered });
  }, [inputDockExpanded, openCorner, remoteTextInputFocusNonce]);

  useLayoutEffect(() => {
    if (remoteTextInputBlurNonce <= 0 || remoteTextInputBlurNonce === lastRemoteTextInputBlurNonceRef.current) {
      return undefined;
    }
    lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
    focusComposerOnOpen.current = false;
    focusComposerRemoteTriggeredRef.current = false;
    // ArkWeb must still have an attached editor when hideTextInput is issued.
    hideKeyboardOnInputCollapse();
    setInputDockExpanded(false);
    setPcKeyboardOpen(false);
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      active.blur();
    } else {
      const el = composerRef.current;
      if (el && active === el) {
        el.blur();
      }
    }
    void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
    if (directImeInputRef.current) {
      void ImeAnchor?.hide?.()?.catch?.(() => undefined);
    }
    return undefined;
  }, [remoteTextInputBlurNonce, setInputDockExpanded]);
  const [pcKeyboardOpen, setPcKeyboardOpen] = useState(false);
  const [pcKeyboardView, setPcKeyboardView] = useState<PcKeyboardView>('main');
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
    if (!draftKey) {
      setStandaloneDraft(text);
      return;
    }
    setDrafts(previous => {
      const next = new Map(previous);
      if (text) {
        next.delete(draftKey);
        next.set(draftKey, text);
      } else {
        next.delete(draftKey);
      }
      REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.workspaceDrafts.write(Object.fromEntries(next));
      return next;
    });
  }, [draftKey]);
  const inputDockDraftRef = useRef(inputDockDraft);
  inputDockDraftRef.current = inputDockDraft;
  useEffect(() => {
    if (!workspace) REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.write(inputDockDraft);
  }, [workspace, inputDockDraft]);
  const pendingDraftSendRef = useRef<{
    text: string;
    sequence: string;
    targetId: string;
    attempts: number;
    retryTimerId: number | null;
  } | null>(null);
  const queuedOfflineSendRef = useRef<{
    draftKey: string | null;
    text: string;
    sequence: string;
    targetId: string;
  } | null>(null);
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
  const showQuickBar = openCorner !== undefined
    ? openCorner === 'tools' && (landscapeFloating || !inputDockExpanded)
    : quickBarExpanded && (landscapeFloating || !inputDockExpanded);
  const inputDockRef = useRef<HTMLDivElement | null>(null);
  const pcKeyboardPanelRef = useRef<HTMLDivElement | null>(null);
  const pcSwipeRef = useRef<{ startX: number; startY: number; handled: boolean } | null>(null);
  const pcSwipeConsumedAtRef = useRef(0);
  const pendingEnterTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => () => {
    if (pendingEnterTimerRef.current !== null) {
      window.clearTimeout(pendingEnterTimerRef.current);
      pendingEnterTimerRef.current = null;
    }
    if (pendingDraftSendRef.current?.retryTimerId != null) {
      window.clearTimeout(pendingDraftSendRef.current.retryTimerId);
      pendingDraftSendRef.current.retryTimerId = null;
    }
    pendingDraftSendRef.current = null;
  }, [draftKey]);

  useLayoutEffect(() => {
    const pending = pendingDraftSendRef.current;
    if (!pending) return;
    if (inputBlocked) {
      if (pending.retryTimerId != null) {
        window.clearTimeout(pending.retryTimerId);
        pending.retryTimerId = null;
      }
      pendingDraftSendRef.current = null;
      queuedOfflineSendRef.current = null;
      return;
    }
    if (!streamId || !sendInput) {
      if (pending.retryTimerId != null) {
        window.clearTimeout(pending.retryTimerId);
        pending.retryTimerId = null;
      }
      queuedOfflineSendRef.current = {
        draftKey,
        text: pending.text,
        sequence: pending.sequence,
        targetId: pending.targetId,
      };
      pendingDraftSendRef.current = null;
      setDialogTransferStatus('连接恢复后自动发送（草稿已保存）');
    }
  }, [draftKey, inputBlocked, streamId, Boolean(sendInput)]);

  const inputDockDraftRefForIme = inputDockDraftRef;
  useEffect(() => {
    if (typeof window === 'undefined' || !keyboardBridge()) {
      return undefined;
    }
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
        if (route === 'ignore') return;
        if (route === 'composer' && editor) {
          const cur = inputDockDraftRefForIme.current;
          const selectionAligned = editor.value === cur;
          const start = selectionAligned ? (editor.selectionStart ?? cur.length) : cur.length;
          const end = selectionAligned ? (editor.selectionEnd ?? start) : start;
          if (textKind === 'enter-only') {
            if (cur.trimEnd()) {
              submitStandaloneTextRef.current();
            } else if (activeSessionId && streamId && sendInput) {
              dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
            }
            return;
          }
          if (textKind === 'text-with-trailing-enter') {
            const body = text.replace(/[\r\n]+$/, '');
            const next = `${cur.slice(0, start)}${body}${cur.slice(end)}`;
            setInputDockDraft(next);
            inputDockDraftRefForIme.current = next;
            if (next.trim()) {
              submitStandaloneTextRef.current();
            }
            return;
          }
          const next = `${cur.slice(0, start)}${text}${cur.slice(end)}`;
          inputDockDraftRefForIme.current = next;
          setInputDockDraft(next);
          return;
        }
        if (!activeSessionId || !streamId || !sendInput) {
          setDialogTransferStatus('输入连接未就绪，消息未发送');
          return;
        }
        if (route === 'direct-enter') {
          dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
          return;
        }
        if (route === 'direct-text-then-enter') {
          const body = text.replace(/[\r\n]+$/, '');
          if (body) {
            const sent = dispatchRemoteWindowStandaloneText({
              activeSessionId,
              streamId,
              targetId,
              text: body,
              sendInput,
            });
            if (!sent) {
              setDialogTransferStatus('发送失败，请检查远端连接');
              return;
            }
          }
          dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
          return;
        }
        const sent = dispatchRemoteWindowStandaloneText({
          activeSessionId,
          streamId,
          targetId,
          text,
          sendInput,
        });
        if (!sent) {
          setDialogTransferStatus('发送失败，请检查远端连接');
        }
      },
      onDelete(length: number) {
        const editor = composerRef.current;
        const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(inputBlocked),
          inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind: 'plain-text',
        });
        if (route === 'ignore') return;
        const count = Math.max(1, Math.min(256, Math.trunc(length) || 1));
        if (route === 'composer' && editor) {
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
        }
        if (!activeSessionId || !streamId || !sendInput) return;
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
      },
      onEnter() {
        const editor = composerRef.current;
        const route = decideHarmonyImeRoute({
          inputBlocked: Boolean(inputBlocked),
          inputDockExpanded,
          hasComposer: Boolean(editor),
          textKind: 'enter-only',
        });
        if (route === 'ignore') return;
        if (route === 'composer' && editor) {
          const cur = inputDockDraftRefForIme.current.trimEnd();
          if (cur) {
            submitStandaloneTextRef.current();
          } else if (activeSessionId && streamId && sendInput) {
            dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
          }
          return;
        }
        if (!activeSessionId || !streamId || !sendInput) {
          setDialogTransferStatus('输入连接未就绪，回车未发送');
          return;
        }
        dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId, sendInput });
      },
    };
    const imeWin = window as HarmonyImeWindow;
    imeWin.ZTermHarmonyIme = handler;
    return () => {
      if (imeWin.ZTermHarmonyIme === handler) {
        delete imeWin.ZTermHarmonyIme;
      }
    };
  }, [activeSessionId, activeTarget.streamTargetId, inputBlocked, inputDockExpanded, sendInput, setInputDockDraft, streamId]);

  // Only clear persisted draft once daemon confirms receipt via remote-window-input-ack.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onInputAck = (detail: { sequence?: string; streamId?: string; targetId?: string }) => {
      const pending = pendingDraftSendRef.current;
      const settlement = decideRemoteWindowDraftAckSettle({
        pending,
        ackSequence: detail?.sequence,
        ackStreamId: detail?.streamId,
        ackTargetId: detail?.targetId,
        workspace,
        activeStreamId: streamId,
        currentDraftText: inputDockDraftRef.current,
      });
      if (settlement.action === 'ignore-unmatched-ack' || !pending) {
        return;
      }
      if (pending.retryTimerId !== null) {
        window.clearTimeout(pending.retryTimerId);
      }
      pendingDraftSendRef.current = null;
      if (settlement.shouldClearDraft) {
        if (!workspace) REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.clear();
        setInputDockDraft('');
      }
      setDialogTransferStatus(null);
      if (settlement.shouldScheduleAutoEnter) {
        if (pendingEnterTimerRef.current !== null) {
          window.clearTimeout(pendingEnterTimerRef.current);
        }
        const ackTargetId = pending.targetId;
        pendingEnterTimerRef.current = window.setTimeout(() => {
          pendingEnterTimerRef.current = null;
          dispatchRemoteWindowStandaloneEnter({ activeSessionId, streamId, targetId: ackTargetId, sendInput });
        }, REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.autoEnterDelayMs);
      }
    };
    return remoteWindowInputAckSignalChannel.subscribe(onInputAck);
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
    if (!inputDockExpanded || typeof ResizeObserver !== 'function' || !inputDockRef.current) return undefined;
    const observer = new ResizeObserver(reportInputHeight);
    observer.observe(inputDockRef.current);
    return () => observer.disconnect();
  }, [inputDockExpanded]);

  useLayoutEffect(() => {
    const report = () => {
      
      const quickH = showQuickBar ? (quickBarDockRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const pcH = pcKeyboardOpen ? (pcKeyboardPanelRef.current?.getBoundingClientRect().height ?? 0) : 0;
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
        pcMeasuredHeightPx: pcH,
      });
      onBottomOcclusionChange?.(plan.occlusionPx);
    };
    report();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(report);
    if (quickBarDockRef.current) observer.observe(quickBarDockRef.current);
    if (pcKeyboardPanelRef.current) observer.observe(pcKeyboardPanelRef.current);
    return () => observer.disconnect();
  }, [landscapeFloating, onBottomOcclusionChange, pcKeyboardOpen, pcKeyboardView, quickBarDockRef, showQuickBar, openCorner, inputDockExpanded, measuredInputDockHeightPx]);

  const layout = resolveRemoteWindowBottomDockLayout({
    imeOpen,
    bottomInsetPx,
    bottomChromeInsetPx,
    quickBarExpanded: showQuickBar,
    inputDockExpanded: inputDockExpanded && !landscapeFloating,
    inputDockMeasuredHeightPx: measuredInputDockHeightPx,
  });
  const { quickSlots, currentAppGroup } = resolveRemoteWindowFavoriteQuickSlots(targets, activeTarget, favoriteApps);

  const dispatchTextWithRetry = useCallback((text: string, targetId: string, sequenceKey: string) => {
    const dispatchedSeq = dispatchRemoteWindowStandaloneText({
      activeSessionId,
      streamId,
      targetId,
      text,
      idempotencyKey: sequenceKey,
      sendInput,
    });
    if (!dispatchedSeq) {
      queuedOfflineSendRef.current = { draftKey, text, sequence: sequenceKey, targetId };
      setDialogTransferStatus('连接恢复后自动发送（草稿已保存）');
      return false;
    }

    queuedOfflineSendRef.current = null;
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
        if (pendingDraftSendRef.current !== record) return;
        if (record.attempts >= MAX_IDEMPOTENT_ATTEMPTS) {
          record.retryTimerId = null;
          setDialogTransferStatus('发送未确认，草稿已保留，可重试');
          return;
        }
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
      }, RETRY_INTERVAL_MS);
    };
    scheduleRetry();
    return true;
  }, [activeSessionId, draftKey, sendInput, streamId]);

  const submitStandaloneText = () => {
    if (inputBlocked) return;
    const text = inputDockDraft;
    if (!text.trim()) return;
    setLastSentDraft(text);
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.lastSentDraft.write(text);
    if (!workspace) REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.write(text);

    const prevPending = pendingDraftSendRef.current;
    if (prevPending?.retryTimerId != null) {
      window.clearTimeout(prevPending.retryTimerId);
    }
    const prevQueued = queuedOfflineSendRef.current;
    const targetId = activeTarget.streamTargetId;
    const idempotencyKey = prevPending && prevPending.text === text
      ? prevPending.sequence
      : prevQueued && prevQueued.draftKey === draftKey && prevQueued.targetId === targetId && prevQueued.text === text
        ? prevQueued.sequence
        : `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const dispatched = dispatchTextWithRetry(text, targetId, idempotencyKey);

    if (dispatched && autoCollapseAfterSend) {
      hideKeyboardOnInputCollapse();
      const standaloneTextarea = composerRef.current;
      standaloneTextarea?.blur();
      const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      if (activeEl && activeEl !== standaloneTextarea && typeof activeEl.blur === 'function') {
        activeEl.blur();
      }
      setInputDockExpanded(false);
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
    if (action === 'ignore') return;
    const now = Date.now();
    if (now - lastComposerEnterHandledAtRef.current < 80) return;
    lastComposerEnterHandledAtRef.current = now;
    if (action === 'submit-draft') {
      submitStandaloneText();
      if (composerRef.current) {
        composerRef.current.style.height = '62px';
      }
      return;
    }
    dispatchRemoteWindowStandaloneEnter({
      activeSessionId,
      streamId,
      targetId: activeTarget.streamTargetId,
      sendInput,
    });
  };
  const handleComposerEnterSubmitRef = useRef(handleComposerEnterSubmit);
  handleComposerEnterSubmitRef.current = handleComposerEnterSubmit;

  useEffect(() => {
    if (!inputDockExpanded) return undefined;
    const editor = composerRef.current;
    if (!editor) return undefined;
    const onBeforeInput = (event: InputEvent) => {
      if (
        !event.isComposing
        && !composerComposingRef.current
        && isMobileImeEnterBeforeInput(event.inputType, event.data)
      ) {
        if (!inputBlocked) {
          event.preventDefault();
          handleComposerEnterSubmitRef.current(false);
        }
      }
    };
    editor.addEventListener('beforeinput', onBeforeInput);
    return () => {
      editor.removeEventListener('beforeinput', onBeforeInput);
    };
  }, [inputBlocked, inputDockExpanded]);

  useEffect(() => {
    const queued = queuedOfflineSendRef.current;
    if (
      !queued
      || inputBlocked
      || !activeSessionId
      || !streamId
      || !sendInput
      || queued.draftKey !== draftKey
      || queued.targetId !== activeTarget.streamTargetId
      || inputDockDraftRef.current !== queued.text
    ) {
      return;
    }
    dispatchTextWithRetry(queued.text, queued.targetId, queued.sequence);
  }, [activeSessionId, activeTarget.streamTargetId, dispatchTextWithRetry, draftKey, inputBlocked, sendInput, streamId]);

  const handleTrackedImagePaste = async (
    sid: string,
    file: File,
    opts?: { clipboardOnly?: boolean },
  ) => {
    setInputDockExpanded(true);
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

  const handleTrackedFileSend = async (sid: string, file: File) => {
    setInputDockExpanded(true);
    const id = `dlg-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const name = file.name || 'attachment';
    setDialogUploadPreviews((prev) => [...prev, { id, url: '', name, kind: 'file', status: 'uploading' }]);
    setDialogTransferStatus(`发文件中：${name}…`);
    try {
      await onFileAttach?.(sid, file, { pasteTarget: { kind: 'downloads-reveal' } });
      setDialogUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'done' } : p)));
      setDialogTransferStatus(`已发送到远端：${name}`);
      window.setTimeout(() => {
        setDialogUploadPreviews((prev) => prev.filter((p) => !(p.id === id && p.status === 'done')));
        setDialogTransferStatus((cur) => (cur === `已发送到远端：${name}` ? null : cur));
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
    if (!targetSessionId || files.length === 0) return;
    for (let i = 0; i < files.length; i += 1) {
      try {
        await transferOne(targetSessionId, files[i]!);
      } catch {
        // Error state already surfaced inside dialog preview strip.
      }
      if (i + 1 < files.length) {
        await new Promise((resolve) => window.setTimeout(resolve, 260));
      }
    }
  };

  const dispatchHubItem = async (item: StagedTransferHubItem) => {
    const sid = activeSessionId?.trim();
    if (!sid || inputBlocked) return;
    setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'sending', error: undefined } : it)));
    try {
      if (item.kind === 'text' && item.text) {
        dispatchTextWithRetry(item.text, activeTarget.streamTargetId, `hub-text-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
      } else if (item.kind === 'image' && item.file) {
        await handleTrackedImagePaste(sid, item.file);
      } else if (item.kind === 'file' && item.file) {
        await handleTrackedFileSend(sid, item.file);
      }
      setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'done' } : it)));
    } catch (error) {
      const msg = error instanceof Error ? error.message : '发送失败';
      setStagedHubItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it)));
    }
  };
  const dispatchHubItemRef = useRef(dispatchHubItem);
  dispatchHubItemRef.current = dispatchHubItem;

  useEffect(() => {
    if (!activeSessionId || inputBlocked) {
      return undefined;
    }
    return registerActiveRemoteWindowDropTarget();
  }, [activeSessionId, inputBlocked]);

  useEffect(() => {
    return remoteWindowDirectDropChannel.subscribe((dropped) => {
      if (!activeSessionId || inputBlocked || dropped.length === 0) {
        return;
      }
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
    });
  }, [activeSessionId, inputBlocked]);

  const toggleInputDock = () => {
    if (!landscapeFloating) setPcKeyboardOpen(false);
    focusComposerRemoteTriggeredRef.current = false;
    focusComposerOnOpen.current = !inputDockExpanded;
    setInputDockExpanded(!inputDockExpanded);
  };

  useEffect(() => {
    if (openCorner) setPcKeyboardOpen(false);
  }, [openCorner]);

  const windowButtons = quickSlots.map((slot) => {
    const target = slot.targets[0];
    if (!target) return null;
    const selected = slot.targets.some((item) => item.streamTargetId === activeTarget.streamTargetId);
    return (
      <button key={slot.groupId} type="button" className="stream-action stream-window"
        data-testid={`remote-window-quickbar-slot-${target.streamTargetId}`}
        aria-pressed={selected} title={slot.displayTitle}
        onClick={() => { if (!selected) onSelectTarget(target); }}>
        {slot.favorite ? `★ ${slot.displayTitle}` : slot.displayTitle}
      </button>
    );
  });

  return (
    <>
      {!inputDockExpanded ? (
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
          if (suppressQuickBarPillClickRef.current) return;
          if (onToggleCorner) {
            onToggleCorner('tools');
            return;
          }
          if (!landscapeFloating && inputDockExpanded) {
            setInputDockExpanded(false);
            if (quickBarExpanded) return;
          }
          onToggleQuickBar();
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
        <RemoteWindowIcon name="more" size={16} />
        <span>工具</span>
      </button> : null}
      {!suppressCornerTriggers && !imeOpen && !landscapeFloating && openCorner == null && !showInputCard && (onBitrateTierChange || onVideoRouteModeChange) ? (
        <div
          data-testid="remote-window-bottom-quick-modes"
          data-no-drag="true"
          style={{
            position: 'absolute',
            zIndex: 112,
            left: '50%',
            bottom: layout.shortcutPillBottom,
            transform: 'translateX(-50%)',
            height: 48,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 6px',
            borderRadius: 12,
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-surface)',
            maxWidth: 'calc(100vw - 188px)',
            overflowX: 'auto',
          }}
        >
          {onBitrateTierChange ? (
            <>
              <button
                type="button"
                data-testid="remote-window-quick-quality-smooth"
                aria-pressed={bitrateTier === 'smooth'}
                onClick={() => onBitrateTierChange('smooth')}
                style={{
                  minHeight: 34,
                  padding: '0 10px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 650,
                  whiteSpace: 'nowrap',
                  border: bitrateTier === 'smooth' ? '1px solid transparent' : '1px solid var(--zterm-panel-border)',
                  background: bitrateTier === 'smooth' ? 'var(--zterm-settings-accent)' : 'transparent',
                  color: bitrateTier === 'smooth' ? 'var(--zterm-settings-accent-text)' : 'var(--zterm-panel-text)',
                }}
              >
                省流
              </button>
              <button
                type="button"
                data-testid="remote-window-quick-quality-ultra"
                aria-pressed={bitrateTier === 'ultra-good'}
                onClick={() => onBitrateTierChange('ultra-good')}
                style={{
                  minHeight: 34,
                  padding: '0 10px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 650,
                  whiteSpace: 'nowrap',
                  border: bitrateTier === 'ultra-good' ? '1px solid transparent' : '1px solid var(--zterm-panel-border)',
                  background: bitrateTier === 'ultra-good' ? 'var(--zterm-settings-accent)' : 'transparent',
                  color: bitrateTier === 'ultra-good' ? 'var(--zterm-settings-accent-text)' : 'var(--zterm-panel-text)',
                }}
              >
                原画
              </button>
            </>
          ) : null}
          {onVideoRouteModeChange ? (
            <button
              type="button"
              data-testid="remote-window-quick-route-toggle"
              aria-pressed={videoRouteMode === 'relay'}
              onClick={() => onVideoRouteModeChange(videoRouteMode === 'relay' ? 'auto' : 'relay')}
              style={{
                minHeight: 34,
                padding: '0 10px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 650,
                whiteSpace: 'nowrap',
                border: videoRouteMode === 'relay' ? '1px solid transparent' : '1px solid var(--zterm-panel-border)',
                background: videoRouteMode === 'relay' ? 'var(--zterm-settings-accent)' : 'transparent',
                color: videoRouteMode === 'relay' ? 'var(--zterm-settings-accent-text)' : 'var(--zterm-panel-text)',
              }}
            >
              {videoRouteMode === 'relay' ? '中继' : '自动'}
            </button>
          ) : null}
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
        onClick={() => {
          if (onToggleCorner) {
            focusComposerRemoteTriggeredRef.current = false;
            focusComposerOnOpen.current = true;
            // Commit before the trusted tap returns. onRequestKeyboard targets
            // the terminal's direct IME anchor and would steal composer focus.
            flushSync(() => {
              onToggleCorner('input');
              setPcKeyboardOpen(false);
            });
            // Standalone hosts also use this notification to publish the input context.
            if (!workspace && composerRef.current === document.activeElement) onRequestKeyboard('composer');
            return;
          }
          toggleInputDock();
        }}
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
        {inputDockExpanded ? (
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        ) : (
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            <path d="M8 9h8" />
            <path d="M8 13h5" />
          </svg>
        )}
        <span>{inputDockExpanded ? '收起' : '输入'}</span>
      </button> : null}
      {showQuickBar ? (
        <div
          ref={quickBarDockRef}
          data-no-drag="true"
          data-testid="remote-window-own-quickbar-dock"
          onPointerDown={(e) => e.stopPropagation()}
          onClickCapture={(e) => {
            if ((e.target as HTMLElement | null)?.closest?.('[data-testid="remote-window-quickbar-image"],[data-testid="remote-window-quickbar-clipboard"],[data-testid="remote-window-quickbar-file"],[data-testid="remote-window-quickbar-send-file"]')) {
              suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
            }
          }}
          style={{
            position: 'absolute',
            left: layout.dockHorizontalInsetPx,
            right: openCorner === 'tools' ? 'auto' : layout.dockHorizontalInsetPx,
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
                      gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                      gap: 6,
                      width: '100%',
                    }}
                  >
                    <button type="button" aria-label="截屏远程窗口" aria-busy={screenshotBusy} data-no-drag="true" disabled={screenshotBusy} onClick={onScreenshot}
                      style={{ ...pillBaseStyle, position: 'static', minHeight: 36, height: 36, borderRadius: 10, padding: '0 8px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, cursor: screenshotBusy ? 'wait' : 'pointer' }}>
                      <RemoteWindowIcon name="screenshot" size={14} /> 截图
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
                      中转站{stagedHubItems.length > 0 ? `(${stagedHubItems.length})` : ''}
                    </button>
                    <button type="button" aria-label="更多远程窗口控制" data-testid="remote-window-more-toggle" data-no-drag="true"
                      aria-expanded={moreOpen} onClick={onToggleMore}
                      style={{ ...pillBaseStyle, position: 'static', minHeight: 36, height: 36, borderRadius: 10, padding: '0 8px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, cursor: 'pointer' }}>
                      <RemoteWindowIcon name="more" size={14} /> 设置
                    </button>
                  </div>
                  {!inputDockExpanded && quickSlots.length >= 2 ? (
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
                  if (found) void dispatchHubItem(found);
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
                    if (it.previewUrl) {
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
              pcKeyboardOpen,
              onTogglePcKeyboard: () => setPcKeyboardOpen((v) => !v),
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
            left: showInputCard ? 'auto' : layout.dockHorizontalInsetPx,
            width: showInputCard ? 'min(calc(100% - 104px), 360px)' : undefined,
            right: layout.dockHorizontalInsetPx,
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
              style={{ minHeight: 28, padding: '0 10px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              收起
            </button>
          </div>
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
                {currentAppGroup.favorite ? '★ 已收藏' : '☆ 收藏'}
              </button>
            ) : null}
          </div>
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
                        <span aria-hidden="true" style={{ fontSize: 14, paddingLeft: 4 }}>📄</span>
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
                if (files.length > 0) {
                  void runSequentialPickedTransfers(files, handleTrackedImagePaste);
                }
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
                if (files.length > 0) {
                  void runSequentialPickedTransfers(files, handleTrackedFileSend);
                }
              }}
            />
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
                if (!isFocusingComposer && typeof keyboardBridge()?.show === 'function') {
                  focusComposer(event.currentTarget);
                }
              }}
              onChange={(e) => {
                setInputDockDraft(e.target.value);
                const el = e.currentTarget;
                el.style.height = 'auto';
                el.style.height = `${Math.min(168, Math.max(62, el.scrollHeight))}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !composerComposingRef.current) {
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
                  onClick={() => {
                    suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
                    dialogImageInputRef.current?.click();
                  }}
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
                  onClick={() => {
                    suppressBackgroundCloseUntilRef.current = Date.now() + 120_000;
                    dialogFileInputRef.current?.click();
                  }}
                  className="stream-action"
                >
                  文件
                </button>
              ) : null}
              <button
                type="button"
                data-testid="remote-window-direct-ime-toggle"
                aria-pressed={directImeInput}
                title="开启后点击远端输入框仅弹输入法（点右下角输入图标仍可打开此框）"
                onClick={() => {
                  const next = !directImeInput;
                  setDirectImeInputPersisted(next);
                  if (next) {
                    setInputDockExpanded(false);
                    setPcKeyboardOpen(false);
                    onRequestKeyboard();
                    const bridge = keyboardBridge();
                    if (bridge?.showRemoteIme) bridge.showRemoteIme();
                  }
                }}
                className="stream-action"
              >
                {directImeInput ? '直输✓' : '直输'}
              </button>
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
              <button
                type="button"
                data-testid="remote-window-standalone-send"
                disabled={Boolean(inputBlocked) || !inputDockDraft.trim()}
                onClick={() => {
                  submitStandaloneText();
                  const el = inputDockRef.current?.querySelector('textarea');
                  if (el) el.style.height = '62px';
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
        const shortcutCards = buildPcShortcutCards(isMacHost);
        const { symbolRow, digitRow, qRow, aRow, zRow, fnRows } = PC_KEYBOARD_LAYOUT_TABLE;
        const keyBtnStyle = {
          minHeight: 34,
          borderRadius: 7,
          fontSize: 12,
          fontWeight: 600,
          cursor: 'pointer',
          userSelect: 'none',
          touchAction: 'manipulation',
        } as const;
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
          if (!plan.shouldDispatch || !activeSessionId || !streamId || !sendInput) return;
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
          if (plan.resetStickyMods) {
            setPcMods({ ctrl: false, shift: false, alt: false, meta: false });
          }
        };
        const beginPcSwipe = (clientX: number, clientY: number) => {
          pcSwipeRef.current = { startX: clientX, startY: clientY, handled: false };
        };
        const movePcSwipe = (clientX: number, clientY: number) => {
          const swipe = pcSwipeRef.current;
          if (!swipe || swipe.handled) return;
          const dx = clientX - swipe.startX;
          const dy = clientY - swipe.startY;
          if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.15) {
            swipe.handled = true;
            pcSwipeConsumedAtRef.current = Date.now();
            setPcKeyboardView((cur) => stepPcKeyboardView(cur, dx < 0 ? 1 : -1));
          }
        };
        const clearPcSwipe = () => { pcSwipeRef.current = null; };
        return (
          <div
            ref={pcKeyboardPanelRef}
            className="stream-keyboard"
            data-no-drag="true"
            data-testid="remote-window-pc-keyboard-panel"
            data-pc-keyboard-view={pcKeyboardView}
            onPointerDown={(e) => { e.stopPropagation(); beginPcSwipe(e.clientX, e.clientY); }}
            onPointerMove={(e) => movePcSwipe(e.clientX, e.clientY)}
            onPointerUp={clearPcSwipe}
            onPointerCancel={clearPcSwipe}
            onTouchStart={(e) => {
              e.stopPropagation();
              if (e.touches.length === 1) beginPcSwipe(e.touches[0]!.clientX, e.touches[0]!.clientY);
            }}
            onTouchMove={(e) => {
              if (e.touches.length === 1) movePcSwipe(e.touches[0]!.clientX, e.touches[0]!.clientY);
            }}
            onTouchEnd={clearPcSwipe}
            onTouchCancel={clearPcSwipe}
            style={{
              position: 'fixed',
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 120,
              background: 'var(--zterm-panel-bg)',
              borderTop: '1px solid var(--zterm-panel-border)',
              padding: '8px 8px calc(10px + env(safe-area-inset-bottom, 0px))',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              color: 'var(--zterm-panel-text)',
              touchAction: 'pan-y',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', paddingBottom: 4, borderBottom: '1px solid var(--zterm-panel-border)' }}>
              <div style={{ display: 'flex', gap: 14, paddingLeft: 8 }}>
                {([
                  ['shortcuts', '快捷键'],
                  ['main', '主键盘'],
                  ['fn', '功能键'],
                ] as const).map(([viewKey, label]) => (
                  <button
                    key={viewKey}
                    aria-pressed={pcKeyboardView === viewKey}
                    type="button"
                    onClick={() => setPcKeyboardView(viewKey)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      borderBottom: pcKeyboardView === viewKey ? '2px solid currentColor' : '2px solid transparent',
                      color: pcKeyboardView === viewKey ? 'var(--zterm-panel-text)' : 'var(--zterm-panel-muted)',
                      fontSize: 13,
                      fontWeight: 700,
                      padding: '4px 2px',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--zterm-panel-muted)' }}>左右滑动切换</span>
                <button
                  type="button"
                  aria-label="关闭电脑键盘"
                  onClick={() => setPcKeyboardOpen(false)}
                  className="stream-action" style={{ width: 36, borderRadius: 999, fontSize: 16 }}
                >
                  ×
                </button>
              </div>
            </div>
            {pcKeyboardView === 'shortcuts' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                {shortcutCards.map((card) => (
                  <button
                    key={card.top}
                    type="button"
                    onClick={() => safeDispatchPcKey(card.key, card.code, card.mods)}
                    style={{
                      height: 52,
                      borderRadius: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 2,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 700 }}>{card.top}</span>
                    <span style={{ fontSize: 11, color: 'var(--zterm-panel-muted)' }}>{card.bottom}</span>
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <button
                    type="button"
                    onClick={() => setPcComboMode((v) => !v)}
                    aria-pressed={pcComboMode}
                    style={{ ...keyBtnStyle, flex: '1.35 1 0', fontSize: 12 }}
                  >
                    {pcComboMode ? '☑ 组合键' : '☐ 组合键'}
                  </button>
                  {(['ctrl', 'shift', 'alt', 'meta'] as const).map((mod) => (
                    <button
                      key={mod}
                      type="button"
                      onClick={() => setPcMods((prev) => ({ ...prev, [mod]: !prev[mod] }))}
                      aria-pressed={pcMods[mod]}
                      style={keyBtnStyle}
                    >
                      {resolvePcModifierLabel(mod, isMacHost)}
                    </button>
                  ))}
                </div>
                {pcKeyboardView === 'main' ? (
                  <>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {symbolRow.map(([label, key, code]) => (
                        <button key={code} type="button" onClick={() => safeDispatchPcKey(key, code)} style={keyBtnStyle}>{label}</button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {digitRow.map((d) => (
                        <button key={d} type="button" onClick={() => safeDispatchPcKey(d, `Digit${d}`)} style={keyBtnStyle}>{d}</button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {qRow.map((ch) => (
                        <button key={ch} type="button" onClick={() => safeDispatchPcKey(pcMods.shift ? ch : ch.toLowerCase(), `Key${ch}`)} style={keyBtnStyle}>{ch}</button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {aRow.map((ch) => (
                        <button key={ch} type="button" onClick={() => safeDispatchPcKey(pcMods.shift ? ch : ch.toLowerCase(), `Key${ch}`)} style={keyBtnStyle}>{ch}</button>
                      ))}
                      <button type="button" onClick={() => safeDispatchPcKey('Backspace', 'Backspace')} style={keyBtnStyle}>⌫</button>
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {zRow.map((ch) => (
                        <button key={ch} type="button" onClick={() => safeDispatchPcKey(pcMods.shift ? ch : ch.toLowerCase(), `Key${ch}`)} style={keyBtnStyle}>{ch}</button>
                      ))}
                      <button type="button" onClick={() => safeDispatchPcKey(' ', 'Space')} style={{ ...keyBtnStyle, flex: '1.5 1 0' }}>Space</button>
                      <button type="button" onClick={() => safeDispatchPcKey('Enter', 'Enter')} style={{ ...keyBtnStyle, flex: '1.5 1 0' }}>Enter</button>
                    </div>
                  </>
                ) : (
                  fnRows.map((row, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 5 }}>
                      {row.map(([label, key, code]) => (
                        <button key={code} type="button" onClick={() => safeDispatchPcKey(key, code)} style={keyBtnStyle}>{label}</button>
                      ))}
                    </div>
                  ))
                )}
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'center', gap: 6, paddingTop: 2 }}>
              {PC_VIEWS.map((viewKey) => (
                <span
                  key={viewKey}
                  style={{
                    width: pcKeyboardView === viewKey ? 20 : 8,
                    height: 4,
                    borderRadius: 999,
                    background: pcKeyboardView === viewKey ? 'var(--zterm-panel-text)' : 'var(--zterm-panel-muted)',
                    transition: 'width 160ms ease',
                  }}
                />
              ))}
            </div>
          </div>
        );
      })() : null}
    </>
  );
}
