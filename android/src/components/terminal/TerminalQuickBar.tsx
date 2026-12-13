import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFrozenEntryOrder } from "../../lib/frozen-list-order";
import { RemoteWindowQuickBarBody } from "./RemoteWindowQuickBarBody";
import { useQuickBarSwipeGesture } from "./useQuickBarSwipeGesture";
import { useQuickBarTransferActions } from "./useQuickBarTransferActions";
import { useQuickBarClipboard } from "./useQuickBarClipboard";
import { useQuickBarActionDispatcher } from "./useQuickBarActionDispatcher";
import {
  QuickBarBaseActionButton,
  QuickBarTransferToolButton,
} from "./QuickBarActionButtons";
import { QuickBarClipboardAndUploadOverlays } from "./QuickBarClipboardAndUploadOverlays";
import { QuickBarFileBrowserBubble } from "./QuickBarFileBrowserBubble";
import { QuickBarVirtualMicPttButton } from "./QuickBarVirtualMicPttButton";
import {
  QuickActionEditorOverlay,
  type QuickActionEditorInitialRequest,
} from "./QuickActionEditorOverlay";
import { TerminalShortcutEditorOverlay } from "./TerminalShortcutEditorOverlay";
import { FloatingQuickMenuOverlay } from "./FloatingQuickMenuOverlay";
import { encodeTerminalSgrMouseWheel } from "../../lib/terminal-mouse-wheel-sgr";
import type { QuickAction, TerminalShortcutAction } from "../../lib/types";
import {
  FIXED_BUTTON_MIN_WIDTH,
  FIXED_CLUSTER_PADDING_X,
  FLOATING_BUBBLE_MARGIN,
  FLOATING_BUBBLE_SIZE,
  QUICK_BAR_FIXED_COLUMNS,
  QUICK_BAR_ROW_GAP,
  QUICK_BAR_SIDE_PADDING,
  SHORTCUT_ROW_ORDER,
  buildVisibleShortcutRowActions,
  normalizeSequenceForImmediateSend,
  resolveOverlayViewportMetrics,
  type DraftQuickAction,
} from "./terminal-quickbar-helpers";
import { shouldAllowQuickBarShellPointerEvent } from "./terminal-quickbar-shell-guards";
import { resolveTerminalOrientation } from "../../lib/terminal-viewport-metrics";
import { AmbientInput } from "../ambient";
import type { VirtualMicPttKey } from "@zterm/shared/protocol";
import {
  createDefaultRemoteWindowShortcutActions,
  sortRemoteWindowShortcutActions,
  type RemoteWindowShortcutAction,
} from "../../lib/remote-window-shortcut-actions";
import {
  readStoredRemoteWindowShortcutActions,
  writeStoredRemoteWindowShortcutActions,
} from "../../hooks/useRemoteWindowShortcutStorage";
import { RemoteWindowShortcutEditorOverlay } from "./RemoteWindowShortcutEditorOverlay";

export interface TerminalQuickBarProps {
  /** Selects the isolated toolbar projection used by the fullscreen remote window. */
  remoteWindowMode?: boolean;
  /** Hides the inline draft input and collapse button when hosted inside the 4-corner bottom-left dock. */
  shortcutsOnly?: boolean;
  /** Rehomes terminal tools in the shell's bottom-left corner and removes overlapping floating entries. */
  cornerDocked?: boolean;
  pcKeyboardOpen?: boolean;
  onTogglePcKeyboard?: () => void;
  activeSessionId?: string | null;
  quickActions: QuickAction[];
  shortcutActions: TerminalShortcutAction[];
  onSendSequence?: (sequence: string) => void;
  onSendRemoteKeyboardInput?: (input: {
    key: string;
    code: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }) => void;
  onImagePaste?: (sessionId: string, file: File, options?: { clipboardOnly?: boolean }) => Promise<void> | void;
  onFileAttach?: (
    sessionId: string,
    file: File,
    options?: { pasteTarget?: { kind: 'downloads-reveal' } },
  ) => Promise<void> | void;
  fileTransferSupported?: boolean;
  imagePasteSupported?: boolean;
  remoteScreenshotSupported?: boolean;
  onRequestRemoteScreenshot?: (sessionId: string) => Promise<unknown> | void;
  virtualMicSupported?: boolean;
  virtualMicActive?: boolean;
  virtualMicPending?: boolean;
  virtualMicPttActive?: boolean;
  onToggleVirtualMic?: () => void;
  onStartVirtualMicPtt?: (pttKey: VirtualMicPttKey) => void;
  onStopVirtualMicPtt?: () => void;
  keyboardVisible?: boolean;
  keyboardInsetPx?: number;
  onToggleKeyboard?: () => void;
  onQuickActionsChange?: (actions: QuickAction[]) => void;
  onShortcutActionsChange?: (actions: TerminalShortcutAction[]) => void;
  sessionDraft: string;
  onSessionDraftChange?: (value: string) => void;
  onSessionDraftSend?: (value: string) => void;
  onOpenScheduleComposer?: (text: string) => void;
  splitAvailable?: boolean;
  splitVisible?: boolean;
  shellMode?: "inline" | "floating-collapsed";
  collapseAvailable?: boolean;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  currentSplitCount?: number;
  splitCountOptions?: number[];
  onSetSplitCount?: (count: number) => void;
  onToggleSplitLayout?: () => void;
  onCycleSplitPane?: () => void;
  onEditorDomFocusChange?: (active: boolean) => void;
  onMeasuredHeightChange?: (height: number) => void;
  onOpenFileTransfer?: (mode?: "browser" | "sync") => void;
  /** Open the attachment drawer (received/history files). */
  onOpenAttachment?: () => void;
  onToggleDebugOverlay?: () => void;
  debugOverlayVisible?: boolean;
  onToggleAbsoluteLineNumbers?: () => void;
  copyDebugLabel?: string;
  absoluteLineNumbersVisible?: boolean;
  copyModeActive?: boolean;
  onToggleCopyMode?: () => void;
  remoteScreenshotStatus?:
    | "idle"
    | "capturing"
    | "transferring"
    | "preview-ready"
    | "saving"
    | "failed";
  remoteWindowInputActive?: boolean;
  shortcutSmartSort?: boolean;
  shortcutFrequencyMap?: Record<string, number>;
  onShortcutUse?: (shortcutId: string) => void;
  remoteWindowShortcutActions?: RemoteWindowShortcutAction[];
  onRemoteWindowShortcutActionsChange?: (actions: RemoteWindowShortcutAction[]) => void;
}

