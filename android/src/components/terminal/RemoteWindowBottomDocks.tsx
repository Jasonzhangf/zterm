import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Keyboard } from '@capacitor/keyboard';
import { ImeAnchor } from '../../plugins/ImeAnchorPlugin';
import { RemoteWindowIcon } from './remote-window-icons';
import type { RemoteWindowInputEventPayload, RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { SharedDragHandlers } from './draggable-bubble-shared';
import {
  REMOTE_WINDOW_FOUR_CORNER_CONFIG,
  dispatchRemoteWindowStandaloneEnter,
  dispatchRemoteWindowStandaloneText,
  formatRemoteWindowNetStats,
  readRemoteWindowFavoriteApps,
  resolveRemoteWindowBottomDockLayout,
  resolveRemoteWindowBottomOcclusionPx,
  resolveRemoteWindowFavoriteQuickSlots,
  toggleRemoteWindowFavoriteApp,
  type RemoteWindowFavoriteAppEntry,
  type RemoteWindowPasteShortcut,
} from './remote-window-overlay-helpers';

export interface RemoteWindowBottomDocksProps {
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
  onRequestKeyboard: () => void;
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
  boxShadow: 'var(--zterm-settings-shadow)',
  fontSize: 13,
  fontWeight: 600,
};

export function RemoteWindowBottomDocks({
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
  streamDebugInfo,
  sendInput,
  onImagePaste,
  onFileAttach,
  renderStreamQuickBar,
}: RemoteWindowBottomDocksProps) {
  const [inputDockExpanded, setInputDockExpanded] = useState(false);
  const lastRemoteTextInputFocusNonceRef = useRef(remoteTextInputFocusNonce);
  const lastRemoteTextInputBlurNonceRef = useRef(remoteTextInputBlurNonce);
  const pendingFocusRafRef = useRef<number | null>(null);
  const pendingFocusTimerRef = useRef<number | null>(null);
  const cancelPendingAutoFocusTimers = () => {
    if (pendingFocusRafRef.current !== null) {
      window.cancelAnimationFrame(pendingFocusRafRef.current);
      pendingFocusRafRef.current = null;
    }
    if (pendingFocusTimerRef.current !== null) {
      window.clearTimeout(pendingFocusTimerRef.current);
      pendingFocusTimerRef.current = null;
    }
  };
  const [directImeInput, setDirectImeInput] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('zterm:remote-window-direct-ime:v1') === '1';
    } catch {
      return false;
    }
  });
  const directImeInputRef = useRef(directImeInput);
  directImeInputRef.current = directImeInput;
  const setDirectImeInputPersisted = (next: boolean) => {
    setDirectImeInput(next);
    try {
      window.localStorage.setItem('zterm:remote-window-direct-ime:v1', next ? '1' : '0');
    } catch { /* ignore */ }
    window.dispatchEvent(new Event('zterm-rw-direct-ime-change'));
  };
  useEffect(() => {
    const syncDirectIme = () => {
      try {
        const next = window.localStorage.getItem('zterm:remote-window-direct-ime:v1') === '1';
        setDirectImeInput(next);
        if (next) {
          setInputDockExpanded(false);
        } else {
          // Leaving direct-IME mode: release native ImeAnchor focus lock so WebView
          // floating composer textarea can focus and receive typing without focus-stealing loops.
          void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
        }
      } catch { /* ignore */ }
    };
    window.addEventListener('zterm-rw-direct-ime-change', syncDirectIme);
    return () => window.removeEventListener('zterm-rw-direct-ime-change', syncDirectIme);
  }, []);

  useEffect(() => {
    if (!inputDockExpanded) {
      return undefined;
    }
    void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
    return () => {
      void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
    };
  }, [inputDockExpanded]);

  useEffect(() => {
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
    setInputDockExpanded(true);
    void ImeAnchor?.setEditorActive?.({ active: true })?.catch?.(() => undefined);
    cancelPendingAutoFocusTimers();
    const focusStandaloneInput = () => {
      const el = inputDockRef.current?.querySelector<HTMLTextAreaElement>('textarea[data-testid="remote-window-standalone-input"]');
      if (el) {
        el.focus();
      }
      void Keyboard.show().catch(() => undefined);
    };
    pendingFocusRafRef.current = window.requestAnimationFrame(() => {
      pendingFocusRafRef.current = null;
      focusStandaloneInput();
    });
    pendingFocusTimerRef.current = window.setTimeout(() => {
      pendingFocusTimerRef.current = null;
      focusStandaloneInput();
    }, 65);
    return cancelPendingAutoFocusTimers;
  }, [onRequestKeyboard, remoteTextInputFocusNonce]);

  useEffect(() => {
    if (remoteTextInputBlurNonce <= 0 || remoteTextInputBlurNonce === lastRemoteTextInputBlurNonceRef.current) {
      return undefined;
    }
    lastRemoteTextInputBlurNonceRef.current = remoteTextInputBlurNonce;
    cancelPendingAutoFocusTimers();
    setInputDockExpanded(false);
    const el = inputDockRef.current?.querySelector<HTMLTextAreaElement>('textarea[data-testid="remote-window-standalone-input"]');
    if (el && document.activeElement === el) {
      el.blur();
    }
    void ImeAnchor?.setEditorActive?.({ active: false })?.catch?.(() => undefined);
    void Keyboard.hide().catch(() => undefined);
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
  const [netStatsOpen, setNetStatsOpen] = useState(false);
  const ACTIVE_DRAFT_STORAGE_KEY = 'zterm:remote-window-active-draft:v1';
  const [inputDockDraft, setInputDockDraft] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem(ACTIVE_DRAFT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const inputDockDraftRef = useRef(inputDockDraft);
  inputDockDraftRef.current = inputDockDraft;
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (inputDockDraft) {
        window.localStorage.setItem(ACTIVE_DRAFT_STORAGE_KEY, inputDockDraft);
      } else {
        window.localStorage.removeItem(ACTIVE_DRAFT_STORAGE_KEY);
      }
    } catch { /* ignore */ }
  }, [inputDockDraft]);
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
  const [lastSentDraft, setLastSentDraft] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem('zterm:remote-window-last-sent-draft:v1') || '';
    } catch {
      return '';
    }
  });
  const [autoCollapseAfterSend, setAutoCollapseAfterSend] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const raw = window.localStorage.getItem('zterm:remote-window-auto-collapse-after-send:v1');
      return raw === null ? true : raw === '1';
    } catch {
      return true;
    }
  });
  const [favoriteApps, setFavoriteApps] = useState<Record<string, RemoteWindowFavoriteAppEntry>>(() => readRemoteWindowFavoriteApps());
  const [orbPos, setOrbPos] = useState<{ x: number; y: number } | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem('zterm:remote-window-input-orb-pos:v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number' && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          return {
            x: Math.max(8, Math.min(window.innerWidth - 58, parsed.x)),
            y: Math.max(64, Math.min(window.innerHeight - 64, parsed.y)),
          };
        }
      }
    } catch { /* ignore */ }
    return null;
  });
  const orbDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const inputDockRef = useRef<HTMLDivElement | null>(null);
  const pcKeyboardPanelRef = useRef<HTMLDivElement | null>(null);
  const pcSwipeRef = useRef<{ startX: number; startY: number; handled: boolean } | null>(null);
  const pcSwipeConsumedAtRef = useRef(0);
  const pendingEnterTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (pendingEnterTimerRef.current !== null) {
      window.clearTimeout(pendingEnterTimerRef.current);
      pendingEnterTimerRef.current = null;
    }
    if (pendingDraftSendRef.current?.retryTimerId != null) {
      window.clearTimeout(pendingDraftSendRef.current.retryTimerId);
      pendingDraftSendRef.current.retryTimerId = null;
    }
  }, []);

  // Only clear persisted draft once daemon confirms receipt via remote-window-input-ack.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onInputAck = (event: Event) => {
      const detail = (event as CustomEvent<{ sequence?: string; streamId?: string; targetId?: string }>).detail;
      const pending = pendingDraftSendRef.current;
      if (!pending || !detail?.sequence || detail.sequence !== pending.sequence) {
        return;
      }
      if (pending.retryTimerId !== null) {
        window.clearTimeout(pending.retryTimerId);
      }
      pendingDraftSendRef.current = null;
      if (inputDockDraftRef.current === pending.text) {
        try {
          window.localStorage.removeItem(ACTIVE_DRAFT_STORAGE_KEY);
        } catch { /* ignore */ }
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
    window.addEventListener('zterm-rw-input-ack', onInputAck);
    return () => window.removeEventListener('zterm-rw-input-ack', onInputAck);
  }, [activeSessionId, sendInput, streamId]);

  useEffect(() => {
    const onFavChange = () => setFavoriteApps(readRemoteWindowFavoriteApps());
    window.addEventListener('zterm-rw-favorites-change', onFavChange);
    return () => window.removeEventListener('zterm-rw-favorites-change', onFavChange);
  }, []);

  useEffect(() => {
    if (!netStatsOpen) return undefined;
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[data-testid="remote-window-net-stats-card"],[data-testid="remote-window-net-stats-pill"]')) {
        return;
      }
      setNetStatsOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
  }, [netStatsOpen]);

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
      const quickH = quickBarExpanded ? (quickBarDockRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const pcH = pcKeyboardOpen ? (pcKeyboardPanelRef.current?.getBoundingClientRect().height ?? 0) : 0;
      const baseOcclusion = resolveRemoteWindowBottomOcclusionPx({
        quickBarExpanded,
        inputDockExpanded: false,
        quickBarMeasuredHeightPx: quickH,
        inputDockMeasuredHeightPx: 0,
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
  }, [onBottomOcclusionChange, pcKeyboardOpen, pcKeyboardView, quickBarDockRef, quickBarExpanded]);

  const layout = resolveRemoteWindowBottomDockLayout({
    imeOpen,
    bottomInsetPx,
    bottomChromeInsetPx,
    quickBarExpanded,
    inputDockExpanded: false,
    inputDockMeasuredHeightPx: 0,
  });
  const { quickSlots, currentAppGroup } = resolveRemoteWindowFavoriteQuickSlots(targets, activeTarget, favoriteApps);
  const { bottomLeft } = REMOTE_WINDOW_FOUR_CORNER_CONFIG.corners;
  const netStats = formatRemoteWindowNetStats(streamDebugInfo);

  const submitStandaloneText = () => {
    const text = inputDockDraft;
    if (!text.trim()) return;
    setLastSentDraft(text);
    try {
      window.localStorage.setItem('zterm:remote-window-last-sent-draft:v1', text);
      window.localStorage.setItem(ACTIVE_DRAFT_STORAGE_KEY, text);
    } catch { /* ignore */ }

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
      cancelPendingAutoFocusTimers();
      const standaloneTextarea = inputDockRef.current?.querySelector<HTMLTextAreaElement>(
        'textarea[data-testid="remote-window-standalone-input"]',
      );
      standaloneTextarea?.blur();
      const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      if (activeEl && activeEl !== standaloneTextarea && typeof activeEl.blur === 'function') {
        activeEl.blur();
      }
      void Keyboard.hide().catch(() => undefined);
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

  const handleDialogPickedImages = async (files: File[]) => {
    const targetSessionId = activeSessionId?.trim();
    if (!targetSessionId || files.length === 0) return;
    for (let i = 0; i < files.length; i += 1) {
      try {
        await handleTrackedImagePaste(targetSessionId, files[i]!);
      } catch {
        // Error state already surfaced inside dialog preview strip.
      }
      if (i + 1 < files.length) {
        await new Promise((resolve) => window.setTimeout(resolve, 260));
      }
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

  const handleDialogPickedFiles = async (files: File[]) => {
    const targetSessionId = activeSessionId?.trim();
    if (!targetSessionId || files.length === 0) return;
    for (let i = 0; i < files.length; i += 1) {
      try {
        await handleTrackedFileSend(targetSessionId, files[i]!);
      } catch {
        // Error state already surfaced inside dialog preview strip.
      }
      if (i + 1 < files.length) {
        await new Promise((resolve) => window.setTimeout(resolve, 260));
      }
    }
  };

  return (
    <>
      <button
        ref={quickBarPillButtonRef}
        type="button"
        data-no-drag="true"
        data-testid="remote-window-quickbar-toggle-pill"
        {...quickBarPillHandlers}
        onClick={() => {
          if (!suppressQuickBarPillClickRef.current) onToggleQuickBar();
        }}
        style={{
          ...pillBaseStyle,
          left: layout.horizontalInsetPx,
          bottom: layout.shortcutPillBottom,
          transform: imeOpen ? `translate3d(0, -${layout.imeLift}px, 0)` : undefined,
          background: quickBarExpanded ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
          border: quickBarExpanded ? '1px solid var(--zterm-panel-accent-border)' : pillBaseStyle.border,
          color: quickBarExpanded ? 'var(--zterm-panel-active-text)' : 'var(--zterm-panel-text)',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          touchAction: 'none',
        }}
      >
        <RemoteWindowIcon name="keyboard" size={14} />
        <span>{quickBarExpanded ? bottomLeft.expandedLabel.replace(/^⌨\s*/, '') : bottomLeft.collapsedLabel.replace(/^⌨\s*/, '')}</span>
      </button>
      <button
        type="button"
        data-no-drag="true"
        data-testid="remote-window-net-stats-pill"
        onClick={() => setNetStatsOpen((v) => !v)}
        style={{
          ...pillBaseStyle,
          left: '50%',
          bottom: layout.shortcutPillBottom,
          transform: imeOpen ? `translate3d(-50%, -${layout.imeLift}px, 0)` : 'translate3d(-50%, 0, 0)',
          background: netStatsOpen ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
          border: netStatsOpen ? '1px solid var(--zterm-panel-accent-border)' : pillBaseStyle.border,
          color: netStatsOpen ? 'var(--zterm-panel-active-text)' : 'var(--zterm-panel-text)',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 12,
          padding: '6px 10px',
        }}
      >
        <RemoteWindowIcon name="network" size={14} />
        <span>{netStats.pillLabel.replace(/^📶\s*/, '')}</span>
      </button>
      {netStatsOpen ? (
        <div
          data-no-drag="true"
          data-testid="remote-window-net-stats-card"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: '50%',
            bottom: layout.inputDockBottom,
            transform: imeOpen ? `translate3d(-50%, -${layout.imeLift}px, 0)` : 'translate3d(-50%, 0, 0)',
            zIndex: 115,
            width: 220,
            padding: '8px 10px',
            borderRadius: 12,
            background: 'var(--zterm-panel-bg)',
            border: '1px solid var(--zterm-panel-border)',
            boxShadow: 'var(--zterm-settings-shadow)',
            color: 'var(--zterm-panel-text)',
            fontSize: 11,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, paddingBottom: 3, borderBottom: '1px solid var(--zterm-panel-border)' }}>
            <span>实时网络状态</span>
            <button type="button" onClick={() => setNetStatsOpen(false)} style={{ background: 'transparent', border: 'none', color: 'var(--zterm-panel-muted)', fontSize: 12, padding: 0 }}>×</button>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ opacity: 0.75 }}>下行</span><span>{netStats.downlinkLabel}</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ opacity: 0.75 }}>上行</span><span>{netStats.uplinkLabel}</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ opacity: 0.75 }}>丢包 / 延迟</span><span>{netStats.lossLabel} · {netStats.rttLabel}</span></div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ opacity: 0.75 }}>帧率 / 分辨率</span><span>{netStats.fpsLabel} · {netStats.resLabel}</span></div>
        </div>
      ) : null}
      <button
        type="button"
        data-no-drag="true"
        data-testid="remote-window-input-fav-toggle-pill"
        aria-label={inputDockExpanded ? '收起输入悬浮面板' : '展开悬浮输入球'}
        onPointerDown={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          orbDragRef.current = {
            pointerId: e.pointerId,
            startClientX: e.clientX,
            startClientY: e.clientY,
            originX: orbPos ? orbPos.x : rect.left,
            originY: orbPos ? orbPos.y : rect.top,
            moved: false,
          };
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        }}
        onPointerMove={(e) => {
          const drag = orbDragRef.current;
          if (!drag || drag.pointerId !== e.pointerId) return;
          const dx = e.clientX - drag.startClientX;
          const dy = e.clientY - drag.startClientY;
          if (!drag.moved && Math.hypot(dx, dy) > 6) {
            drag.moved = true;
          }
          if (drag.moved && typeof window !== 'undefined') {
            const nextX = Math.max(8, Math.min(window.innerWidth - 66, Math.round(drag.originX + dx)));
            const nextY = Math.max(64, Math.min(window.innerHeight - 66, Math.round(drag.originY + dy)));
            setOrbPos({ x: nextX, y: nextY });
          }
        }}
        onPointerUp={(e) => {
          const drag = orbDragRef.current;
          if (!drag || drag.pointerId !== e.pointerId) return;
          orbDragRef.current = null;
          try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
          if (drag.moved) {
            if (typeof window !== 'undefined') {
              const nextX = Math.max(8, Math.min(window.innerWidth - 66, Math.round(drag.originX + (e.clientX - drag.startClientX))));
              const nextY = Math.max(64, Math.min(window.innerHeight - 66, Math.round(drag.originY + (e.clientY - drag.startClientY))));
              try { window.localStorage.setItem('zterm:remote-window-input-orb-pos:v1', JSON.stringify({ x: nextX, y: nextY })); } catch { /* ignore */ }
            }
          } else if (directImeInputRef.current) {
            setInputDockExpanded(false);
            setPcKeyboardOpen(false);
            onRequestKeyboard();
          } else {
            setInputDockExpanded((v) => !v);
          }
        }}
        onPointerCancel={() => { orbDragRef.current = null; }}
        onClick={(e) => {
          // Support keyboard / synthetic test clicks where pointer events did not run.
          if (e.detail === 0) {
            if (directImeInputRef.current) {
              setInputDockExpanded(false);
              setPcKeyboardOpen(false);
              onRequestKeyboard();
            } else {
              setInputDockExpanded((v) => !v);
            }
          }
        }}
        style={{
          position: 'fixed',
          zIndex: 114,
          ...(orbPos
            ? { left: orbPos.x, top: orbPos.y }
            : { right: layout.horizontalInsetPx, bottom: layout.inputPillBottom + (imeOpen ? layout.imeLift : 0) }),
          width: 58,
          height: 58,
          padding: 0,
          borderRadius: 999,
          border: inputDockExpanded
            ? '1px solid var(--zterm-settings-accent-border)'
            : '1px solid var(--zterm-panel-border)',
          background: inputDockExpanded
            ? 'var(--zterm-panel-active)'
            : 'var(--zterm-panel-bg)',
          backdropFilter: 'blur(16px)',
          boxShadow: 'var(--zterm-settings-shadow)',
          color: inputDockExpanded ? 'var(--zterm-settings-accent)' : 'var(--zterm-panel-text)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          touchAction: 'none',
          userSelect: 'none',
        }}
        title="点击展开半透明输入面板，拖动可悬浮在任意位置"
      >
        {inputDockExpanded ? (
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
          </svg>
        ) : (
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            <path d="M8 9h8" />
            <path d="M8 13h5" />
          </svg>
        )}
      </button>
      {quickBarExpanded ? (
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
            right: layout.dockHorizontalInsetPx,
            bottom: layout.quickBarBottom,
            transform: imeOpen ? `translate3d(0, -${layout.imeLift}px, 0)` : undefined,
            pointerEvents: 'none',
            zIndex: 110,
          }}
        >
          <div style={{ pointerEvents: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {quickSlots.length >= 2 ? (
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
                {quickSlots.map((slot) => {
                  const slotTarget = slot.targets[0];
                  if (!slotTarget) return null;
                  const isActive = slot.targets.some((t) => t.streamTargetId === activeTarget.streamTargetId);
                  return (
                    <button
                      key={`qb-slot-${slot.groupId}`}
                      type="button"
                      data-testid={`remote-window-quickbar-slot-${slotTarget.streamTargetId}`}
                      onClick={() => {
                        if (!isActive) onSelectTarget(slotTarget);
                      }}
                      style={{
                        flex: '0 0 auto',
                        minHeight: 28,
                        padding: '3px 10px',
                        borderRadius: 8,
                        border: isActive ? '1px solid var(--zterm-settings-accent-border)' : '1px solid var(--zterm-settings-border)',
                        background: isActive ? 'var(--zterm-skeu-material-active)' : 'var(--zterm-skeu-material)',
                        color: isActive ? 'var(--zterm-settings-accent)' : 'var(--zterm-panel-text)',
                        fontSize: 12,
                        fontWeight: 600,
                        maxWidth: 136,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {slot.favorite ? `★ ${slot.displayTitle}` : slot.displayTitle}
                    </button>
                  );
                })}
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
        </div>
      ) : null}
      {inputDockExpanded ? (() => {
        const winW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 412;
        const winH = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 860;
        const visibleH = Math.max(240, winH - (imeOpen ? layout.imeLift : 0));
        const panelW = Math.max(300, Math.min(440, Math.round(winW - 16)));
        const panelH = measuredInputDockHeightPx > 0 ? measuredInputDockHeightPx : 164;
        const floatingPanelPositionStyle = orbPos
          ? (() => {
              const effectiveOrbY = Math.min(orbPos.y, Math.max(60, visibleH - 66));
              const openBelow = effectiveOrbY < visibleH / 2;
              const rawTop = openBelow ? effectiveOrbY + 64 : effectiveOrbY - panelH - 8;
              const clampedTop = Math.max(58, Math.min(visibleH - panelH - 10, Math.round(rawTop)));
              const rawLeft = orbPos.x + 29 - panelW / 2;
              const clampedLeft = Math.max(8, Math.min(winW - panelW - 8, Math.round(rawLeft)));
              return {
                position: 'fixed' as const,
                left: clampedLeft,
                top: clampedTop,
                width: panelW,
              };
            })()
          : {
              position: 'fixed' as const,
              right: layout.horizontalInsetPx,
              bottom: layout.inputPillBottom + 64 + (imeOpen ? layout.imeLift : 0),
              width: panelW,
            };
        return (
        <div
          ref={inputDockRef}
          data-no-drag="true"
          data-testid="remote-window-input-fav-dock"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            ...floatingPanelPositionStyle,
            zIndex: 113,
            padding: '10px 10px',
            borderRadius: 18,
            background: 'color-mix(in srgb, var(--zterm-panel-bg) 94%, transparent)',
            border: '1px solid var(--zterm-panel-border)',
            boxShadow: 'var(--zterm-settings-shadow)',
            backdropFilter: 'blur(20px)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div data-testid="remote-window-favorite-slots" style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', scrollbarWidth: 'none' }}>
            {quickSlots.map((slot) => {
              const slotTarget = slot.targets[0];
              if (!slotTarget) return null;
              const isActive = slot.targets.some((t) => t.streamTargetId === activeTarget.streamTargetId);
              return (
                <button
                  key={slot.groupId}
                  type="button"
                  data-testid={`remote-window-fav-slot-${slotTarget.streamTargetId}`}
                  onClick={() => {
                    if (!isActive) onSelectTarget(slotTarget);
                  }}
                  style={{
                    flex: '0 0 auto',
                    minHeight: 34,
                    padding: '6px 12px',
                    borderRadius: 11,
                    border: isActive ? '1px solid var(--zterm-settings-accent-border)' : '1px solid rgba(255,255,255,0.14)',
                    background: isActive
                      ? 'linear-gradient(180deg, color-mix(in srgb, var(--zterm-settings-accent) 22%, var(--zterm-skeu-material-active)) 0%, color-mix(in srgb, var(--zterm-settings-accent) 12%, var(--zterm-skeu-material)) 100%)'
                      : 'linear-gradient(180deg, rgba(44, 52, 65, 0.85) 0%, rgba(28, 34, 44, 0.9) 100%)',
                    boxShadow: '0 2px 5px rgba(0,0,0,0.32), inset 0 1px 0 rgba(255,255,255,0.14)',
                    color: isActive ? 'var(--zterm-settings-accent)' : '#f3f6fb',
                    fontSize: 13,
                    fontWeight: 600,
                    maxWidth: 150,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {slot.favorite ? `★ ${slot.displayTitle}` : slot.displayTitle}
                </button>
              );
            })}
            {!inputDockDraft && lastSentDraft ? (
              <button
                type="button"
                data-testid="remote-window-restore-last-draft"
                onClick={() => setInputDockDraft(lastSentDraft)}
                style={{
                  flex: '0 0 auto',
                  padding: '4px 8px',
                  borderRadius: 8,
                  border: '1px solid var(--zterm-settings-accent-border)',
                  background: 'var(--zterm-settings-accent-soft)',
                  color: 'var(--zterm-settings-accent)',
                  fontSize: 11,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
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
                style={{
                  flex: '0 0 auto',
                  marginLeft: 'auto',
                  padding: '4px 8px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: 'rgba(24, 34, 48, 0.85)',
                  color: currentAppGroup.favorite ? '#facc15' : '#cbd5e1',
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                {currentAppGroup.favorite ? '★ 已收藏' : '☆ 收藏'}
              </button>
            ) : null}
          </div>
          {dialogUploadPreviews.length > 0 || dialogTransferStatus ? (
            <div
              data-testid="remote-window-dialog-upload-preview"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                paddingBottom: 4,
                borderBottom: '1px solid rgba(255,255,255,0.1)',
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
                        background: item.status === 'error' ? 'rgba(220, 38, 38, 0.28)' : item.status === 'done' ? 'rgba(22, 163, 74, 0.24)' : 'rgba(59, 130, 246, 0.24)',
                        border: item.status === 'error' ? '1px solid rgba(248, 113, 113, 0.55)' : item.status === 'done' ? '1px solid rgba(74, 222, 128, 0.5)' : '1px solid rgba(96, 165, 250, 0.5)',
                      }}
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
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#f8fafc', whiteSpace: 'nowrap', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}>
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
                        style={{ background: 'transparent', border: 'none', color: '#cbd5e1', fontSize: 12, padding: '0 2px', cursor: 'pointer' }}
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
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
                  void handleDialogPickedImages(files);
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
                  void handleDialogPickedFiles(files);
                }
              }}
            />
            <textarea
              rows={2}
              data-testid="remote-window-standalone-input"
              value={inputDockDraft}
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
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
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
                  style={{
                    flex: '0 0 auto',
                    minHeight: 38,
                    padding: '0 12px',
                    borderRadius: 11,
                    border: '1px solid rgba(255,255,255,0.16)',
                    background: 'linear-gradient(180deg, rgba(46, 54, 68, 0.9) 0%, rgba(28, 34, 44, 0.94) 100%)',
                    boxShadow: '0 2px 5px rgba(0,0,0,0.34), inset 0 1px 0 rgba(255,255,255,0.14)',
                    color: '#f1f5f9',
                    fontSize: 13,
                    fontWeight: 600,
                  }}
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
                  style={{
                    flex: '0 0 auto',
                    minHeight: 38,
                    padding: '0 12px',
                    borderRadius: 11,
                    border: '1px solid rgba(255,255,255,0.16)',
                    background: 'linear-gradient(180deg, rgba(46, 54, 68, 0.9) 0%, rgba(28, 34, 44, 0.94) 100%)',
                    boxShadow: '0 2px 5px rgba(0,0,0,0.34), inset 0 1px 0 rgba(255,255,255,0.14)',
                    color: '#f1f5f9',
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  文件
                </button>
              ) : null}
              <button
                type="button"
                data-testid="remote-window-direct-ime-toggle"
                aria-pressed={directImeInput}
                title="开启后，隐藏悬浮输入框，点击直接弹出输入法直输远端"
                onClick={() => {
                  const next = !directImeInput;
                  setDirectImeInputPersisted(next);
                  if (next) {
                    setInputDockExpanded(false);
                    setPcKeyboardOpen(false);
                    onRequestKeyboard();
                  }
                }}
                style={{
                  flex: '0 0 auto',
                  minHeight: 38,
                  padding: '0 10px',
                  borderRadius: 11,
                  border: directImeInput
                    ? '1px solid var(--zterm-settings-accent-border)'
                    : '1px solid rgba(255,255,255,0.16)',
                  background: directImeInput
                    ? 'var(--zterm-settings-accent-soft)'
                    : 'rgba(28, 34, 44, 0.72)',
                  color: directImeInput ? 'var(--zterm-settings-accent)' : '#94a3b8',
                  fontSize: 12,
                  fontWeight: 600,
                }}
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
                    try {
                      window.localStorage.setItem('zterm:remote-window-auto-collapse-after-send:v1', next ? '1' : '0');
                    } catch { /* ignore */ }
                    return next;
                  });
                }}
                style={{
                  flex: '0 0 auto',
                  minHeight: 38,
                  padding: '0 10px',
                  borderRadius: 11,
                  border: autoCollapseAfterSend
                    ? '1px solid var(--zterm-settings-accent-border)'
                    : '1px solid rgba(255,255,255,0.16)',
                  background: autoCollapseAfterSend
                    ? 'var(--zterm-settings-accent-soft)'
                    : 'rgba(28, 34, 44, 0.72)',
                  color: autoCollapseAfterSend ? 'var(--zterm-settings-accent)' : '#94a3b8',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {autoCollapseAfterSend ? '发后收起✓' : '发后收起'}
              </button>
              <button
                type="button"
                data-testid="remote-window-standalone-send"
                onClick={() => {
                  submitStandaloneText();
                  const el = inputDockRef.current?.querySelector('textarea');
                  if (el) el.style.height = '62px';
                }}
                style={{
                  flex: '0 0 auto',
                  marginLeft: 'auto',
                  minHeight: 38,
                  padding: '0 18px',
                  borderRadius: 11,
                  border: '1px solid var(--zterm-settings-accent-border)',
                  background: 'linear-gradient(180deg, color-mix(in srgb, var(--zterm-settings-accent) 24%, var(--zterm-skeu-material-active)) 0%, color-mix(in srgb, var(--zterm-settings-accent) 14%, var(--zterm-skeu-material)) 100%)',
                  boxShadow: '0 2px 6px rgba(0,0,0,0.36), inset 0 1px 0 rgba(255,255,255,0.16)',
                  color: 'var(--zterm-settings-accent)',
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                发送
              </button>
            </div>
          </div>
        </div>
        );
      })() : null}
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
          border: '1px solid rgba(255,255,255,0.1)',
          background: 'rgba(38, 43, 52, 0.96)',
          color: '#f1f5f9',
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
        const symbolRow: Array<[string, string, string]> = [
          ['-', '-', 'Minus'], ['=', '=', 'Equal'], ['[', '[', 'BracketLeft'], [']', ']', 'BracketRight'],
          ['\\', '\\', 'Backslash'], [';', ';', 'Semicolon'], ["'", "'", 'Quote'], [',', ',', 'Comma'],
          ['.', '.', 'Period'], ['/', '/', 'Slash'],
        ];
        const digitRow = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
        const qRow = ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'];
        const aRow = ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'];
        const zRow = ['Z', 'X', 'C', 'V', 'B', 'N', 'M'];
        const fnRows: Array<Array<[string, string, string]>> = [
          [['Esc', 'Escape', 'Escape'], ['Tab', 'Tab', 'Tab'], ['~ `', '`', 'Backquote'], ['PrtScr', 'PrintScreen', 'PrintScreen'], ['ScrLK', 'ScrollLock', 'ScrollLock'], ['Pause', 'Pause', 'Pause']],
          [['F1', 'F1', 'F1'], ['F2', 'F2', 'F2'], ['F3', 'F3', 'F3'], ['Ins', 'Insert', 'Insert'], ['Home', 'Home', 'Home'], ['PgUp', 'PageUp', 'PageUp']],
          [['F4', 'F4', 'F4'], ['F5', 'F5', 'F5'], ['F6', 'F6', 'F6'], ['Del', 'Delete', 'Delete'], ['End', 'End', 'End'], ['PgDn', 'PageDown', 'PageDown']],
          [['F7', 'F7', 'F7'], ['F8', 'F8', 'F8'], ['F9', 'F9', 'F9'], ['Caps', 'CapsLock', 'CapsLock'], ['▲', 'ArrowUp', 'ArrowUp']],
          [['F10', 'F10', 'F10'], ['F11', 'F11', 'F11'], ['F12', 'F12', 'F12'], ['◀', 'ArrowLeft', 'ArrowLeft'], ['▼', 'ArrowDown', 'ArrowDown'], ['▶', 'ArrowRight', 'ArrowRight']],
        ];
        const PC_VIEWS: ReadonlyArray<'shortcuts' | 'main' | 'fn'> = ['shortcuts', 'main', 'fn'];
        const stepPcView = (delta: -1 | 1) => {
          setPcKeyboardView((cur) => {
            const idx = PC_VIEWS.indexOf(cur);
            const nextIdx = (idx + delta + PC_VIEWS.length) % PC_VIEWS.length;
            return PC_VIEWS[nextIdx]!;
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
        return (
          <div
            ref={pcKeyboardPanelRef}
            data-no-drag="true"
            data-testid="remote-window-pc-keyboard-panel"
            data-pc-keyboard-view={pcKeyboardView}
            onPointerDown={(e) => {
              e.stopPropagation();
              pcSwipeRef.current = { startX: e.clientX, startY: e.clientY, handled: false };
            }}
            onPointerMove={(e) => {
              const swipe = pcSwipeRef.current;
              if (!swipe || swipe.handled) return;
              const dx = e.clientX - swipe.startX;
              const dy = e.clientY - swipe.startY;
              if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.15) {
                swipe.handled = true;
                pcSwipeConsumedAtRef.current = Date.now();
                stepPcView(dx < 0 ? 1 : -1);
              }
            }}
            onPointerUp={() => { pcSwipeRef.current = null; }}
            onPointerCancel={() => { pcSwipeRef.current = null; }}
            onTouchStart={(e) => {
              e.stopPropagation();
              if (e.touches.length === 1) {
                const t = e.touches[0]!;
                pcSwipeRef.current = { startX: t.clientX, startY: t.clientY, handled: false };
              }
            }}
            onTouchMove={(e) => {
              const swipe = pcSwipeRef.current;
              if (!swipe || swipe.handled || e.touches.length !== 1) return;
              const t = e.touches[0]!;
              const dx = t.clientX - swipe.startX;
              const dy = t.clientY - swipe.startY;
              if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.15) {
                swipe.handled = true;
                pcSwipeConsumedAtRef.current = Date.now();
                stepPcView(dx < 0 ? 1 : -1);
              }
            }}
            onTouchEnd={() => { pcSwipeRef.current = null; }}
            onTouchCancel={() => { pcSwipeRef.current = null; }}
            style={{
              position: 'fixed',
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 120,
              background: 'rgba(20, 23, 29, 0.97)',
              borderTop: '1px solid rgba(255,255,255,0.14)',
              padding: '8px 8px calc(10px + env(safe-area-inset-bottom, 0px))',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              color: '#f1f5f9',
              touchAction: 'pan-y',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 4, borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ display: 'flex', gap: 14, paddingLeft: 8 }}>
                {([
                  ['shortcuts', '快捷键'],
                  ['main', '主键盘'],
                  ['fn', '功能键'],
                ] as const).map(([viewKey, label]) => (
                  <button
                    key={viewKey}
                    type="button"
                    onClick={() => setPcKeyboardView(viewKey)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      borderBottom: pcKeyboardView === viewKey ? '2px solid var(--zterm-settings-accent)' : '2px solid transparent',
                      color: pcKeyboardView === viewKey ? 'var(--zterm-settings-accent)' : '#cbd5e1',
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
                <span style={{ fontSize: 10, color: '#64748b' }}>左右滑动切换</span>
                <button
                  type="button"
                  aria-label="关闭电脑键盘"
                  onClick={() => setPcKeyboardOpen(false)}
                  style={{ width: 28, height: 28, borderRadius: 999, border: 'none', background: 'rgba(255,255,255,0.15)', color: '#fff', fontSize: 15, fontWeight: 700 }}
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
                      border: '1px solid rgba(255,255,255,0.1)',
                      background: 'rgba(38, 43, 52, 0.96)',
                      color: '#f1f5f9',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 2,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 700 }}>{card.top}</span>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>{card.bottom}</span>
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <button
                    type="button"
                    onClick={() => setPcComboMode((v) => !v)}
                    style={{ ...keyBtnStyle, flex: '1.35 1 0', fontSize: 12, background: pcComboMode ? 'var(--zterm-settings-accent-soft)' : 'rgba(30, 35, 44, 0.96)', borderColor: pcComboMode ? 'var(--zterm-settings-accent-border)' : 'rgba(255,255,255,0.12)', color: pcComboMode ? 'var(--zterm-settings-accent)' : keyBtnStyle.color }}
                  >
                    {pcComboMode ? '☑ 组合键' : '☐ 组合键'}
                  </button>
                  {(['ctrl', 'shift', 'alt', 'meta'] as const).map((mod) => (
                    <button
                      key={mod}
                      type="button"
                      onClick={() => setPcMods((prev) => ({ ...prev, [mod]: !prev[mod] }))}
                      style={{
                        ...keyBtnStyle,
                        background: pcMods[mod] ? 'var(--zterm-settings-accent-soft)' : keyBtnStyle.background,
                        borderColor: pcMods[mod] ? 'var(--zterm-settings-accent-border)' : 'rgba(255,255,255,0.1)',
                        color: pcMods[mod] ? 'var(--zterm-settings-accent)' : keyBtnStyle.color,
                      }}
                    >
                      {mod === 'ctrl' ? 'Ctrl' : mod === 'shift' ? 'Shift' : mod === 'alt' ? 'Alt' : (isMacHost ? '⌘' : 'Win')}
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
                    background: pcKeyboardView === viewKey ? 'var(--zterm-settings-accent)' : 'rgba(255,255,255,0.22)',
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
