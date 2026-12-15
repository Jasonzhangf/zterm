import {
  decideRow,
  remoteWindowDirectImeSignalChannel,
  remoteWindowFavoritesSignalChannel,
  remoteWindowInputAckSignalChannel,
} from '@zterm/shared';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Keyboard } from '@capacitor/keyboard';
import { ImeAnchor } from '../../plugins/ImeAnchorPlugin';
import { RemoteWindowIcon } from './remote-window-icons';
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
  type RemoteWindowPasteShortcut,
} from './remote-window-overlay-helpers';

// @table:decisions object=RemoteWindowComposer module=remote_window_composer
const COMPOSER_IME_ROWS = [
  { editable: false, harmony: null, action: 'none' },
  { editable: true, harmony: true, action: 'arkweb' },
  { editable: true, harmony: false, action: 'capacitor' },
] as const;

function keyboardBridge() {
  return (window as Window & { ZTermHarmonyKeyboard?: { show(): void; hide?(): void } }).ZTermHarmonyKeyboard;
}

function hideKeyboard() {
  const bridge = keyboardBridge();
  if (bridge?.hide) bridge.hide();
  else void Keyboard.hide().catch(() => undefined);
}

function focusComposer(editor: HTMLTextAreaElement) {
  const bridge = keyboardBridge();
  const { action } = decideRow(COMPOSER_IME_ROWS, row => row.editable === !editor.readOnly
    && (row.harmony === null || row.harmony === (typeof bridge?.show === 'function')));
  if (action === 'none') return;
  editor.focus({ preventScroll: true });
  if (document.activeElement !== editor) return;
  if (action === 'arkweb') bridge!.show();
  else void Keyboard.show().catch(() => undefined);
}

export interface RemoteWindowBottomDocksProps {
  workspace?: boolean;
  openCorner?: RemoteWindowCorner | null;
  onToggleCorner?: (corner: RemoteWindowCorner) => void;
  onInputExpandedChange?: (expanded: boolean) => void;
  onScreenshot?: () => void;
  screenshotBusy?: boolean;
  onToggleMore?: () => void;
  moreOpen?: boolean;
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

const PC_VIEWS = ['shortcuts', 'main', 'fn'] as const;
// @table:ui object=PcVirtualKeyboard kind=pc_modifier_label_ui module=RemoteWindowBottomDocks
const PC_MODIFIER_LABEL_UI_TABLE = {
  ctrl: { mac: 'Ctrl', win: 'Ctrl' },
  shift: { mac: 'Shift', win: 'Shift' },
  alt: { mac: 'Alt', win: 'Alt' },
  meta: { mac: '⌘', win: 'Win' },
} as const;

function resolvePcModifierLabel(mod: keyof typeof PC_MODIFIER_LABEL_UI_TABLE, isMacHost: boolean): string {
  return isMacHost ? PC_MODIFIER_LABEL_UI_TABLE[mod].mac : PC_MODIFIER_LABEL_UI_TABLE[mod].win;
}

const PC_KEYBOARD_LAYOUT_TABLE = {
  symbolRow: [
    ['-', '-', 'Minus'], ['=', '=', 'Equal'], ['[', '[', 'BracketLeft'], [']', ']', 'BracketRight'],
    ['\\', '\\', 'Backslash'], [';', ';', 'Semicolon'], ["'", "'", 'Quote'], [',', ',', 'Comma'],
    ['.', '.', 'Period'], ['/', '/', 'Slash'],
  ] as ReadonlyArray<readonly [string, string, string]>,
  digitRow: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'] as const,
  qRow: ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'] as const,
  aRow: ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'] as const,
  zRow: ['Z', 'X', 'C', 'V', 'B', 'N', 'M'] as const,
  fnRows: [
    [['Esc', 'Escape', 'Escape'], ['Tab', 'Tab', 'Tab'], ['~ `', '`', 'Backquote'], ['PrtScr', 'PrintScreen', 'PrintScreen'], ['ScrLK', 'ScrollLock', 'ScrollLock'], ['Pause', 'Pause', 'Pause']],
    [['F1', 'F1', 'F1'], ['F2', 'F2', 'F2'], ['F3', 'F3', 'F3'], ['Ins', 'Insert', 'Insert'], ['Home', 'Home', 'Home'], ['PgUp', 'PageUp', 'PageUp']],
    [['F4', 'F4', 'F4'], ['F5', 'F5', 'F5'], ['F6', 'F6', 'F6'], ['Del', 'Delete', 'Delete'], ['End', 'End', 'End'], ['PgDn', 'PageDown', 'PageDown']],
    [['F7', 'F7', 'F7'], ['F8', 'F8', 'F8'], ['F9', 'F9', 'F9'], ['Caps', 'CapsLock', 'CapsLock'], ['▲', 'ArrowUp', 'ArrowUp']],
    [['F10', 'F10', 'F10'], ['F11', 'F11', 'F11'], ['F12', 'F12', 'F12'], ['◀', 'ArrowLeft', 'ArrowLeft'], ['▼', 'ArrowDown', 'ArrowDown'], ['▶', 'ArrowRight', 'ArrowRight']],
  ] as ReadonlyArray<ReadonlyArray<readonly [string, string, string]>>,
} as const;

export function RemoteWindowBottomDocks({
  workspace = false,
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
  onSelectTarget,
  onBottomOcclusionChange,
  sendInput,
  onImagePaste,
  onFileAttach,
  renderStreamQuickBar,
}: RemoteWindowBottomDocksProps) {
  const [localInputExpanded, setLocalInputExpanded] = useState(false);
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
  const focusComposerOnOpen = useRef(false);
  const [directImeInput, setDirectImeInput] = useState<boolean>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.directIme.read(),
  );
  const directImeInputRef = useRef(directImeInput);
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