const TOP_SHORTCUT_EDITOR_ENTRY: { id: string; label: string; sequence: string } = {
  id: "shortcut-editor-top",
  label: "+",
  sequence: "",
};
const BOTTOM_SHORTCUT_EDITOR_ENTRY: { id: string; label: string; sequence: string } = {
  id: "shortcut-editor-bottom",
  label: "+",
  sequence: "",
};
const QUICKBAR_COLLAPSED_BOTTOM_GESTURE_GUARD_PX =
  FLOATING_BUBBLE_SIZE + FLOATING_BUBBLE_MARGIN * 2;
const QUICKBAR_COLLAPSED_REVEAL_SURFACE_HEIGHT_PX =
  QUICKBAR_COLLAPSED_BOTTOM_GESTURE_GUARD_PX * 2;

export const REMOTE_SCREENSHOT_STATUS_LABEL_TABLE: Readonly<Record<string, string>> = {
  capturing: "截图中",
  transferring: "传图中",
  "preview-ready": "预览中",
  saving: "保存中",
  failed: "截图失败",
  idle: "截图",
};

function TerminalQuickBarComponent({
  remoteWindowMode = false,
  shortcutsOnly = false,
  cornerDocked = false,
  pcKeyboardOpen = false,
  onTogglePcKeyboard,
  activeSessionId,
  quickActions,
  shortcutActions,
  keyboardVisible = false,
  keyboardInsetPx = 0,
  onImagePaste,
  onFileAttach,
  fileTransferSupported = true,
  imagePasteSupported = true,
  remoteScreenshotSupported = true,
  onRequestRemoteScreenshot,
  virtualMicSupported = false,
  virtualMicActive = false,
  virtualMicPending = false,
  virtualMicPttActive = false,
  onToggleVirtualMic,
  onStartVirtualMicPtt,
  onStopVirtualMicPtt,
  onToggleKeyboard,
  onQuickActionsChange,
  onShortcutActionsChange,
  onSendSequence,
  onSendRemoteKeyboardInput,
  sessionDraft,
  onSessionDraftChange,
  onSessionDraftSend,
  onOpenScheduleComposer,
  splitAvailable = false,
  splitVisible = false,
  shellMode = "inline",
  collapseAvailable = false,
  collapsed = false,
  onCollapsedChange,
  currentSplitCount = splitVisible ? 2 : 1,
  splitCountOptions = [],
  onSetSplitCount,
  onToggleSplitLayout,
  onCycleSplitPane,
  onEditorDomFocusChange,
  onMeasuredHeightChange,
  onOpenFileTransfer,
  onOpenAttachment,
  onToggleDebugOverlay,
  debugOverlayVisible,
  onToggleAbsoluteLineNumbers,
  copyDebugLabel,
  absoluteLineNumbersVisible,
  copyModeActive = false,
  onToggleCopyMode,
  remoteScreenshotStatus = "idle",
  remoteWindowInputActive = false,
  shortcutSmartSort = false,
  shortcutFrequencyMap,
  onShortcutUse,
  remoteWindowShortcutActions,
  onRemoteWindowShortcutActionsChange,
}: TerminalQuickBarProps) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorRequest, setEditorRequest] =
    useState<QuickActionEditorInitialRequest | null>(null);
  const [shortcutEditorOpen, setShortcutEditorOpen] = useState(false);
  const [floatingMenuOpen, setFloatingMenuOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const {
    clipboardHistory,
    clipboardBusy,
    clipboardError,
    captureSystemClipboard,
    handleClipboardPaste,
  } = useQuickBarClipboard({ onSendSequence });
  const normalizedSplitCountOptions = useMemo(
    () =>
      Array.from(
        new Set(
          splitCountOptions.filter(
            (count) => Number.isFinite(count) && count >= 1,
          ),
        ),
      ).sort((a, b) => a - b),
    [splitCountOptions],
  );
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingFileAttachModeRef = useRef<"attach" | "downloads-reveal">("attach");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const floatingPanelRef = useRef<HTMLDivElement | null>(null);
  const domEditorFocusTimerRef = useRef<number | null>(null);
  const quickInputTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const quickInputSessionIdRef = useRef<string | null>(activeSessionId || null);
  const quickInputDirtyRef = useRef(false);
  const quickInputValueRef = useRef(sessionDraft || "");
  const [quickInputValue, setQuickInputValue] = useState(sessionDraft || "");
  const [landscape, setLandscape] = useState(
    () => resolveTerminalOrientation() === "landscape",
  );

  const [localRemoteWindowShortcuts, setLocalRemoteWindowShortcuts] = useState<RemoteWindowShortcutAction[]>(
    () => readStoredRemoteWindowShortcutActions(),
  );
  // Freeze smart-sorted shortcut order on entry so tapping a shortcut never jumps
  // buttons under the user's thumb; re-sort only when smart-sort mode itself toggles.
  const remoteWindowShortcutBase = remoteWindowShortcutActions ?? localRemoteWindowShortcuts;
  const resolvedRemoteWindowShortcuts = useFrozenEntryOrder(
    remoteWindowShortcutBase,
    (action) => action.id,
    (left, right) => {
      if (shortcutSmartSort && shortcutFrequencyMap) {
        const lf = shortcutFrequencyMap[left.id] || 0;
        const rf = shortcutFrequencyMap[right.id] || 0;
        if (lf !== rf) return rf - lf;
      }
      return left.order - right.order;
    },
    shortcutSmartSort ? 'smart' : 'manual',
  );

  const persistRemoteWindowShortcuts = useCallback((nextActions: RemoteWindowShortcutAction[]) => {
    const sorted = sortRemoteWindowShortcutActions(nextActions);
    if (onRemoteWindowShortcutActionsChange) {
      onRemoteWindowShortcutActionsChange(sorted);
      return;
    }
    setLocalRemoteWindowShortcuts(writeStoredRemoteWindowShortcutActions(sorted));
  }, [onRemoteWindowShortcutActionsChange]);

  const resetRemoteWindowShortcuts = useCallback(() => {
    persistRemoteWindowShortcuts(createDefaultRemoteWindowShortcutActions());
  }, [persistRemoteWindowShortcuts]);

  const sortedQuickActions = useMemo(
    () => quickActions.slice().sort((a, b) => a.order - b.order),
    [quickActions],
  );
  const sortedShortcutActions = useFrozenEntryOrder(
    shortcutActions,
    (action) => action.id,
    (left, right) => {
      if (left.row !== right.row) {
        return (
          SHORTCUT_ROW_ORDER.indexOf(left.row) -
          SHORTCUT_ROW_ORDER.indexOf(right.row)
        );
      }
      if (shortcutSmartSort && shortcutFrequencyMap) {
        const lf = shortcutFrequencyMap[left.id] || 0;
        const rf = shortcutFrequencyMap[right.id] || 0;
        if (lf !== rf) return rf - lf;
      }
      return left.order - right.order;
    },
    shortcutSmartSort ? 'smart' : 'manual',
  );
  const floatingPanelBottomPx = 124;
  const [overlayViewportMetrics, setOverlayViewportMetrics] = useState(() =>
    resolveOverlayViewportMetrics(keyboardInsetPx),
  );
  const overlaySheetHeightStyle =
    overlayViewportMetrics.sheetHeightPx !== null
      ? `${overlayViewportMetrics.sheetHeightPx}px`
      : "calc(100dvh - 16px)";
  const overlayBottomInsetStyle = `${overlayViewportMetrics.bottomInsetPx}px`;
  const persistQuickInputValue = useCallback(
    (nextValue: string) => {
      quickInputDirtyRef.current = true;
      quickInputValueRef.current = nextValue;
      setQuickInputValue(nextValue);
      onSessionDraftChange?.(nextValue);
    },
    [onSessionDraftChange],
  );

  useEffect(() => {
    quickInputValueRef.current = quickInputValue;
    if ((sessionDraft || "") === quickInputValue) {
      quickInputDirtyRef.current = false;
    }
  }, [quickInputValue, sessionDraft]);

  useEffect(() => {
    const nextSessionId = activeSessionId || null;
    const nextPersistedValue = sessionDraft || "";
    const sessionChanged = quickInputSessionIdRef.current !== nextSessionId;
    quickInputSessionIdRef.current = nextSessionId;
    const quickInputFocused =
      typeof document !== "undefined" &&
      document.activeElement === quickInputTextareaRef.current;

    if (sessionChanged) {
      quickInputDirtyRef.current = false;
      quickInputValueRef.current = nextPersistedValue;
      setQuickInputValue(nextPersistedValue);
      return;
    }

    if (
      !quickInputFocused ||
      !quickInputDirtyRef.current ||
      nextPersistedValue === quickInputValueRef.current
    ) {
      quickInputValueRef.current = nextPersistedValue;
      setQuickInputValue((current) =>
        current === nextPersistedValue ? current : nextPersistedValue,
      );
      if (nextPersistedValue === quickInputValueRef.current) {
        quickInputDirtyRef.current = false;
      }
    }
  }, [activeSessionId, sessionDraft]);

  const sendSessionDraft = () => {
    const payload = normalizeSequenceForImmediateSend(
      quickInputValueRef.current,
    );
    if (!payload) {
      return;
    }
    quickInputDirtyRef.current = false;
    quickInputValueRef.current = "";
    setQuickInputValue("");
    onSessionDraftChange?.("");
    onSessionDraftSend?.(payload);
  };

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(message);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMessage(null);
    }, 1500);
  }, []);

  const openShortcutEditor = useCallback(() => {
    setFloatingMenuOpen(false);
    setShortcutEditorOpen(true);
  }, []);

  const {
    repeatingActionId,
    suppressKeyboardClickRef,
    suppressActionClickRef,
    tmuxCopyPressActiveRef,
    tmuxCopySuppressClickRef,
    repeatLongPressTimerRef,
    pressedRepeatableActionIdRef,
    clearRepeatLongPressTimer,
    stopRepeatingAction,
    isRemoteWindowTerminalOnlyAction,
    triggerActionSequence,
    isRepeatableAction,
    triggerCopyModeFromPressStart,
    finishCopyModePress,
    startRepeatingAction,
  } = useQuickBarActionDispatcher({
    activeSessionId,
    remoteWindowInputActive,
    remoteScreenshotSupported,
    virtualMicSupported,
    onToggleKeyboard,
    onToggleCopyMode,
    onToggleDebugOverlay,
    onToggleAbsoluteLineNumbers,
    onOpenAttachment,
    onSetSplitCount,
    onToggleSplitLayout,
    onToggleVirtualMic,
    onRequestRemoteScreenshot,
    onSendSequence,
    onShortcutUse,
    handleClipboardPaste,
    openShortcutEditor,
    showToast,
  });

  const openEditor = useCallback(
    (
      mode: "list" | "create" | "edit" = "list",
      action?: DraftQuickAction,
    ) => {
      setFloatingMenuOpen(false);
      setEditorRequest({ mode, action });
      setEditorOpen(true);
    },
    [],
  );

  const closeEditor = useCallback(() => {
    setEditorOpen(false);
    setEditorRequest(null);
  }, []);

  const closeShortcutEditor = useCallback(() => {
    onEditorDomFocusChange?.(false);
    setShortcutEditorOpen(false);
  }, [onEditorDomFocusChange]);

  const screenshotToolLabel = REMOTE_SCREENSHOT_STATUS_LABEL_TABLE[remoteScreenshotStatus] ?? "截图";

  const {
    imageUploadBatch,
    clipboardSheetOpen,
    setClipboardSheetOpen,
    clipboardDraftText,
    setClipboardDraftText,
    clipboardSending,
    handleSendClipboardText,
    startImagePicker,
    handleImagePickerButtonClick,
    handleImageInputChange,
    handleFilePickerButtonClick,
    handleSendFileRevealButtonClick,
    handleSyncSheetButtonClick,
  } = useQuickBarTransferActions({
    activeSessionId,
    keyboardVisible,
    fileTransferSupported,
    imageInputRef,
    fileInputRef,
    pendingFileAttachModeRef,
    onImagePaste,
    onOpenFileTransfer,
    showToast,
  });

  const transferToolActions = useMemo(
    () => [
      {
        id: "file-picker-button",
        label: "文件",
        onClick: handleFilePickerButtonClick,
        supported: fileTransferSupported,
      },
      {
        id: "send-file-reveal-button",
        label: "发文件",
        onClick: handleSendFileRevealButtonClick,
        supported: fileTransferSupported,
      },
      {
        id: "image-picker-button",
        label: "图片",
        onClick: handleImagePickerButtonClick,
        supported: imagePasteSupported,
      },
      {
        id: "clipboard-tool-button",
        label: "剪贴板",
        onClick: () => setClipboardSheetOpen(true),
        supported: imagePasteSupported,
      },
      {
        id: "sync-sheet-button",
        label: "同步",
        onClick: handleSyncSheetButtonClick,
        supported: fileTransferSupported,
      },
    ],
    [
      handleFilePickerButtonClick,
      handleSendFileRevealButtonClick,
      handleImagePickerButtonClick,
      handleSyncSheetButtonClick,
      fileTransferSupported,
      imagePasteSupported,
    ],
  );

  const virtualMicToolLabel = virtualMicActive
    ? "麦·开"
    : virtualMicPending
      ? "麦…"
      : "麦·关";
  const toolRowActions = useMemo(
    () => [
      { id: "virtual-mic", label: virtualMicToolLabel, sequence: "" },
      { id: "remote-screenshot", label: screenshotToolLabel, sequence: "" },
      { id: "line-numbers", label: "行号", sequence: "" },
      { id: "debug-overlay", label: "状态", sequence: "" },
    ],
    [screenshotToolLabel, virtualMicToolLabel],
  );
  const splitToolActions = useMemo(() => {
    if (cornerDocked) {
      return [];
    }
    if (!splitAvailable) {
      return [];
    }
    if (normalizedSplitCountOptions.length > 0) {
      return normalizedSplitCountOptions.map((count) => ({
        id: `split-count-${count}`,
        label:
          count === currentSplitCount ? `${count} 分屏 ✓` : `${count} 分屏`,
        sequence: "",
      }));
    }
    return [
      {
        id: "split-toggle",
        label: splitVisible ? "关闭分屏" : "开启分屏",
        sequence: "",
      },
    ];
  }, [
    cornerDocked,
    currentSplitCount,
    normalizedSplitCountOptions,
    splitAvailable,
    splitVisible,
  ]);

  const topFixedActions = useMemo(
    () => [
      { id: "tmux-copy", label: "拷贝", sequence: "" },
      { id: "arrow-up", label: "↑", sequence: "\x1b[A" },
      { id: "keyboard", label: "键盘", sequence: "" },
    ],
    [],
  );

  const bottomFixedActions = useMemo(
    () => [
      { id: "arrow-left", label: "←", sequence: "\x1b[D" },
      { id: "arrow-down", label: "↓", sequence: "\x1b[B" },
      { id: "arrow-right", label: "→", sequence: "\x1b[C" },
    ],
    [],
  );

  const [topScrollActions, bottomScrollActions] = useMemo(() => {
    const consumedSequences = new Set<string>();
    return [
      buildVisibleShortcutRowActions(
        "top-scroll",
        sortedShortcutActions,
        consumedSequences,
      ),
      buildVisibleShortcutRowActions(
        "bottom-scroll",
        sortedShortcutActions,
        consumedSequences,
      ),
    ];
  }, [sortedShortcutActions]);
  const mergedScrollActions = useMemo(
    () => [...topScrollActions, ...bottomScrollActions],
    [bottomScrollActions, topScrollActions],
  );

  useEffect(() => {
    if (shellMode !== "floating-collapsed") {
      return;
    }
    setFloatingMenuOpen(false);
  }, [shellMode]);

  const scrollTrackShellStyle = {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    overflow: "hidden",
    backgroundColor: "transparent",
  } as const;

  const fixedClusterStyle = {
    display: "grid",
    gridTemplateColumns: `repeat(${QUICK_BAR_FIXED_COLUMNS}, minmax(${FIXED_BUTTON_MIN_WIDTH}px, 1fr))`,
    gap: `${QUICK_BAR_ROW_GAP}px`,
    flexShrink: 0,
    alignItems: "center",
    padding: `2px ${FIXED_CLUSTER_PADDING_X}px`,
    borderRadius: "12px",
    border: "1px solid var(--zterm-panel-border)",
    width: `${QUICK_BAR_FIXED_COLUMNS * FIXED_BUTTON_MIN_WIDTH + (QUICK_BAR_FIXED_COLUMNS - 1) * QUICK_BAR_ROW_GAP + FIXED_CLUSTER_PADDING_X * 2}px`,
  } as const;

  const scrollTrackStyle = {
    width: "100%",
    minWidth: 0,
    display: "flex",
    gap: `${QUICK_BAR_ROW_GAP}px`,
    overflowX: "auto",
    overflowY: "hidden",
    WebkitOverflowScrolling: "touch",
    touchAction: "pan-x",
    scrollbarWidth: "none",
    padding: "3px 4px",
  } as const;

  useEffect(() => {
    if (!floatingMenuOpen || typeof document === "undefined") {
      return;
    }

    const closeIfOutside = (event: PointerEvent | MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (floatingPanelRef.current?.contains(target)) {
        return;
      }
      setFloatingMenuOpen(false);
    };

    document.addEventListener("pointerdown", closeIfOutside, true);
    return () => {
      document.removeEventListener("pointerdown", closeIfOutside, true);
    };
  }, [floatingMenuOpen]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const syncLandscape = () => {
      setLandscape(resolveTerminalOrientation() === "landscape");
    };
    syncLandscape();
    window.addEventListener("resize", syncLandscape);
    window.visualViewport?.addEventListener("resize", syncLandscape);
    return () => {
      window.removeEventListener("resize", syncLandscape);
      window.visualViewport?.removeEventListener("resize", syncLandscape);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const syncOverlayViewportMetrics = () => {
      const nextMetrics = resolveOverlayViewportMetrics(keyboardInsetPx);
      setOverlayViewportMetrics((current) =>
        current.sheetHeightPx === nextMetrics.sheetHeightPx &&
        current.bottomInsetPx === nextMetrics.bottomInsetPx
          ? current
          : nextMetrics,
      );
    };

    syncOverlayViewportMetrics();
    window.addEventListener("resize", syncOverlayViewportMetrics);
    window.visualViewport?.addEventListener(
      "resize",
      syncOverlayViewportMetrics,
    );
    window.visualViewport?.addEventListener(
      "scroll",
      syncOverlayViewportMetrics,
    );

    return () => {
      window.removeEventListener("resize", syncOverlayViewportMetrics);
      window.visualViewport?.removeEventListener(
        "resize",
        syncOverlayViewportMetrics,
      );
      window.visualViewport?.removeEventListener(
        "scroll",
        syncOverlayViewportMetrics,
      );
    };
  }, [keyboardInsetPx]);

  useEffect(
    () => () => {
      if (domEditorFocusTimerRef.current !== null) {
        window.clearTimeout(domEditorFocusTimerRef.current);
        domEditorFocusTimerRef.current = null;
      }
    },
    [],
  );

  const renderBaseActionButton = (
    action: { id: string; label: string; sequence: string },
    options?: { fixed?: boolean; compact?: boolean; ariaLabel?: string },
  ) => (
    <QuickBarBaseActionButton
      key={action.id}
      action={action}
      fixed={options?.fixed}
      compact={options?.compact}
      ariaLabel={options?.ariaLabel}
      repeatingActionId={repeatingActionId}
      remoteScreenshotSupported={remoteScreenshotSupported}
      remoteScreenshotStatus={remoteScreenshotStatus}
      virtualMicSupported={virtualMicSupported}
      virtualMicActive={virtualMicActive}
      virtualMicPending={virtualMicPending}
      keyboardVisible={keyboardVisible}
      copyModeActive={copyModeActive}
      debugOverlayVisible={Boolean(debugOverlayVisible)}
      absoluteLineNumbersVisible={Boolean(absoluteLineNumbersVisible)}
      isRemoteWindowTerminalOnlyAction={isRemoteWindowTerminalOnlyAction}
      isRepeatableAction={isRepeatableAction}
      triggerCopyModeFromPressStart={triggerCopyModeFromPressStart}
      finishCopyModePress={finishCopyModePress}
      clearRepeatLongPressTimer={clearRepeatLongPressTimer}
      startRepeatingAction={startRepeatingAction}
      stopRepeatingAction={stopRepeatingAction}
      triggerActionSequence={triggerActionSequence}
      onToggleKeyboard={onToggleKeyboard}
      suppressKeyboardClickRef={suppressKeyboardClickRef}
      suppressActionClickRef={suppressActionClickRef}
      tmuxCopyPressActiveRef={tmuxCopyPressActiveRef}
      tmuxCopySuppressClickRef={tmuxCopySuppressClickRef}
      repeatLongPressTimerRef={repeatLongPressTimerRef}
      pressedRepeatableActionIdRef={pressedRepeatableActionIdRef}
    />
  );

  const renderTransferToolButton = (
    action: { id: string; label: string; onClick: () => void; supported?: boolean },
    options?: { compact?: boolean },
  ) => (
    <QuickBarTransferToolButton
      key={action.id}
      action={action}
      compact={options?.compact}
    />
  );

  const shellCollapsed =
    !cornerDocked && (shellMode === "floating-collapsed" || collapsed) &&
    !floatingMenuOpen &&
    !editorOpen &&
    !shortcutEditorOpen;

  useEffect(() => {
    const host = rootRef.current;
    if (!host) {
      return;
    }

    const syncHeight = () => {
      if (shellCollapsed) {
        onMeasuredHeightChange?.(0);
        return;
      }
      const measuredPx = Math.max(
        0,
        Math.round(
          host.getBoundingClientRect().height || host.offsetHeight || 0,
        ),
      );
      // Keyboard lift is applied by TerminalQuickBarShell outside this component.
      // Report only this quickbar chrome height so the stage can reserve it once.
      onMeasuredHeightChange?.(measuredPx);
    };

    syncHeight();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncHeight) : null;
    observer?.observe(host);
    window.addEventListener("resize", syncHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncHeight);
    };
  }, [keyboardInsetPx, keyboardVisible, onMeasuredHeightChange, shellCollapsed]);

  const blockShellEvent = (event: React.SyntheticEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      event.type.startsWith("touch") &&
      target?.closest('[data-quickbar-pan-surface="true"]')
    ) {
      return;
    }
    if (shouldAllowQuickBarShellPointerEvent(target)) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
  };

  const {
    handleQuickBarRowsTouchStart,
    handleQuickBarRowsTouchMove,
    handleQuickBarRowsTouchEnd,
    resetQuickBarRowsGesture,
    handleCollapsedRevealTouchStart,
    handleCollapsedRevealTouchMove,
    handleCollapsedRevealTouchEnd,
    resetCollapsedRevealGesture,
  } = useQuickBarSwipeGesture({
    rootRef,
    collapseAvailable: cornerDocked ? false : collapseAvailable,
    collapsed,
    onCollapsedChange,
  });

  return (
    <div
      ref={rootRef}
      className="zterm-neo-quickbar"
      data-quickbar-surface={shellCollapsed || floatingMenuOpen ? "transparent" : "expanded"}
      onFocusCapture={(event) => {
        const target = event.target as HTMLElement | null;
        if (!target) {
          return;
        }
        if (target instanceof HTMLInputElement && target.type === "file") {
          return;
        }
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement
        ) {
          onEditorDomFocusChange?.(true);
        }
      }}
      onBlurCapture={() => {
        if (domEditorFocusTimerRef.current !== null) {
          window.clearTimeout(domEditorFocusTimerRef.current);
        }
        domEditorFocusTimerRef.current = window.setTimeout(() => {
          domEditorFocusTimerRef.current = null;
          const activeElement = document.activeElement;
          const stillFocused =
            (rootRef.current?.contains(activeElement) ||
              (activeElement instanceof HTMLElement &&
                activeElement.closest('[data-testid="shortcut-editor-overlay"]') !== null)) &&
            (activeElement instanceof HTMLInputElement ||
              activeElement instanceof HTMLTextAreaElement) &&
            !(
              activeElement instanceof HTMLInputElement &&
              activeElement.type === "file"
            );
          onEditorDomFocusChange?.(Boolean(stillFocused));
        }, 0);
      }}
      onPointerDownCapture={(event) => {
        if (!remoteWindowMode) {
          blockShellEvent(event);
        }
      }}
      onTouchStartCapture={(event) => {
        if (!remoteWindowMode) {
          blockShellEvent(event);
        }
      }}
      onMouseDownCapture={(event) => {
        if (!remoteWindowMode) {
          blockShellEvent(event);
        }
      }}
      onClickCapture={(event) => {
        if (!remoteWindowMode) {
          blockShellEvent(event);
        }
      }}
      style={remoteWindowMode ? undefined : {
        padding: shellCollapsed
          ? "0"
          : floatingMenuOpen
            ? "0"
            : "8px 0 calc(env(safe-area-inset-bottom, 0px) + 6px)",
        position: "relative",
        backgroundColor:
          shellCollapsed || floatingMenuOpen ? "transparent" : "var(--zterm-panel-bg)",
        borderTop:
          shellCollapsed || floatingMenuOpen
            ? "none"
            : "1px solid var(--zterm-panel-border)",
      }}
    >
      {remoteWindowMode ? (
        <RemoteWindowQuickBarBody
          activeSessionId={activeSessionId}
          shortcutsOnly={shortcutsOnly}
          pcKeyboardOpen={pcKeyboardOpen}
          onTogglePcKeyboard={onTogglePcKeyboard}
          onMeasuredHeightChange={onMeasuredHeightChange}
          onSendSequence={onSendSequence}
          onSendRemoteKeyboardInput={onSendRemoteKeyboardInput}
          onSessionDraftSend={onSessionDraftSend}
          onToggleKeyboard={onToggleKeyboard}
          keyboardVisible={keyboardVisible}
          keyboardInsetPx={keyboardInsetPx}
          onImagePaste={onImagePaste}
          onFileAttach={onFileAttach}
          fileTransferSupported={fileTransferSupported}
          imagePasteSupported={imagePasteSupported}
          shortcutItems={resolvedRemoteWindowShortcuts}
          onShortcutUse={onShortcutUse}
          onOpenShortcutEditor={openShortcutEditor}
          onPastePhoneClipboard={() => { void handleClipboardPaste(); }}
        />
      ) : (
      <>
      <AmbientInput
        ref={imageInputRef}
        type="file"
        disabled={!imagePasteSupported}
        accept="image/*"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        style={{
          position: "absolute",
          width: "1px",
          height: "1px",
          padding: 0,
          margin: "-1px",
          overflow: "hidden",
          clip: "rect(0, 0, 0, 0)",
          whiteSpace: "nowrap",
          border: 0,
          opacity: 0,
          pointerEvents: "none",
        }}
        onChange={handleImageInputChange}
      />
      <AmbientInput
        ref={fileInputRef}
        type="file"
        disabled={!fileTransferSupported}
        tabIndex={-1}
        aria-hidden="true"
        style={{
          position: "absolute",
          width: "1px",
          height: "1px",
          padding: 0,
          margin: "-1px",
          overflow: "hidden",
          clip: "rect(0, 0, 0, 0)",
          whiteSpace: "nowrap",
          border: 0,
          opacity: 0,
          pointerEvents: "none",
        }}
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.currentTarget.value = "";
          if (!file) {
            return;
          }
          const targetSessionId = activeSessionId || null;
          if (!targetSessionId) {
            showToast("当前没有可用的目标 session");
            return;
          }
          const attachMode = pendingFileAttachModeRef.current;
          pendingFileAttachModeRef.current = "attach";
          try {
            if (attachMode === "downloads-reveal") {
              await onFileAttach?.(targetSessionId, file, { pasteTarget: { kind: "downloads-reveal" } });
              showToast("已发送到远端下载目录并打开定位");
            } else {
              await onFileAttach?.(targetSessionId, file);
            }
          } catch (error) {
            showToast(error instanceof Error ? `传文件失败：${error.message}` : "传文件失败");
          }
        }}
      />
      <QuickActionEditorOverlay
        open={editorOpen}
        quickActions={quickActions}
        initialRequest={editorRequest}
        overlayBottomInsetStyle={overlayBottomInsetStyle}
        overlaySheetHeightStyle={overlaySheetHeightStyle}
        onQuickActionsChange={onQuickActionsChange}
        onClose={closeEditor}
      />
      </>
      )}

      <RemoteWindowShortcutEditorOverlay
        open={remoteWindowMode && shortcutEditorOpen}
        actions={sortRemoteWindowShortcutActions(remoteWindowShortcutActions ?? localRemoteWindowShortcuts)}
        onChange={persistRemoteWindowShortcuts}
        onReset={resetRemoteWindowShortcuts}
        onClose={closeShortcutEditor}
        overlayBottomInsetStyle={overlayBottomInsetStyle}
        overlaySheetHeightStyle={overlaySheetHeightStyle}
      />

      <TerminalShortcutEditorOverlay
        open={!remoteWindowMode && shortcutEditorOpen}
        shortcutActions={shortcutActions}
        overlayBottomInsetStyle={overlayBottomInsetStyle}
        overlaySheetHeightStyle={overlaySheetHeightStyle}
        onShortcutActionsChange={onShortcutActionsChange}
        onClose={closeShortcutEditor}
      />

      {!remoteWindowMode && (
      <>
      <FloatingQuickMenuOverlay
        open={floatingMenuOpen && !editorOpen}
        activeSessionId={activeSessionId}
        keyboardInsetPx={keyboardInsetPx}
        floatingPanelRef={floatingPanelRef}
        floatingPanelBottomPx={floatingPanelBottomPx}
        setFloatingMenuOpen={setFloatingMenuOpen}
        quickInputTextareaRef={quickInputTextareaRef}
        quickInputValueRef={quickInputValueRef}
        quickInputValue={quickInputValue}
        persistQuickInputValue={persistQuickInputValue}
        sendSessionDraft={sendSessionDraft}
        openEditor={openEditor}
        sortedQuickActions={sortedQuickActions}
        onSendSequence={onSendSequence}
        showToast={showToast}
        isRemoteWindowTerminalOnlyAction={isRemoteWindowTerminalOnlyAction}
        captureSystemClipboard={captureSystemClipboard}
        clipboardBusy={clipboardBusy}
        clipboardError={clipboardError}
        clipboardHistory={clipboardHistory}
        copyDebugLabel={copyDebugLabel}
        splitAvailable={splitAvailable}
        splitVisible={splitVisible}
        currentSplitCount={currentSplitCount}
        normalizedSplitCountOptions={normalizedSplitCountOptions}
        onSetSplitCount={onSetSplitCount}
        onToggleSplitLayout={onToggleSplitLayout}
        onCycleSplitPane={onCycleSplitPane}
        onOpenScheduleComposer={onOpenScheduleComposer}
      />
      <QuickBarFileBrowserBubble
        visible={!cornerDocked && !editorOpen && !shortcutEditorOpen}
        collapsed={collapsed}
        keyboardInsetPx={keyboardInsetPx}
        fileTransferSupported={fileTransferSupported}
        onOpenFileBrowser={() => {
          setFloatingMenuOpen(false);
          onOpenFileTransfer?.("browser");
        }}
      />

      {shellMode === "inline" && !shellCollapsed && !floatingMenuOpen && (
        <div
          data-testid="terminal-quickbar-shell-rows"
          data-quickbar-pan-surface="true"
          onTouchStart={handleQuickBarRowsTouchStart}
          onTouchMove={handleQuickBarRowsTouchMove}
          onTouchEnd={handleQuickBarRowsTouchEnd}
          onTouchCancel={resetQuickBarRowsGesture}
          style={{ position: "relative", touchAction: "pan-y" }}
        >
          <QuickBarVirtualMicPttButton
            active={virtualMicActive}
            supported={virtualMicSupported}
            pttActive={virtualMicPttActive}
            onStartPtt={onStartVirtualMicPtt}
            onStopPtt={onStopVirtualMicPtt}
          />
          {landscape ? (
            <>
              <div
                data-quickbar-shell-row="true"
                style={{
                  minHeight: "40px",
                  display: "flex",
                  alignItems: "stretch",
                  gap: `${QUICK_BAR_ROW_GAP}px`,
                  padding: `0 ${QUICK_BAR_SIDE_PADDING}px`,
                  marginBottom: `${QUICK_BAR_ROW_GAP}px`,
                }}
              >
                <div
                  data-testid="quickbar-fixed-cluster-top"
                  data-quickbar-fixed-cluster="true"
                  style={fixedClusterStyle}
                >
                  {topFixedActions.filter((action) => !cornerDocked || action.id !== 'keyboard').map((action) =>
                    renderBaseActionButton(action, {
                      fixed: true,
                      compact: true,
                    }),
                  )}
                </div>
                <div style={scrollTrackShellStyle}>
                  <div
                    data-quickbar-scroll-track="true"
                    style={scrollTrackStyle}
                  >
                    {mergedScrollActions.map((action) =>
                      renderBaseActionButton(action, { compact: true }),
                    )}
                    {renderBaseActionButton(TOP_SHORTCUT_EDITOR_ENTRY, {
                      compact: true,
                      ariaLabel: "编辑第一行快捷按钮",
                    })}
                    {renderBaseActionButton(BOTTOM_SHORTCUT_EDITOR_ENTRY, {
                      compact: true,
                      ariaLabel: "编辑第二行快捷按钮",
                    })}
                  </div>
                </div>
              </div>

              <div
                data-quickbar-shell-row="true"
                style={{
                  minHeight: "40px",
                  display: "flex",
                  alignItems: "stretch",
                  gap: `${QUICK_BAR_ROW_GAP}px`,
                  padding: `2px ${QUICK_BAR_SIDE_PADDING}px 4px`,
                  backgroundColor: "color-mix(in srgb, var(--amb-panel-text) 2%, transparent)",
                }}
              >
                <div
                  data-testid="quickbar-fixed-cluster-bottom"
                  data-quickbar-fixed-cluster="true"
                  style={fixedClusterStyle}
                >
                  {bottomFixedActions.map((action) =>
                    renderBaseActionButton(action, {
                      fixed: true,
                      compact: true,
                    }),
                  )}
                </div>
                <div style={scrollTrackShellStyle}>
                  <div
                    data-testid="quickbar-tool-row"
                    data-quickbar-scroll-track="true"
                    style={scrollTrackStyle}
                  >
                    {renderBaseActionButton(
                      { id: "terminal-scroll-up", label: "↑滚", sequence: encodeTerminalSgrMouseWheel("up", 1, 1) },
                      { compact: true },
                    )}
                    {renderBaseActionButton(
                      { id: "terminal-scroll-down", label: "↓滚", sequence: encodeTerminalSgrMouseWheel("down", 1, 1) },
                      { compact: true },
                    )}
                    {renderBaseActionButton(
                      { id: "attachment-drawer", label: "📎", sequence: "" },
                      { compact: true },
                    )}
                    {splitToolActions.map((action) =>
                      renderBaseActionButton(action, { compact: true }),
                    )}
                    {transferToolActions.map((action) =>
                      renderTransferToolButton(action, { compact: true }),
                    )}
                    {toolRowActions.map((action) =>
                      renderBaseActionButton(action, { compact: true }),
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <div
                data-quickbar-shell-row="true"
                style={{
                  minHeight: "40px",
                  display: "flex",
                  alignItems: "stretch",
                  gap: `${QUICK_BAR_ROW_GAP}px`,
                  padding: `0 ${QUICK_BAR_SIDE_PADDING}px`,
                  marginBottom: `${QUICK_BAR_ROW_GAP}px`,
                }}
              >
                <div
                  data-testid="quickbar-fixed-cluster-top"
                  data-quickbar-fixed-cluster="true"
                  style={fixedClusterStyle}
                >
                  {topFixedActions.filter((action) => !cornerDocked || action.id !== 'keyboard').map((action) =>
                    renderBaseActionButton(action, {
                      fixed: true,
                      compact: true,
                    }),
                  )}
                </div>
                <div style={scrollTrackShellStyle}>
                  <div
                    data-quickbar-scroll-track="true"
                    style={scrollTrackStyle}
                  >
                    {topScrollActions.map((action) =>
                      renderBaseActionButton(action, { compact: true }),
                    )}
                    {renderBaseActionButton(TOP_SHORTCUT_EDITOR_ENTRY, {
                      compact: true,
                      ariaLabel: "编辑第一行快捷按钮",
                    })}
                  </div>
                </div>
              </div>

              <div
                data-quickbar-shell-row="true"
                style={{
                  minHeight: "40px",
                  display: "flex",
                  alignItems: "stretch",
                  gap: `${QUICK_BAR_ROW_GAP}px`,
                  padding: `2px ${QUICK_BAR_SIDE_PADDING}px 4px`,
                  backgroundColor: "color-mix(in srgb, var(--amb-panel-text) 2%, transparent)",
                }}
              >
                <div
                  data-testid="quickbar-fixed-cluster-bottom"
                  data-quickbar-fixed-cluster="true"
                  style={fixedClusterStyle}
                >
                  {bottomFixedActions.map((action) =>
                    renderBaseActionButton(action, {
                      fixed: true,
                      compact: true,
                    }),
                  )}
                </div>
                <div style={scrollTrackShellStyle}>
                  <div
                    data-quickbar-scroll-track="true"
                    style={scrollTrackStyle}
                  >
                    {bottomScrollActions.map((action) =>
                      renderBaseActionButton(action, { compact: true }),
                    )}
                    {renderBaseActionButton(BOTTOM_SHORTCUT_EDITOR_ENTRY, {
                      compact: true,
                      ariaLabel: "编辑第二行快捷按钮",
                    })}
                  </div>
                </div>
              </div>

              <div
                data-quickbar-shell-row="true"
                style={{
                  display: "flex",
                  alignItems: "stretch",
                  padding: `2px ${QUICK_BAR_SIDE_PADDING}px 4px`,
                }}
              >
                <div style={scrollTrackShellStyle}>
                  <div
                    data-testid="quickbar-tool-row"
                    data-quickbar-scroll-track="true"
                    style={scrollTrackStyle}
                  >
                    {renderBaseActionButton(
                      { id: "terminal-scroll-up", label: "↑滚", sequence: encodeTerminalSgrMouseWheel("up", 1, 1) },
                      { compact: true },
                    )}
                    {renderBaseActionButton(
                      { id: "terminal-scroll-down", label: "↓滚", sequence: encodeTerminalSgrMouseWheel("down", 1, 1) },
                      { compact: true },
                    )}
                    {renderBaseActionButton(
                      { id: "attachment-drawer", label: "📎", sequence: "" },
                      { compact: true },
                    )}
                    {splitToolActions.map((action) =>
                      renderBaseActionButton(action),
                    )}
                    {transferToolActions.map((action) =>
                      renderTransferToolButton(action),
                    )}
                    {toolRowActions.map((action) =>
                      renderBaseActionButton(action),
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
      {shellMode === "inline" && shellCollapsed && !floatingMenuOpen ? (
        <>
          <div
            data-testid="terminal-quickbar-collapsed-reveal-surface"
            data-quickbar-allow-pointer="true"
            onTouchStart={handleCollapsedRevealTouchStart}
            onTouchMove={handleCollapsedRevealTouchMove}
            onTouchEnd={handleCollapsedRevealTouchEnd}
            onTouchCancel={resetCollapsedRevealGesture}
            onClick={() => onCollapsedChange?.(false)}
            style={{
              position: "fixed",
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 127,
              height: `calc(${QUICKBAR_COLLAPSED_REVEAL_SURFACE_HEIGHT_PX}px + env(safe-area-inset-bottom, 0px))`,
              touchAction: "none",
            }}
          />
          <div
            data-testid="terminal-quickbar-collapsed-keyboard"
            style={{
              position: "fixed",
              right: `calc(${FLOATING_BUBBLE_SIZE + FLOATING_BUBBLE_MARGIN + 8}px + env(safe-area-inset-right, 0px))`,
              bottom: `calc(${FLOATING_BUBBLE_MARGIN}px + env(safe-area-inset-bottom, 0px))`,
              zIndex: 128,
              width: "78px",
              height: `${FLOATING_BUBBLE_SIZE}px`,
            }}
          >
            {renderBaseActionButton(
              { id: "keyboard", label: "键盘", sequence: "" },
              { fixed: true, compact: true },
            )}
          </div>
        </>
      ) : null}
      <QuickBarClipboardAndUploadOverlays
        clipboardSheetOpen={clipboardSheetOpen}
        clipboardDraftText={clipboardDraftText}
        clipboardSending={clipboardSending}
        onClipboardDraftTextChange={setClipboardDraftText}
        onCloseClipboardSheet={() => setClipboardSheetOpen(false)}
        onSendClipboardText={() => void handleSendClipboardText()}
        onPickClipboardImage={() => {
          setClipboardSheetOpen(false);
          startImagePicker(true);
        }}
        toastMessage={toastMessage}
        imageUploadBatch={imageUploadBatch}
      />
      <style>
        {`@keyframes terminal-quickbar-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}
      </style>
      </>
      )}
    </div>
  );
}

export const TerminalQuickBar = memo(TerminalQuickBarComponent);
TerminalQuickBar.displayName = "TerminalQuickBar";

type RemoteWindowQuickBarProps = Pick<
  TerminalQuickBarProps,
  | 'activeSessionId'
  | 'onMeasuredHeightChange'
  | 'onSendSequence'
  | 'onSessionDraftSend'
  | 'onToggleKeyboard'
  | 'keyboardVisible'
  | 'keyboardInsetPx'
  | 'onSendRemoteKeyboardInput'
  | 'onImagePaste'
  | 'onFileAttach'
  | 'fileTransferSupported'
  | 'imagePasteSupported'
  | 'onShortcutActionsChange'
  | 'remoteWindowShortcutActions'
  | 'onRemoteWindowShortcutActionsChange'
  | 'shortcutSmartSort'
  | 'shortcutFrequencyMap'
  | 'onShortcutUse'
  | 'shortcutsOnly'
  | 'pcKeyboardOpen'
  | 'onTogglePcKeyboard'
> & {
  quickActions?: QuickAction[];
  shortcutActions?: TerminalShortcutAction[];
};

export function RemoteWindowQuickBar(props: RemoteWindowQuickBarProps) {
  return (
    <TerminalQuickBar
      {...props}
      remoteWindowMode
      quickActions={props.quickActions ?? []}
      shortcutActions={props.shortcutActions ?? []}
      sessionDraft=""
    />
  );
}