  useLayoutEffect(() => {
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
      void Keyboard.show().catch(() => undefined);
      return undefined;
    }
    focusComposerOnOpen.current = true;
    setInputDockExpanded(true);
  }, [onRequestKeyboard, remoteTextInputFocusNonce]);

  // ArkWeb needs the actual editor focused at commit. Upload previews also
  // expand this dock, but must not summon the keyboard.
  useLayoutEffect(() => {
    if (!focusComposerOnOpen.current || !composerRef.current) return;
    focusComposerOnOpen.current = false;
    focusComposer(composerRef.current);
  }, [inputDockExpanded, remoteTextInputFocusNonce]);

  useLayoutEffect(() => {
    if (remoteTextInputBlurNonce <= 0 || remoteTextInputBlurNonce === lastRemoteTextInputBlurNonceRef.current) {
      return undefined;
    }
    lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
    focusComposerOnOpen.current = false;
    // ArkWeb must still have an attached editor when hideTextInput is issued.
    hideKeyboard();
    setInputDockExpanded(false);
    const el = composerRef.current;
    if (el && document.activeElement === el) {
      el.blur();
    }
    void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
    return undefined;
  }, [remoteTextInputBlurNonce]);
  const [pcKeyboardOpen, setPcKeyboardOpen] = useState(false);
  const [pcKeyboardView, setPcKeyboardView] = useState<'shortcuts' | 'main' | 'fn'>('main');
  const [pcComboMode, setPcComboMode] = useState(false);
  const [pcMods, setPcMods] = useState<{ ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }>({
    ctrl: false,
    shift: false,
    alt: false,
    meta: false,
  });
  const [measuredInputDockHeightPx, setMeasuredInputDockHeightPx] = useState(0);
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const [standaloneDraft, setStandaloneDraft] = useState<string>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.read(),
  );
  const inputDockDraft = draftKey ? drafts.get(draftKey) ?? '' : standaloneDraft;
  const setInputDockDraft = (text: string) => {
    if (!draftKey) return setStandaloneDraft(text);
    setDrafts(previous => {
      const next = new Map(previous);
      if (text) next.set(draftKey, text);
      else next.delete(draftKey);
      return next;
    });
  };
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
  }, [draftKey, streamId, Boolean(sendInput)]);

  // Only clear persisted draft once daemon confirms receipt via remote-window-input-ack.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onInputAck = (detail: { sequence?: string; streamId?: string; targetId?: string }) => {
      const pending = pendingDraftSendRef.current;
      if (!pending || !detail?.sequence || detail.sequence !== pending.sequence
        || (workspace && (detail.streamId !== streamId || detail.targetId !== pending.targetId))) {
        return;
      }
      if (pending.retryTimerId !== null) {
        window.clearTimeout(pending.retryTimerId);
      }
      pendingDraftSendRef.current = null;
      if (inputDockDraftRef.current === pending.text) {
        if (!workspace) REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.clear();
        setInputDockDraft('');
      }
      setDialogTransferStatus(null);
      if (!pending.text.endsWith('\r') && !pending.text.endsWith('\n')) {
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
      if (landscapeFloating) {
        onBottomOcclusionChange?.(0);
        return;
      }
      const quickH = showQuickBar ? (quickBarDockRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const pcH = pcKeyboardOpen ? (pcKeyboardPanelRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const baseOcclusion = resolveRemoteWindowBottomOcclusionPx({
        quickBarExpanded: openCorner === undefined && showQuickBar,
        inputDockExpanded,
        quickBarMeasuredHeightPx: quickH,
        inputDockMeasuredHeightPx: measuredInputDockHeightPx,
      });
      const pcOcclusion = pcH > 0 ? Math.ceil(pcH) : (pcKeyboardOpen ? 280 : 0);
      onBottomOcclusionChange?.(Math.max(baseOcclusion, pcOcclusion));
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

  const submitStandaloneText = () => {
    if (workspace && !sendInput) return;
    const text = inputDockDraft;
    if (!text.trim()) return;
    setLastSentDraft(text);
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.lastSentDraft.write(text);
    if (!workspace) REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.activeDraft.write(text);

    const prevPending = pendingDraftSendRef.current;
    if (prevPending?.retryTimerId != null) {
      window.clearTimeout(prevPending.retryTimerId);
    }
    const idempotencyKey = prevPending && prevPending.text === text
      ? prevPending.sequence
      : `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const targetId = activeTarget.streamTargetId;

    const dispatchedSeq = dispatchRemoteWindowStandaloneText({
      activeSessionId,
      streamId,
      targetId,
      text,
      idempotencyKey,
      sendInput,
    });
    if (!dispatchedSeq) {
      setDialogTransferStatus('连接未就绪，内容已保存在本地');
      return;
    }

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

    if (autoCollapseAfterSend) {
      hideKeyboard();
      const standaloneTextarea = composerRef.current;
      standaloneTextarea?.blur();
      const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      if (activeEl && activeEl !== standaloneTextarea && typeof activeEl.blur === 'function') {
        activeEl.blur();
      }
      setInputDockExpanded(false);
    }
  };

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

  const toggleInputDock = () => {
    if (!landscapeFloating) setPcKeyboardOpen(false);
    if (directImeInputRef.current) {
      setInputDockExpanded(false);
      setPcKeyboardOpen(false);
      onRequestKeyboard();
    } else {
      focusComposerOnOpen.current = !inputDockExpanded;
      setInputDockExpanded(!inputDockExpanded);
    }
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
      <style>{`
        .rw-tool-card [data-testid="remote-window-quickbar-window-strip"],
        .rw-tool-card [data-testid="remote-window-quickbar-row-1"],
        .rw-tool-card [data-testid="remote-window-quickbar-row-2"],
        .rw-tool-card [data-testid="remote-window-quickbar-fixed-row-1"],
        .rw-tool-card [data-testid="remote-window-quickbar-scroll-row-1"],
        .rw-tool-card [data-testid="remote-window-quickbar-scroll-row-2"] { display: contents !important; }
        .rw-tool-card [data-testid="remote-window-quickbar"] {
          --rw-key-height: 38px;
          --rw-key-inset: 8px;
          --rw-key-min: 38px;
          --rw-key-font: 13px;
          display: flex !important;
          flex-direction: row !important;
          flex-wrap: wrap;
          align-items: center;
          max-width: 100%;
          position: static !important;
          background: transparent !important;
          border: 0 !important;
          padding: 0 !important;
          box-shadow: none !important;
        }
        .rw-tool-card [data-testid="remote-window-quickbar"] button {
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .rw-tool-card [data-testid="remote-window-quickbar-window-strip"] > span { display: none; }
        .rw-tool-card [data-testid="remote-window-tool-action-strip"] > button,
        .rw-tool-card [data-testid="remote-window-tool-action-strip"] .stream-window {
          flex: 0 0 auto !important;
          width: auto !important;
          white-space: nowrap;
        }
      `}</style>
      {openCorner !== 'tools' ? <button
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
      {!showInputCard ? <button
        type="button"
        data-no-drag="true"
        className="stream-entry"
        data-testid="remote-window-input-fav-toggle-pill"
        aria-label="输入"
        aria-expanded={openCorner === undefined && inputDockExpanded}
        {...inputDrag.handlers}
        onClick={() => {
          if (onToggleCorner) {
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
          backdropFilter: 'blur(16px)',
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
            style={{ pointerEvents: 'auto', display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0,
              minHeight: 0, overflow: openCorner === 'tools' ? 'hidden' : undefined,
              padding: openCorner === 'tools' ? 7 : 0, border: openCorner === 'tools' ? '1px solid var(--zterm-panel-border)' : 'none',
              borderRadius: 16, background: openCorner === 'tools' ? 'var(--zterm-panel-bg)' : 'transparent',
              color: 'var(--zterm-panel-text)', boxShadow: openCorner === 'tools' ? 'var(--zterm-settings-shadow)' : 'none', boxSizing: 'border-box' }}>
            <div data-testid={openCorner === 'tools' ? 'remote-window-tools-scroll' : undefined}
              style={openCorner === 'tools'
                ? { minHeight: 0, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gridAutoRows: 'max-content', gap: 6 }
                : { display: 'contents' }}>
            {openCorner === 'tools' ? <div data-testid="remote-window-tool-action-strip" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5, minWidth: 0 }}>
              <button type="button" aria-label="截屏远程窗口" aria-busy={screenshotBusy} data-no-drag="true" disabled={screenshotBusy} onClick={onScreenshot}
                style={{ ...pillBaseStyle, position: 'static', minHeight: 36, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, cursor: screenshotBusy ? 'wait' : 'pointer' }}>
                <RemoteWindowIcon name="screenshot" size={16} /> 截图
              </button>
              <button type="button" aria-label="更多远程窗口控制" data-testid="remote-window-more-toggle" data-no-drag="true"
                aria-expanded={moreOpen} onClick={onToggleMore}
                style={{ ...pillBaseStyle, position: 'static', minHeight: 36, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, cursor: 'pointer' }}>
                <RemoteWindowIcon name="more" size={16} /> 更多
              </button>
              {!inputDockExpanded && quickSlots.length >= 2 ? (
                <div data-testid="remote-window-quickbar-window-strip" style={{ display: 'contents' }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>窗口</span>
                  {windowButtons}
                </div>
              ) : null}
            </div> : null}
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
                  background: 'color-mix(in srgb, var(--zterm-panel-bg) 90%, transparent)',
                  border: '1px solid var(--zterm-panel-border)',
                  backdropFilter: 'blur(16px)',
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>窗口</span>
                {windowButtons}
              </div>
            ) : null}
            {renderStreamQuickBar({
              activeSessionId,
              keyboardVisible: imeOpen,
              keyboardInsetPx: Math.max(0, bottomInsetPx - bottomChromeInsetPx),
              onToggleKeyboard: onRequestKeyboard,
              pcKeyboardOpen,
              onTogglePcKeyboard: () => setPcKeyboardOpen((v) => !v),
              onImagePaste: (sid, file, opts) => handleTrackedImagePaste(sid, file, opts),
              onFileAttach: (sid, file, opts) => onFileAttach?.(sid, file, opts?.pasteTarget
                ? { pasteTarget: opts.pasteTarget }
                : (streamId ? { pasteTarget: { kind: 'remote-window', streamId, targetId: activeTarget.streamTargetId } } : {})),
            })}
            </div>
            {openCorner === 'tools' ? (
              <button type="button" data-testid="remote-window-tools-collapse-bar" aria-label="工具" aria-expanded="true"
                onClick={() => onToggleCorner?.('tools')}
                style={{ flex: '0 0 auto', alignSelf: 'stretch', minHeight: 30, border: 0, borderTop: '1px solid var(--zterm-panel-border)', borderRadius: 0, background: 'transparent', color: 'var(--zterm-panel-muted)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                收起工具
              </button>
            ) : null}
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
            padding: '10px 10px',
            borderRadius: 16,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            border: '1px solid var(--zterm-panel-border)',
            boxShadow: 'var(--zterm-settings-shadow)',
            backdropFilter: 'blur(20px)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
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
              readOnly={workspace && !sendInput}
              value={inputDockDraft}
              onClick={event => focusComposer(event.currentTarget)}
              onFocus={() => {
                void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
              }}
              onChange={(e) => {
                setInputDockDraft(e.target.value);
                const el = e.currentTarget;
                el.style.height = 'auto';
                el.style.height = `${Math.min(168, Math.max(62, el.scrollHeight))}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submitStandaloneText();
                  e.currentTarget.style.height = '62px';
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
                title="开启后直接弹出输入法，向远端输入"
                onClick={() => {
                  const next = !directImeInput;
                  setDirectImeInputPersisted(next);
                  if (next) {
                    setInputDockExpanded(false);
                    setPcKeyboardOpen(false);
                    onRequestKeyboard();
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
                disabled={workspace && !sendInput}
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
          {showInputCard ? (
            <button type="button" data-testid="remote-window-input-collapse-bar" aria-label="输入" aria-expanded="true"
              onClick={() => {
                hideKeyboard();
                setInputDockExpanded(false);
              }}
              style={{ flex: '0 0 auto', alignSelf: 'stretch', minHeight: 34, border: 0, borderTop: '1px solid var(--zterm-panel-border)', borderRadius: 0, background: 'transparent', color: 'var(--zterm-panel-muted)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
              收起输入
            </button>
          ) : null}
        </div>
      ) : null}
      {pcKeyboardOpen ? (() => {
        const isMacHost = pasteShortcut === 'cmd+v';
        const modLabel = isMacHost ? '⌘' : 'Ctrl';
        const dispatchPcKey = (
          key: string,
          code: string,
          explicitMods?: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean },
        ) => {
          if (!activeSessionId || !streamId || !sendInput) return;
          const ctrlKey = explicitMods ? Boolean(explicitMods.ctrl) : pcMods.ctrl;
          const shiftKey = explicitMods ? Boolean(explicitMods.shift) : pcMods.shift;
          const altKey = explicitMods ? Boolean(explicitMods.alt) : pcMods.alt;
          const metaKey = explicitMods ? Boolean(explicitMods.meta) : pcMods.meta;
          const targetId = activeTarget.streamTargetId;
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
          if (!explicitMods && !pcComboMode && (pcMods.ctrl || pcMods.shift || pcMods.alt || pcMods.meta)) {
            setPcMods({ ctrl: false, shift: false, alt: false, meta: false });
          }
        };
        const keyBtnStyle = {
          flex: '1 1 0',
          minWidth: 0,
          height: 40,
          borderRadius: 7,
          fontSize: 13,
          fontWeight: 600,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '0 4px',
        } as const;
        const shortcutCards: Array<{ top: string; bottom: string; key: string; code: string; mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } }> = [
          { top: `${modLabel}+C`, bottom: '复制', key: 'c', code: 'KeyC', mods: isMacHost ? { meta: true } : { ctrl: true } },
          { top: `${modLabel}+V`, bottom: '粘贴', key: 'v', code: 'KeyV', mods: isMacHost ? { meta: true } : { ctrl: true } },
          { top: isMacHost ? '⌘+Tab' : 'Alt+Tab', bottom: '切换应用', key: 'Tab', code: 'Tab', mods: isMacHost ? { meta: true } : { alt: true } },
          { top: `${modLabel}+A`, bottom: '全选', key: 'a', code: 'KeyA', mods: isMacHost ? { meta: true } : { ctrl: true } },
          { top: `${modLabel}+Z`, bottom: '撤销', key: 'z', code: 'KeyZ', mods: isMacHost ? { meta: true } : { ctrl: true } },
          { top: `${modLabel}+X`, bottom: '剪切', key: 'x', code: 'KeyX', mods: isMacHost ? { meta: true } : { ctrl: true } },
          { top: `${modLabel}+S`, bottom: '保存', key: 's', code: 'KeyS', mods: isMacHost ? { meta: true } : { ctrl: true } },
          { top: isMacHost ? '⌘+W' : 'Alt+F4', bottom: '关闭窗口', key: isMacHost ? 'w' : 'F4', code: isMacHost ? 'KeyW' : 'F4', mods: isMacHost ? { meta: true } : { alt: true } },
          { top: isMacHost ? '⌘+H' : 'Win+D', bottom: '桌面/隐藏', key: isMacHost ? 'h' : 'd', code: isMacHost ? 'KeyH' : 'KeyD', mods: { meta: true } },
          { top: isMacHost ? '⌘+Space' : 'Win', bottom: isMacHost ? '聚焦搜索' : '开始菜单', key: isMacHost ? ' ' : 'Meta', code: isMacHost ? 'Space' : 'MetaLeft', mods: isMacHost ? { meta: true } : {} },
          { top: 'Esc', bottom: '退出', key: 'Escape', code: 'Escape', mods: {} },
          { top: 'Tab', bottom: '制表符', key: 'Tab', code: 'Tab', mods: {} },
        ];
        const { symbolRow, digitRow, qRow, aRow, zRow, fnRows } = PC_KEYBOARD_LAYOUT_TABLE;
        const stepPcView = (delta: -1 | 1) => {
          setPcKeyboardView((cur) => {
            const idx = PC_VIEWS.indexOf(cur);
            return PC_VIEWS[(idx + delta + PC_VIEWS.length) % PC_VIEWS.length]!;
          });
        };
        const safeDispatchPcKey = (
          key: string,
          code: string,
          explicitMods?: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean },
        ) => {
          if (Date.now() - pcSwipeConsumedAtRef.current < 260) return;
          dispatchPcKey(key, code, explicitMods);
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
            stepPcView(dx < 0 ? 1 : -1);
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
