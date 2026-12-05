import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { RemoteWindowQuickBarBody } from "./RemoteWindowQuickBarBody";
import { useQuickBarSwipeGesture } from "./useQuickBarSwipeGesture";
import { QuickBarClipboardAndUploadOverlays, type ImageUploadBatchState } from "./QuickBarClipboardAndUploadOverlays";
import { QuickActionEditorOverlay } from "./QuickActionEditorOverlay";
import { TerminalShortcutEditorOverlay } from "./TerminalShortcutEditorOverlay";
import { FloatingQuickMenuOverlay } from "./FloatingQuickMenuOverlay";
import { Capacitor } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import {
  DeviceClipboardPlugin,
  isNativeClipboardSupported,
} from "../../plugins/DeviceClipboardPlugin";
import {
  isPickedImageUriReadSupported,
  pickPickedImage,
  readPickedImageFile,
} from "../../plugins/PickedImageUriPlugin";
import { encodeTerminalSgrMouseWheel } from "../../lib/terminal-mouse-wheel-sgr";
import type { QuickAction, TerminalShortcutAction } from "../../lib/types";
import {
  FIXED_BUTTON_MIN_WIDTH,
  FIXED_CLUSTER_PADDING_X,
  FLOATING_BUBBLE_DRAG_THRESHOLD_PX,
  FLOATING_BUBBLE_MARGIN,
  FLOATING_BUBBLE_SIZE,
  QUICK_BAR_FIXED_COLUMNS,
  QUICK_BAR_ROW_GAP,
  QUICK_BAR_SIDE_PADDING,
  REPEATABLE_ACTION_LONG_PRESS_MS,
  REPEATABLE_ACTION_REPEAT_MS,
  SHORTCUT_COMMON_TOKENS,
  SHORTCUT_KEYBOARD_TOKENS,
  SHORTCUT_ROW_META,
  SHORTCUT_ROW_ORDER,
  blurCurrentTarget,
  buildVisibleShortcutRowActions,
  createDraftActionId,
  createShortcutActionId,
  clampFloatingBubblePosition,
  dedupeClipboardHistory,
  isSingleShortcutToken,
  isSpaceShortcutLabel,
  isBuiltInShortcutAction,
  normalizeDraftActions,
  normalizeSequenceForImmediateSend,
  normalizeShortcutActions,
  readStoredBubblePosition,
  readStoredClipboardHistory,
  renderShortcutVisualNode,
  resolveGoalPastePlan,
  resolveOverlayViewportMetrics,
  resolvePresetShortcutTokens,
  resolveShortcutComposerLabelFromSequence,
  resolveShortcutVisualLabel,
  sortShortcutActions,
  toDraftActions,
  validateShortcutTokensForRow,
  writeStoredBubblePosition,
  writeStoredClipboardHistory,
  type DraftQuickAction,
  type DraftShortcutAction,
  type FloatingPanelTab,
  type ShortcutEditorMode,
  type ShortcutEditorTab,
  type ShortcutRow,
  type ShortcutToken,
} from "./terminal-quickbar-helpers";
import { shouldAllowQuickBarShellPointerEvent } from "./terminal-quickbar-shell-guards";
import { buildTerminalShortcutSequence } from "../../../../packages/shared/src/shortcuts/terminal-shortcut-composer";
import { resolveTerminalOrientation } from "../../lib/terminal-viewport-metrics";
import { AmbientButton, AmbientInput } from "../ambient";
import type { VirtualMicPttKey } from "@zterm/shared/protocol";
import {
  VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT,
  getVirtualMicPttKeyMeta,
  readStoredVirtualMicPttKey,
} from "../../lib/virtual-mic/virtual-mic-ptt-config";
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

function TerminalQuickBarComponent({
  remoteWindowMode = false,
  shortcutsOnly = false,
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
  const [shortcutEditorOpen, setShortcutEditorOpen] = useState(false);
  const [shortcutEditorMode, setShortcutEditorMode] =
    useState<ShortcutEditorMode>("list");
  const [floatingMenuOpen, setFloatingMenuOpen] = useState(false);
  const [floatingPanelTab, setFloatingPanelTab] =
    useState<FloatingPanelTab>("quick-actions");
  const [draftActions, setDraftActions] = useState<DraftQuickAction[]>(() =>
    toDraftActions(quickActions),
  );
  const [draftShortcutActions, setDraftShortcutActions] = useState<
    DraftShortcutAction[]
  >(() => sortShortcutActions(shortcutActions));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [draftTextInput, setDraftTextInput] = useState("");
  const [editingShortcutId, setEditingShortcutId] = useState<string | null>(
    null,
  );
  const [draftShortcutLabel, setDraftShortcutLabel] = useState("");
  const [draftShortcutSequence, setDraftShortcutSequence] = useState("");
  const [draftShortcutRow, setDraftShortcutRow] =
    useState<ShortcutRow>("top-scroll");
  const [draftShortcutTokens, setDraftShortcutTokens] = useState<
    ShortcutToken[]
  >([]);
  const [shortcutEditorTab, setShortcutEditorTab] =
    useState<ShortcutEditorTab>("keyboard");
  const [draftShortcutTextInput, setDraftShortcutTextInput] = useState("");
  const [clipboardHistory, setClipboardHistory] = useState<string[]>([]);
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [floatingBubblePosition, setFloatingBubblePosition] = useState<{
    x: number | null;
    y: number | null;
  }>(() => readStoredBubblePosition());
  const [repeatingActionId, setRepeatingActionId] = useState<string | null>(
    null,
  );
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [imageUploadBatch, setImageUploadBatch] =
    useState<ImageUploadBatchState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const doubleTapRef = useRef<{ id: string; timer: number } | null>(null);
  const suppressKeyboardClickRef = useRef(false);
  const suppressBubbleClickRef = useRef(false);
  const suppressActionClickRef = useRef<string | null>(null);
  const tmuxCopyPressActiveRef = useRef(false);
  const tmuxCopySuppressClickRef = useRef(false);
  const repeatLongPressTimerRef = useRef<number | null>(null);
  const repeatIntervalTimerRef = useRef<number | null>(null);
  const pressedRepeatableActionIdRef = useRef<string | null>(null);
  const floatingBubbleDragRef = useRef({
    pointerId: -1,
    active: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    width: FLOATING_BUBBLE_SIZE,
    height: FLOATING_BUBBLE_SIZE,
  });
  const floatingBubbleTouchDragRef = useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    originX: 0,
    originY: 0,
    width: FLOATING_BUBBLE_SIZE,
    height: FLOATING_BUBBLE_SIZE,
  });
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
  const floatingBubbleRef = useRef<HTMLButtonElement | null>(null);
  const shortcutEditorOverlayRef = useRef<HTMLDivElement | null>(null);
  const shortcutEditorScrollRef = useRef<HTMLDivElement | null>(null);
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
  const resolvedRemoteWindowShortcuts = useMemo(() => {
    const base = remoteWindowShortcutActions ?? localRemoteWindowShortcuts;
    if (!shortcutSmartSort || !shortcutFrequencyMap) {
      return sortRemoteWindowShortcutActions(base);
    }
    return [...base].sort((left, right) => {
      const lf = shortcutFrequencyMap[left.id] || 0;
      const rf = shortcutFrequencyMap[right.id] || 0;
      if (lf !== rf) return rf - lf;
      return left.order - right.order;
    });
  }, [remoteWindowShortcutActions, localRemoteWindowShortcuts, shortcutSmartSort, shortcutFrequencyMap]);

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
  const sortedShortcutActions = useMemo(() => {
    if (!shortcutSmartSort || !shortcutFrequencyMap)
      return sortShortcutActions(shortcutActions);
    const freq = shortcutFrequencyMap;
    return [...shortcutActions].sort((left, right) => {
      if (left.row !== right.row) {
        return (
          SHORTCUT_ROW_ORDER.indexOf(left.row) -
          SHORTCUT_ROW_ORDER.indexOf(right.row)
        );
      }
      const lf = freq[left.id] || 0;
      const rf = freq[right.id] || 0;
      if (lf !== rf) return rf - lf; // higher frequency first
      return left.order - right.order; // fallback to manual order
    });
  }, [shortcutActions, shortcutSmartSort, shortcutFrequencyMap]);
  const draftShortcutBuild = useMemo(
    () => buildTerminalShortcutSequence(draftShortcutTokens),
    [draftShortcutTokens],
  );
  const draftShortcutRowError = useMemo(
    () =>
      validateShortcutTokensForRow(
        draftShortcutRow,
        draftShortcutTokens,
        draftShortcutBuild,
      ),
    [draftShortcutBuild, draftShortcutRow, draftShortcutTokens],
  );
  const draftShortcutEffectiveError =
    draftShortcutBuild.error || draftShortcutRowError;
  const floatingPanelBottomPx = 124;
  const floatingBubbleBottomPx = 72;
  const editingIndex = editingId
    ? draftActions.findIndex((action) => action.id === editingId)
    : -1;
  const editingShortcutIndex = editingShortcutId
    ? draftShortcutActions.findIndex(
        (action) => action.id === editingShortcutId,
      )
    : -1;
  const draftShortcutRowMeta = SHORTCUT_ROW_META[draftShortcutRow];
  const availableKeyboardShortcutTokens = useMemo(
    () =>
      draftShortcutRow === "top-scroll"
        ? SHORTCUT_KEYBOARD_TOKENS.filter((token) => token.kind !== "modifier")
        : SHORTCUT_KEYBOARD_TOKENS,
    [draftShortcutRow],
  );
  const availableCommonShortcutTokens = useMemo(
    () =>
      draftShortcutRow === "top-scroll"
        ? SHORTCUT_COMMON_TOKENS.filter(isSingleShortcutToken)
        : SHORTCUT_COMMON_TOKENS,
    [draftShortcutRow],
  );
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

  const handleQuickActionDoubleTap = useCallback(
    (actionId: string, sequence: string) => {
      const now = Date.now();
      const prev = doubleTapRef.current;
      if (prev && prev.id === actionId && now - prev.timer < 400) {
        doubleTapRef.current = null;
        const payload = normalizeSequenceForImmediateSend(sequence);
        if (payload) {
          onSendSequence?.(payload);
          showToast("已发送");
        }
      } else {
        doubleTapRef.current = { id: actionId, timer: now };
        window.setTimeout(() => {
          if (doubleTapRef.current?.id === actionId) {
            doubleTapRef.current = null;
          }
        }, 420);
      }
    },
    [onSendSequence, showToast],
  );

  const handleClipboardDoubleTap = useCallback(
    (entry: string, index: number) => {
      const key = `clip-${index}`;
      const now = Date.now();
      const prev = doubleTapRef.current;
      if (prev && prev.id === key && now - prev.timer < 400) {
        doubleTapRef.current = null;
        const payload = normalizeSequenceForImmediateSend(entry);
        if (payload) {
          onSendSequence?.(payload);
          showToast("已发送");
        }
      } else {
        doubleTapRef.current = { id: key, timer: now };
        window.setTimeout(() => {
          if (doubleTapRef.current?.id === key) {
            doubleTapRef.current = null;
          }
        }, 420);
      }
    },
    [onSendSequence, showToast],
  );

  const clearRepeatLongPressTimer = useCallback(() => {
    if (repeatLongPressTimerRef.current !== null) {
      window.clearTimeout(repeatLongPressTimerRef.current);
      repeatLongPressTimerRef.current = null;
    }
  }, []);

  const stopRepeatingAction = useCallback(() => {
    clearRepeatLongPressTimer();
    pressedRepeatableActionIdRef.current = null;
    if (repeatIntervalTimerRef.current !== null) {
      window.clearInterval(repeatIntervalTimerRef.current);
      repeatIntervalTimerRef.current = null;
    }
    setRepeatingActionId(null);
  }, [clearRepeatLongPressTimer]);

  const isRemoteWindowTerminalOnlyAction = useCallback(
    (actionId: string) => {
      if (!remoteWindowInputActive) {
        return false;
      }
      return (
        actionId === "tmux-copy" ||
        actionId === "split-toggle" ||
        actionId.startsWith("split-count-")
      );
    },
    [remoteWindowInputActive],
  );

  const triggerActionSequence = useCallback(
    (action: { id: string; label: string; sequence: string }) => {
      if (isRemoteWindowTerminalOnlyAction(action.id)) {
        return;
      }
      if (action.id === "keyboard") {
        onToggleKeyboard?.();
        return;
      }
         if (action.id === "tmux-copy") {
           onToggleCopyMode?.();
           return;
         }
      if (action.id === "debug-overlay") {
        onToggleDebugOverlay?.();
        return;
      }
      if (action.id === "line-numbers") {
        onToggleAbsoluteLineNumbers?.();
        return;
      }
      if (action.id === "attachment-drawer") {
        onOpenAttachment?.();
        return;
      }
      if (action.id.startsWith("split-count-")) {
        const count = Number.parseInt(
          action.id.slice("split-count-".length),
          10,
        );
        if (Number.isFinite(count)) {
          onSetSplitCount?.(count);
        }
        return;
      }
      if (action.id === "split-toggle") {
        onToggleSplitLayout?.();
        return;
      }
      if (action.id === "virtual-mic") {
        if (!virtualMicSupported) {
          showToast("当前连接的 daemon 未启用虚拟麦克风");
          return;
        }
        onToggleVirtualMic?.();
        return;
      }
      if (action.id === "remote-screenshot") {
        if (!remoteScreenshotSupported) {
          return;
        }
        if (!activeSessionId) {
          showToast("当前没有可用的目标 session");
          return;
        }
        void Promise.resolve(
          onRequestRemoteScreenshot?.(activeSessionId),
        ).catch((error) => {
          showToast(error instanceof Error ? `远程截图失败：${error.message}` : "远程截图失败");
        });
        return;
      }
      if (
        action.id === "paste" ||
        (action.label === "Paste" && action.sequence === "\x16")
      ) {
        void handleClipboardPaste();
        return;
      }
      if (action.id.startsWith("shortcut-editor")) {
        openShortcutEditor();
        return;
      }
      onSendSequence?.(action.sequence);
      onShortcutUse?.(action.id);
    },
    [
      activeSessionId,
      remoteScreenshotSupported,
      virtualMicSupported,
      onToggleVirtualMic,
      isRemoteWindowTerminalOnlyAction,
      onCollapsedChange,
      onRequestRemoteScreenshot,
      onSendSequence,
      onShortcutUse,
      onSetSplitCount,
      showToast,
      onToggleAbsoluteLineNumbers,
      onToggleCopyMode,
      onToggleDebugOverlay,
      onToggleKeyboard,
      onToggleSplitLayout,
    ],
  );

  const isRepeatableAction = useCallback(
    (action: { id: string; label: string; sequence: string }) => {
      if (!action.sequence) {
        return false;
      }
      if (
        action.id === "keyboard" ||
        action.id === "remote-screenshot" ||
        action.id === "debug-overlay" ||
        action.id === "tmux-copy" ||
        action.id === "paste"
      ) {
        return false;
      }
      if (action.id.startsWith("shortcut-editor")) {
        return false;
      }
      return true;
    },
    [],
  );

  const triggerCopyModeFromPressStart = useCallback(
    (action: { id: string; label: string; sequence: string }) => {
      if (isRemoteWindowTerminalOnlyAction(action.id)) {
        return true;
      }
      if (action.id !== "tmux-copy") {
        return false;
      }
      if (tmuxCopyPressActiveRef.current) {
        tmuxCopySuppressClickRef.current = true;
        suppressActionClickRef.current = action.id;
        return true;
      }
      tmuxCopyPressActiveRef.current = true;
      tmuxCopySuppressClickRef.current = true;
      suppressActionClickRef.current = action.id;
      if (repeatingActionId) {
        stopRepeatingAction();
      }
      triggerActionSequence(action);
      return true;
    },
    [isRemoteWindowTerminalOnlyAction, repeatingActionId, stopRepeatingAction, triggerActionSequence],
  );

  const finishCopyModePress = useCallback(
    (action: { id: string; label: string; sequence: string }) => {
      if (action.id !== "tmux-copy") {
        return false;
      }
      tmuxCopyPressActiveRef.current = false;
      suppressActionClickRef.current = action.id;
      return true;
    },
    [],
  );

  const startRepeatingAction = useCallback(
    (action: { id: string; label: string; sequence: string }) => {
      stopRepeatingAction();
      suppressActionClickRef.current = action.id;
      setRepeatingActionId(action.id);
      triggerActionSequence(action);
      repeatIntervalTimerRef.current = window.setInterval(() => {
        triggerActionSequence(action);
      }, REPEATABLE_ACTION_REPEAT_MS);
    },
    [stopRepeatingAction, triggerActionSequence],
  );

  const persistDraftActions = (nextActions: DraftQuickAction[]) => {
    const normalized = normalizeDraftActions(nextActions);
    onQuickActionsChange?.(normalized);
    setDraftActions(toDraftActions(normalized));
  };

  const persistShortcutActions = (nextActions: DraftShortcutAction[]) => {
    const normalized = normalizeShortcutActions(nextActions);
    onShortcutActionsChange?.(normalized);
    setDraftShortcutActions(sortShortcutActions(normalized));
  };

  const persistClipboardHistory = (nextItems: string[]) => {
    const normalized = dedupeClipboardHistory(nextItems);
    setClipboardHistory(normalized);
    writeStoredClipboardHistory(normalized);
  };

  const cleanupEmptyDraftActions = (actions: DraftQuickAction[]) =>
    actions.filter(
      (action) =>
        action.label.trim().length > 0 || action.textInput.trim().length > 0,
    );

  const openEditor = (
    mode: "list" | "create" | "edit" = "list",
    action?: DraftQuickAction,
  ) => {
    setDraftActions(toDraftActions(sortedQuickActions));
    setFloatingMenuOpen(false);
    if (mode === "edit" && action) {
      setEditingId(action.id);
      setDraftLabel(action.label);
      setDraftTextInput(action.textInput);
    } else if (mode === "create") {
      const nextId = createDraftActionId();
      const nextActions = [
        ...toDraftActions(sortedQuickActions),
        {
          id: nextId,
          label: "",
          textInput: "",
          sequence: "",
          order: sortedQuickActions.length,
        },
      ];
      persistDraftActions(nextActions);
      setDraftActions(nextActions);
      setEditingId(nextId);
      setDraftLabel("");
      setDraftTextInput("");
    } else {
      setEditingId(null);
      setDraftLabel("");
      setDraftTextInput("");
    }
    setEditorOpen(true);
  };

  const closeEditor = () => {
    const cleaned = cleanupEmptyDraftActions(draftActions);
    if (cleaned.length !== draftActions.length) {
      persistDraftActions(cleaned);
    }
    setEditorOpen(false);
    setEditingId(null);
    setDraftLabel("");
    setDraftTextInput("");
  };

  const openDraftForm = (action?: DraftQuickAction) => {
    if (action) {
      setEditingId(action.id);
      setDraftLabel(action.label);
      setDraftTextInput(action.textInput);
      return;
    }

    const nextId = createDraftActionId();
    const nextAction: DraftQuickAction = {
      id: nextId,
      label: "",
      textInput: "",
      sequence: "",
      order: draftActions.length,
    };
    const nextActions = [...draftActions, nextAction];
    persistDraftActions(nextActions);
    setEditingId(nextId);
    setDraftLabel("");
    setDraftTextInput("");
  };

  const updateEditingAction = (nextLabel: string, nextTextInput: string) => {
    if (!editingId) {
      return;
    }

    const nextActions = draftActions.map((action) =>
      action.id === editingId
        ? {
            ...action,
            label: nextLabel,
            textInput: nextTextInput,
            sequence: nextTextInput.replace(/\r?\n/g, "\r"),
          }
        : action,
    );
    persistDraftActions(nextActions);
  };

  const screenshotToolLabel = useMemo(() => {
    switch (remoteScreenshotStatus) {
      case "capturing":
        return "截图中";
      case "transferring":
        return "传图中";
      case "preview-ready":
        return "预览中";
      case "saving":
        return "保存中";
      case "failed":
        return "截图失败";
      default:
        return "截图";
    }
  }, [remoteScreenshotStatus]);

  const [clipboardSheetOpen, setClipboardSheetOpen] = useState(false);
  const [clipboardDraftText, setClipboardDraftText] = useState("");
  const [clipboardSending, setClipboardSending] = useState(false);
  const clipboardImageModeRef = useRef(false);

  const sendImageFiles = useCallback(
    async (imageFiles: File[], sendOptions?: { clipboardOnly?: boolean }) => {
      const targetSessionId = activeSessionId || null;
      if (!targetSessionId) {
        showToast("当前没有可用的目标 session");
        return;
      }
      const readableFiles = imageFiles.filter((file) => file.size > 0);
      if (readableFiles.length === 0) {
        showToast("未读取到可发送的图片内容");
        return;
      }
      const uploadFiles = readableFiles.slice(0, 9);
      if (readableFiles.length > 9) {
        showToast("一次最多发送 9 张图片");
      }
      setImageUploadBatch({
        total: uploadFiles.length,
        completed: 0,
        activeFileName: uploadFiles[0]?.name || "",
      });
      try {
        for (let index = 0; index < uploadFiles.length; index += 1) {
          const file = uploadFiles[index]!;
          setImageUploadBatch({
            total: uploadFiles.length,
            completed: index,
            activeFileName: file.name,
          });
          if (sendOptions?.clipboardOnly) {
            await onImagePaste?.(targetSessionId, file, { clipboardOnly: true });
          } else {
            await onImagePaste?.(targetSessionId, file);
          }
        }
        setImageUploadBatch(null);
        showToast(
          sendOptions?.clipboardOnly
            ? "图片已写入对端剪贴板"
            : uploadFiles.length === 1
              ? "图片已发送"
              : `已发送 ${uploadFiles.length} 张图片`,
        );
      } catch (error) {
        setImageUploadBatch(null);
        showToast(
          error instanceof Error
            ? `图片发送失败：${error.message}`
            : "图片发送失败",
        );
      }
    },
    [activeSessionId, onImagePaste, showToast],
  );

  const handleSendClipboardText = useCallback(async () => {
    const targetSessionId = activeSessionId || null;
    if (!targetSessionId) {
      showToast("当前没有可用的目标 session");
      return;
    }
    if (!clipboardDraftText) {
      showToast("请输入要写入剪贴板的文字");
      return;
    }
    setClipboardSending(true);
    try {
      const textFile = new File([clipboardDraftText], "clipboard.txt", {
        type: "text/plain",
      });
      await onImagePaste?.(targetSessionId, textFile, { clipboardOnly: true });
      setClipboardDraftText("");
      setClipboardSheetOpen(false);
      showToast("文字已写入对端剪贴板");
    } catch (error) {
      showToast(
        error instanceof Error
          ? `剪贴板写入失败：${error.message}`
          : "剪贴板写入失败",
      );
    } finally {
      setClipboardSending(false);
    }
  }, [activeSessionId, clipboardDraftText, onImagePaste, showToast]);

  const startImagePicker = useCallback((clipboardOnly: boolean) => {
    const input = imageInputRef.current;
    if (!input) {
      return;
    }
    clipboardImageModeRef.current = clipboardOnly;
    if (Capacitor.isNativePlatform() && isPickedImageUriReadSupported()) {
      if (keyboardVisible) {
        void Keyboard.hide().catch(() => {});
      }
      void (async () => {
        try {
          const selection = await pickPickedImage();
          if (!selection) {
            return;
          }
          const file = await readPickedImageFile(selection);
          if (!file) {
            showToast("未读取到可发送的图片内容");
            return;
          }
          void sendImageFiles([file], clipboardOnly ? { clipboardOnly: true } : undefined);
        } catch (error) {
          showToast(
            error instanceof Error
              ? `图片发送失败：${error.message}`
              : "图片发送失败",
          );
        }
      })();
      return;
    }
    const pickerInput = input as HTMLInputElement & { showPicker?: () => void };
    try {
      if (typeof pickerInput.showPicker === "function") {
        pickerInput.showPicker();
      } else {
        input.click();
      }
    } catch {
      input.click();
    }
    if (Capacitor.isNativePlatform() && keyboardVisible) {
      void Keyboard.hide().catch(() => {});
    }
  }, [keyboardVisible, sendImageFiles, showToast]);

  const handleImagePickerButtonClick = useCallback(() => {
    startImagePicker(false);
  }, [startImagePicker]);

  const handleImageInputChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const clipboardOnly = clipboardImageModeRef.current;
      clipboardImageModeRef.current = false;
      const selectedFiles = Array.from(event.target.files || []);
      event.currentTarget.value = "";
      if (selectedFiles.length === 0) {
        return;
      }
      const imageFiles = selectedFiles.filter((file) =>
        (file.type || "").startsWith("image/"),
      );
      if (imageFiles.length === 0) {
        showToast("未选择可发送的图片");
        return;
      }
      void sendImageFiles(imageFiles, clipboardOnly ? { clipboardOnly: true } : undefined);
    },
    [sendImageFiles, showToast],
  );

  const handleFilePickerButtonClick = useCallback(() => {
    pendingFileAttachModeRef.current = "attach";
    const input = fileInputRef.current;
    if (!input) {
      return;
    }
    const pickerInput = input as HTMLInputElement & { showPicker?: () => void };
    try {
      if (typeof pickerInput.showPicker === "function") {
        pickerInput.showPicker();
      } else {
        input.click();
      }
    } catch {
      input.click();
    }
    if (Capacitor.isNativePlatform() && keyboardVisible) {
      void Keyboard.hide().catch(() => {});
    }
  }, [keyboardVisible]);


  const handleSendFileRevealButtonClick = useCallback(() => {
    const input = fileInputRef.current;
    if (!input || !fileTransferSupported) {
      return;
    }
    pendingFileAttachModeRef.current = "downloads-reveal";
    input.value = "";
    input.click();
  }, [fileTransferSupported]);

  const handleSyncSheetButtonClick = useCallback(() => {
    onOpenFileTransfer?.("sync");
  }, [onOpenFileTransfer]);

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

  const [virtualMicPttKey, setVirtualMicPttKey] = useState<VirtualMicPttKey>(() => readStoredVirtualMicPttKey());
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const syncKey = () => setVirtualMicPttKey(readStoredVirtualMicPttKey());
    window.addEventListener(VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT, syncKey);
    window.addEventListener("storage", syncKey);
    return () => {
      window.removeEventListener(VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT, syncKey);
      window.removeEventListener("storage", syncKey);
    };
  }, []);
  const pttHoldActiveRef = useRef(false);
  const selectedPttKeyMeta = useMemo(
    () => getVirtualMicPttKeyMeta(virtualMicPttKey),
    [virtualMicPttKey],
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
    if (typeof window === "undefined") {
      return;
    }

    const rescueBubblePosition = () => {
      setFloatingBubblePosition((current) => {
        if (current.x === null || current.y === null) {
          return current;
        }

        const bubbleWidth =
          floatingBubbleRef.current?.offsetWidth || FLOATING_BUBBLE_SIZE;
        const bubbleHeight =
          floatingBubbleRef.current?.offsetHeight || FLOATING_BUBBLE_SIZE;
        const clamped = clampFloatingBubblePosition(
          current.x,
          current.y,
          bubbleWidth,
          bubbleHeight,
          keyboardInsetPx,
        );
        if (clamped.x === current.x && clamped.y === current.y) {
          return current;
        }
        return clamped;
      });
    };

    rescueBubblePosition();
    window.addEventListener("resize", rescueBubblePosition);
    window.visualViewport?.addEventListener("resize", rescueBubblePosition);

    return () => {
      window.removeEventListener("resize", rescueBubblePosition);
      window.visualViewport?.removeEventListener(
        "resize",
        rescueBubblePosition,
      );
    };
  }, [keyboardInsetPx]);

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
    backgroundColor: "var(--amb-panel-surface)",
    border: "1px solid var(--amb-panel-border)",
    boxShadow: "0 2px 5px var(--amb-panel-shadow)",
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
    if (typeof window === "undefined") {
      return;
    }

    setClipboardHistory(readStoredClipboardHistory());
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    writeStoredBubblePosition(floatingBubblePosition);
  }, [floatingBubblePosition]);

  useEffect(() => {
    if (!floatingMenuOpen || typeof document === "undefined") {
      return;
    }

    const closeIfOutside = (event: PointerEvent | MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (
        floatingPanelRef.current?.contains(target) ||
        floatingBubbleRef.current?.contains(target)
      ) {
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
    if (!shortcutEditorOpen || !shortcutEditorScrollRef.current) {
      return;
    }

    const scrollElement = shortcutEditorScrollRef.current;
    const resetScroll = () => {
      scrollElement.scrollTop = 0;
    };

    resetScroll();
    const rafId = window.requestAnimationFrame(resetScroll);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [editingShortcutId, shortcutEditorMode, shortcutEditorOpen]);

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

  const captureSystemClipboard = async () => {
    try {
      setClipboardBusy(true);
      setClipboardError(null);
      const text = await (async () => {
        if (isNativeClipboardSupported()) {
          const result = await DeviceClipboardPlugin.readText();
          return typeof result.value === "string" ? result.value : "";
        }
        if (
          typeof navigator === "undefined" ||
          !navigator.clipboard?.readText
        ) {
          throw new Error("当前环境不支持读取系统剪贴板");
        }
        return navigator.clipboard.readText();
      })();
      if (text.length === 0) {
        setClipboardError("系统剪贴板当前为空");
        return;
      }
      persistClipboardHistory([text, ...clipboardHistory]);
    } catch (error) {
      setClipboardError(
        error instanceof Error ? error.message : "读取系统剪贴板失败",
      );
    } finally {
      setClipboardBusy(false);
    }
  };

  const handleClipboardPaste = async () => {
    try {
      setClipboardBusy(true);
      setClipboardError(null);
      const text = await (async () => {
        if (isNativeClipboardSupported()) {
          const result = await DeviceClipboardPlugin.readText();
          return typeof result.value === "string" ? result.value : "";
        }
        if (
          typeof navigator === "undefined" ||
          !navigator.clipboard?.readText
        ) {
          throw new Error("当前环境不支持读取系统剪贴板");
        }
        return navigator.clipboard.readText();
      })();
      if (text.length === 0) {
        setClipboardError("系统剪贴板当前为空");
        return;
      }
      persistClipboardHistory([text, ...clipboardHistory]);
      const goalPastePlan = resolveGoalPastePlan(text);
      if (goalPastePlan) {
        onSendSequence?.(`${goalPastePlan.typedPrefix}${goalPastePlan.pastedText}${goalPastePlan.submit}`);
        return;
      }
      onSendSequence?.(text);
    } catch (error) {
      setClipboardError(
        error instanceof Error ? error.message : "读取系统剪贴板失败",
      );
    } finally {
      setClipboardBusy(false);
    }
  };

  const buildShortcutTokensFromSequence = (
    label: string,
    sequence: string,
  ): ShortcutToken[] => {
    return resolvePresetShortcutTokens(label, sequence);
  };

  const syncDraftShortcutTokens = (tokens: ShortcutToken[]) => {
    const built = buildTerminalShortcutSequence(tokens);
    setDraftShortcutTokens(tokens);
    setDraftShortcutSequence(built.sequence);
  };

  const resetShortcutForm = () => {
    setEditingShortcutId(null);
    setDraftShortcutLabel("");
    setDraftShortcutSequence("");
    setDraftShortcutRow("top-scroll");
    setDraftShortcutTokens([]);
    setShortcutEditorTab("keyboard");
    setDraftShortcutTextInput("");
  };

  const openShortcutEditor = () => {
    setDraftShortcutActions(sortShortcutActions(shortcutActions));
    setFloatingMenuOpen(false);
    resetShortcutForm();
    setShortcutEditorMode("list");
    setShortcutEditorOpen(true);
  };

  const openShortcutForm = (row: ShortcutRow, action?: DraftShortcutAction) => {
    if (action && isBuiltInShortcutAction(action.id)) {
      return;
    }
    setDraftShortcutActions(sortShortcutActions(shortcutActions));
    setFloatingMenuOpen(false);
    setShortcutEditorTab("keyboard");
    setDraftShortcutTextInput("");
    if (action) {
      setEditingShortcutId(action.id);
      setDraftShortcutLabel(action.label);
      setDraftShortcutRow(action.row);
      syncDraftShortcutTokens(
        buildShortcutTokensFromSequence(action.label, action.sequence),
      );
    } else {
      setEditingShortcutId(null);
      setDraftShortcutLabel("");
      setDraftShortcutRow(row);
      syncDraftShortcutTokens([]);
    }
    setShortcutEditorMode("form");
    setShortcutEditorOpen(true);
  };

  const backToShortcutList = () => {
    resetShortcutForm();
    setShortcutEditorMode("list");
  };

  const closeShortcutEditor = () => {
    onEditorDomFocusChange?.(false);
    setShortcutEditorOpen(false);
    setShortcutEditorMode("list");
    resetShortcutForm();
  };

  const appendShortcutToken = (
    token: ShortcutToken,
    row?: "top-scroll" | "bottom-scroll",
  ) => {
    setDraftShortcutTokens((current) => {
      const next = [...current, token];
      const built = buildTerminalShortcutSequence(next);
      setDraftShortcutSequence(built.sequence);
      return next;
    });
    if (row) {
      setDraftShortcutRow(row);
    }
  };

  const removeShortcutToken = (index: number) => {
    setDraftShortcutTokens((current) => {
      const next = current.filter((_, tokenIndex) => tokenIndex !== index);
      const built = buildTerminalShortcutSequence(next);
      setDraftShortcutSequence(built.sequence);
      return next;
    });
  };

  const clearShortcutTokens = () => {
    setDraftShortcutTokens([]);
    setDraftShortcutSequence("");
  };

  const saveShortcutForm = () => {
    if (editingShortcutId && isBuiltInShortcutAction(editingShortcutId)) {
      return;
    }
    const nextSequence = draftShortcutBuild.sequence;
    if (!nextSequence || draftShortcutEffectiveError) {
      return;
    }

    const nextLabel = resolveShortcutComposerLabelFromSequence(
      draftShortcutLabel.trim() || draftShortcutBuild.preview,
    );

    const nextActions = editingShortcutId
      ? draftShortcutActions.map((action) =>
          action.id === editingShortcutId
            ? {
                ...action,
                label: nextLabel,
                sequence: nextSequence,
                row: draftShortcutRow,
              }
            : action,
        )
      : [
          ...draftShortcutActions,
          {
            id: createShortcutActionId(),
            label: nextLabel,
            sequence: nextSequence,
            row: draftShortcutRow,
            order: draftShortcutActions.filter(
              (action) => action.row === draftShortcutRow,
            ).length,
          },
        ];

    persistShortcutActions(nextActions);
    backToShortcutList();
  };

  const appendShortcutTextInput = () => {
    const value = draftShortcutTextInput.trim();
    if (!value) {
      return;
    }
    appendShortcutToken({
      label: value,
      sequence: value,
      kind: "text",
    });
    setDraftShortcutTextInput("");
  };

  const renderBaseActionButton = (
    action: { id: string; label: string; sequence: string },
    options?: { fixed?: boolean; compact?: boolean; ariaLabel?: string },
  ) => {
    const compact = options?.compact ?? false;
    const fixed = options?.fixed ?? false;
    const repeatable = isRepeatableAction(action);
    const repeatActive = repeatingActionId === action.id;
    const disabled =
      isRemoteWindowTerminalOnlyAction(action.id)
      || (!remoteScreenshotSupported && action.id === "remote-screenshot")
      || (!virtualMicSupported && (action.id === "virtual-mic" || action.id === "virtual-mic-ptt"));
    const actionDisplayLabel = resolveShortcutVisualLabel(action.label);
    const actionUsesSpaceBarVisual = isSpaceShortcutLabel(action.label);
    return (
      <AmbientButton
        key={action.id}
        tabIndex={-1}
        disabled={disabled}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          blurCurrentTarget(event.currentTarget);
          if (disabled) {
            return;
          }
          if (triggerCopyModeFromPressStart(action)) {
            return;
          }
          if (action.id === "virtual-mic-ptt") {
            pttHoldActiveRef.current = true;
            onStartVirtualMicPtt?.(virtualMicPttKey);
            return;
          }
          if (action.id !== "keyboard") {
            if (!repeatable) {
              return;
            }
            clearRepeatLongPressTimer();
            pressedRepeatableActionIdRef.current = action.id;
            repeatLongPressTimerRef.current = window.setTimeout(() => {
              repeatLongPressTimerRef.current = null;
              if (pressedRepeatableActionIdRef.current !== action.id) {
                return;
              }
              startRepeatingAction(action);
            }, REPEATABLE_ACTION_LONG_PRESS_MS);
            return;
          }
          suppressKeyboardClickRef.current = true;
          onToggleKeyboard?.();
          window.setTimeout(() => {
            suppressKeyboardClickRef.current = false;
          }, 220);
        }}
        onPointerUp={() => {
          clearRepeatLongPressTimer();
          pressedRepeatableActionIdRef.current = null;
          if (action.id === "virtual-mic-ptt" && pttHoldActiveRef.current) {
            pttHoldActiveRef.current = false;
            onStopVirtualMicPtt?.();
          }
          if (action.id === "tmux-copy") {
            finishCopyModePress(action);
          }
        }}
        onPointerCancel={() => {
          clearRepeatLongPressTimer();
          pressedRepeatableActionIdRef.current = null;
          if (action.id === "virtual-mic-ptt" && pttHoldActiveRef.current) {
            pttHoldActiveRef.current = false;
            onStopVirtualMicPtt?.();
          }
          if (action.id === "tmux-copy") {
            tmuxCopyPressActiveRef.current = false;
          }
        }}
        onPointerLeave={() => {
          clearRepeatLongPressTimer();
          pressedRepeatableActionIdRef.current = null;
          if (action.id === "virtual-mic-ptt" && pttHoldActiveRef.current) {
            pttHoldActiveRef.current = false;
            onStopVirtualMicPtt?.();
          }
          if (action.id === "tmux-copy") {
            tmuxCopyPressActiveRef.current = false;
          }
        }}
        onTouchStart={(event) => {
          if (action.id !== "tmux-copy") {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          blurCurrentTarget(event.currentTarget);
          triggerCopyModeFromPressStart(action);
        }}
        onTouchEnd={(event) => {
          if (action.id !== "tmux-copy") {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          blurCurrentTarget(event.currentTarget);
          finishCopyModePress(action);
        }}
        onTouchCancel={() => {
          if (action.id === "tmux-copy") {
            tmuxCopyPressActiveRef.current = false;
          }
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          blurCurrentTarget(event.currentTarget);
          if (disabled) {
            return;
          }
          if (repeatActive) {
            stopRepeatingAction();
            suppressActionClickRef.current = null;
            return;
          }
          if (suppressActionClickRef.current === action.id) {
            suppressActionClickRef.current = null;
            return;
          }
          if (action.id === "tmux-copy" && tmuxCopySuppressClickRef.current) {
            tmuxCopyPressActiveRef.current = false;
            tmuxCopySuppressClickRef.current = false;
            return;
          }
          if (action.id === "keyboard") {
            if (suppressKeyboardClickRef.current) {
              return;
            }
          }
          if (repeatingActionId) {
            stopRepeatingAction();
          }
          triggerActionSequence(action);
        }}
        onFocus={(event) => event.currentTarget.blur()}
        aria-label={options?.ariaLabel ?? action.label}
        aria-pressed={repeatActive || (action.id === "tmux-copy" && copyModeActive)}
        aria-disabled={disabled}
        style={{
          minHeight: compact ? "32px" : "34px",
          width: fixed ? "100%" : undefined,
          minWidth: actionUsesSpaceBarVisual
            ? "58px"
            : actionDisplayLabel.length > 3
              ? "58px"
              : actionDisplayLabel.length > 1
                ? "48px"
                : "34px",
          padding: fixed ? "0 6px" : "0 10px",
          border: "none",
          outline: "none",
          borderRadius: "10px",
          backgroundColor: repeatActive
            ? "color-mix(in srgb, var(--amb-panel-accent) 28%, transparent)"
            : disabled
              ? "var(--amb-panel-surface)"
              : action.id === "keyboard" && keyboardVisible
                ? "color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)"
                : action.id === "tmux-copy" && copyModeActive
                  ? "color-mix(in srgb, var(--amb-panel-accent) 28%, transparent)"
                  : action.id === "debug-overlay" && debugOverlayVisible
                    ? "color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)"
                    : action.id === "line-numbers" && absoluteLineNumbersVisible
                      ? "color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)"
                      : action.id === "virtual-mic" && (virtualMicActive || virtualMicPending)
                        ? "color-mix(in srgb, #22c55e 24%, transparent)"
                      : action.id === "virtual-mic" && !disabled
                        ? "color-mix(in srgb, #ef4444 22%, transparent)"
                      : action.id === "remote-screenshot" &&
                          remoteScreenshotStatus !== "idle"
                        ? "color-mix(in srgb, var(--amb-panel-accent) 18%, transparent)"
                        : fixed
                          ? "var(--amb-panel-surface)"
                          : "var(--amb-panel-bg)",
          color: repeatActive
            ? "var(--amb-panel-accent)"
            : disabled
              ? "var(--amb-panel-muted)"
              : action.id === "keyboard" && keyboardVisible
                ? "var(--amb-panel-accent)"
                : action.id === "tmux-copy" && copyModeActive
                  ? "var(--amb-panel-accent)"
                  : action.id === "debug-overlay" && debugOverlayVisible
                    ? "var(--amb-panel-accent)"
                    : action.id === "line-numbers" && absoluteLineNumbersVisible
                      ? "var(--amb-panel-accent)"
                      : action.id === "virtual-mic" && (virtualMicActive || virtualMicPending)
                        ? "#22c55e"
                      : action.id === "virtual-mic" && !disabled
                        ? "#ef4444"
                      : action.id === "remote-screenshot" &&
                          remoteScreenshotStatus !== "idle"
                        ? "var(--amb-panel-accent)"
                        : "var(--amb-panel-text)",
          fontSize: fixed
            ? "13px"
            : action.id === "continue"
              ? "11px"
              : actionDisplayLabel.length > 3
                ? "11px"
                : "14px",
          fontWeight: 700,
          cursor: disabled ? "not-allowed" : "pointer",
          flexShrink: 0,
          appearance: "none",
          WebkitTapHighlightColor: "transparent",
          touchAction: "manipulation",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          opacity: disabled ? 0.58 : 1,
          boxShadow: disabled
            ? "none"
            : repeatActive
            ? "inset 0 0 0 1px color-mix(in srgb, var(--amb-panel-accent) 55%, transparent)"
            : action.id === "remote-screenshot" &&
                remoteScreenshotStatus !== "idle"
              ? "inset 0 0 0 1px color-mix(in srgb, var(--amb-panel-accent) 42%, transparent)"
              : "none",
        }}
      >
        {renderShortcutVisualNode(action.label, "button")}
      </AmbientButton>
    );
  };

  const renderTransferToolButton = (
    action: { id: string; label: string; onClick: () => void; supported?: boolean },
    options?: { compact?: boolean },
  ) => {
    const compact = options?.compact ?? false;
    const actionDisplayLabel = resolveShortcutVisualLabel(action.label);
    const disabled = action.supported === false;
    return (
      <AmbientButton
        key={action.id}
        tabIndex={-1}
        disabled={disabled}
        onPointerDown={(event) => {
          event.stopPropagation();
          blurCurrentTarget(event.currentTarget);
        }}
        onClick={(event) => {
          event.stopPropagation();
          blurCurrentTarget(event.currentTarget);
          if (disabled) {
            return;
          }
          action.onClick();
        }}
        onFocus={(event) => event.currentTarget.blur()}
        aria-label={action.label}
        aria-disabled={disabled}
        data-transfer-tool-button={action.id}
        style={{
          minHeight: compact ? "32px" : "34px",
          minWidth:
            actionDisplayLabel.length > 3
              ? "58px"
              : actionDisplayLabel.length > 1
                ? "48px"
                : "34px",
          border: "1px solid var(--amb-panel-border)",
          borderRadius: "12px",
          backgroundColor: disabled
            ? "var(--amb-panel-bg)"
            : "var(--amb-panel-surface)",
          color: disabled ? "var(--amb-panel-muted)" : "var(--amb-panel-text)",
          fontSize: compact ? "12px" : "13px",
          fontWeight: 800,
          cursor: disabled ? "not-allowed" : "pointer",
          touchAction: "manipulation",
          flexShrink: 0,
          padding: actionDisplayLabel.length > 1 ? "0 10px" : "0",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          opacity: disabled ? 0.58 : 1,
        }}
      >
        {actionDisplayLabel}
      </AmbientButton>
    );
  };

  useEffect(
    () => () => {
      stopRepeatingAction();
      suppressActionClickRef.current = null;
      tmuxCopyPressActiveRef.current = false;
      tmuxCopySuppressClickRef.current = false;
    },
    [stopRepeatingAction],
  );

  const shellCollapsed =
    (shellMode === "floating-collapsed" || collapsed) &&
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
    collapseAvailable,
    collapsed,
    onCollapsedChange,
  });

  return (
    <div
      ref={rootRef}
      className="ambient ambient-control amb-surface zterm-neo-quickbar"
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
              shortcutEditorOverlayRef.current?.contains(activeElement)) &&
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
          shellCollapsed || floatingMenuOpen
            ? "transparent"
            : "var(--amb-panel-bg)",
        borderTop:
          shellCollapsed || floatingMenuOpen
            ? "none"
            : "1px solid var(--amb-panel-border)",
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
        overlayBottomInsetStyle={overlayBottomInsetStyle}
        overlaySheetHeightStyle={overlaySheetHeightStyle}
        draftActions={draftActions}
        editingId={editingId}
        editingIndex={editingIndex}
        draftLabel={draftLabel}
        draftTextInput={draftTextInput}
        onClose={closeEditor}
        onOpenDraftForm={openDraftForm}
        onPersistDraftActions={persistDraftActions}
        onDeleteAction={(actionId) => {
          persistDraftActions(draftActions.filter((item) => item.id !== actionId));
          if (editingId === actionId) {
            setEditingId(null);
            setDraftLabel("");
            setDraftTextInput("");
          }
        }}
        onDraftLabelChange={(nextValue) => {
          setDraftLabel(nextValue);
          updateEditingAction(nextValue, draftTextInput);
        }}
        onDraftTextInputChange={(nextValue) => {
          setDraftTextInput(nextValue);
          updateEditingAction(draftLabel, nextValue);
        }}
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
        overlayBottomInsetStyle={overlayBottomInsetStyle}
        overlaySheetHeightStyle={overlaySheetHeightStyle}
        shortcutEditorOverlayRef={shortcutEditorOverlayRef}
        shortcutEditorScrollRef={shortcutEditorScrollRef}
        shortcutEditorMode={shortcutEditorMode}
        shortcutEditorTab={shortcutEditorTab}
        setShortcutEditorTab={setShortcutEditorTab}
        draftShortcutActions={draftShortcutActions}
        draftShortcutRow={draftShortcutRow}
        draftShortcutRowMeta={draftShortcutRowMeta}
        editingShortcutIndex={editingShortcutIndex}
        draftShortcutLabel={draftShortcutLabel}
        setDraftShortcutLabel={setDraftShortcutLabel}
        draftShortcutTextInput={draftShortcutTextInput}
        setDraftShortcutTextInput={setDraftShortcutTextInput}
        draftShortcutTokens={draftShortcutTokens}
        draftShortcutSequence={draftShortcutSequence}
        draftShortcutBuild={draftShortcutBuild}
        draftShortcutEffectiveError={draftShortcutEffectiveError}
        availableCommonShortcutTokens={availableCommonShortcutTokens}
        availableKeyboardShortcutTokens={availableKeyboardShortcutTokens}
        closeShortcutEditor={closeShortcutEditor}
        openShortcutForm={openShortcutForm}
        backToShortcutList={backToShortcutList}
        persistShortcutActions={persistShortcutActions}
        appendShortcutToken={appendShortcutToken}
        appendShortcutTextInput={appendShortcutTextInput}
        removeShortcutToken={removeShortcutToken}
        clearShortcutTokens={clearShortcutTokens}
        saveShortcutForm={saveShortcutForm}
      />

      {!remoteWindowMode && (
      <>
      <FloatingQuickMenuOverlay
        open={floatingMenuOpen && !editorOpen}
        activeSessionId={activeSessionId}
        keyboardInsetPx={keyboardInsetPx}
        floatingPanelRef={floatingPanelRef}
        floatingPanelBottomPx={floatingPanelBottomPx}
        floatingPanelTab={floatingPanelTab}
        setFloatingPanelTab={setFloatingPanelTab}
        setFloatingMenuOpen={setFloatingMenuOpen}
        quickInputTextareaRef={quickInputTextareaRef}
        quickInputValueRef={quickInputValueRef}
        quickInputValue={quickInputValue}
        persistQuickInputValue={persistQuickInputValue}
        sendSessionDraft={sendSessionDraft}
        openEditor={openEditor}
        sortedQuickActions={sortedQuickActions}
        handleQuickActionDoubleTap={handleQuickActionDoubleTap}
        isRemoteWindowTerminalOnlyAction={isRemoteWindowTerminalOnlyAction}
        captureSystemClipboard={captureSystemClipboard}
        clipboardBusy={clipboardBusy}
        clipboardError={clipboardError}
        clipboardHistory={clipboardHistory}
        handleClipboardDoubleTap={handleClipboardDoubleTap}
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
      {!editorOpen && !shortcutEditorOpen && (
        <>
        <AmbientButton
          data-quickbar-allow-pointer="true"
          type="button"
          tabIndex={-1}
          disabled={!fileTransferSupported}
          onFocus={(event) => event.currentTarget.blur()}
          onPointerDown={(event) => {
            if (event.pointerType === "touch") {
              return;
            }
            event.preventDefault();
            blurCurrentTarget(event.currentTarget);
            event.currentTarget.setPointerCapture(event.pointerId);
            const rect = event.currentTarget.getBoundingClientRect();
            floatingBubbleDragRef.current = {
              pointerId: event.pointerId,
              active: false,
              startX: event.clientX,
              startY: event.clientY,
              originX: rect.left,
              originY: rect.top,
              width: rect.width || FLOATING_BUBBLE_SIZE,
              height: rect.height || FLOATING_BUBBLE_SIZE,
            };
          }}
          onPointerMove={(event) => {
            if (event.pointerType === "touch") {
              return;
            }
            const drag = floatingBubbleDragRef.current;
            if (drag.pointerId !== event.pointerId) {
              return;
            }
            const deltaX = event.clientX - drag.startX;
            const deltaY = event.clientY - drag.startY;
            if (
              !drag.active &&
              Math.hypot(deltaX, deltaY) >= FLOATING_BUBBLE_DRAG_THRESHOLD_PX
            ) {
              drag.active = true;
              suppressBubbleClickRef.current = true;
            }
            if (!drag.active) {
              return;
            }
            event.preventDefault();
            setFloatingBubblePosition(
              clampFloatingBubblePosition(
                drag.originX + deltaX,
                drag.originY + deltaY,
                drag.width,
                drag.height,
                keyboardInsetPx,
              ),
            );
          }}
          onPointerUp={(event) => {
            if (event.pointerType === "touch") {
              return;
            }
            if (floatingBubbleDragRef.current.pointerId === event.pointerId) {
              if (floatingBubbleDragRef.current.active) {
                suppressBubbleClickRef.current = true;
                window.setTimeout(() => {
                  suppressBubbleClickRef.current = false;
                }, 180);
              }
              floatingBubbleDragRef.current.active = false;
              floatingBubbleDragRef.current.pointerId = -1;
            }
            event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={(event) => {
            if (event.pointerType === "touch") {
              return;
            }
            floatingBubbleDragRef.current.active = false;
            floatingBubbleDragRef.current.pointerId = -1;
            try {
              event.currentTarget.releasePointerCapture(event.pointerId);
            } catch (error) {
              console.warn(
                "[TerminalQuickBar] Failed to release file browser bubble pointer capture:",
                error,
              );
            }
          }}
          onClick={() => {
            if (!fileTransferSupported || suppressBubbleClickRef.current) {
              return;
            }
            setFloatingMenuOpen(false);
            onOpenFileTransfer?.("browser");
          }}
          onTouchStart={(event) => {
            event.stopPropagation();
            const touch = event.touches[0];
            if (!touch) {
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            floatingBubbleTouchDragRef.current = {
              active: false,
              moved: false,
              startX: touch.clientX,
              startY: touch.clientY,
              lastX: touch.clientX,
              lastY: touch.clientY,
              originX: rect.left,
              originY: rect.top,
              width: rect.width || FLOATING_BUBBLE_SIZE,
              height: rect.height || FLOATING_BUBBLE_SIZE,
            };
          }}
          onTouchMove={(event) => {
            const touch = event.touches[0];
            const drag = floatingBubbleTouchDragRef.current;
            if (!touch) {
              return;
            }
            drag.lastX = touch.clientX;
            drag.lastY = touch.clientY;
            const deltaX = touch.clientX - drag.startX;
            const deltaY = touch.clientY - drag.startY;
            if (
              !drag.active &&
              Math.hypot(deltaX, deltaY) >= FLOATING_BUBBLE_DRAG_THRESHOLD_PX
            ) {
              drag.active = true;
              suppressBubbleClickRef.current = true;
            }
            if (!drag.active) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            drag.moved = true;
            setFloatingBubblePosition(
              clampFloatingBubblePosition(
                drag.originX + deltaX,
                drag.originY + deltaY,
                drag.width,
                drag.height,
                keyboardInsetPx,
              ),
            );
          }}
          onTouchEnd={() => {
            if (floatingBubbleTouchDragRef.current.active) {
              suppressBubbleClickRef.current = true;
              window.setTimeout(() => {
                suppressBubbleClickRef.current = false;
              }, 180);
            }
            floatingBubbleTouchDragRef.current.active = false;
            floatingBubbleTouchDragRef.current.moved = false;
          }}
          onTouchCancel={() => {
            floatingBubbleTouchDragRef.current.active = false;
            floatingBubbleTouchDragRef.current.moved = false;
          }}
            style={{
              position: "fixed",
              right: collapsed
                ? `${FLOATING_BUBBLE_MARGIN}px`
                : floatingBubblePosition.x === null
                  ? `${FLOATING_BUBBLE_MARGIN}px`
                  : "auto",
              bottom: collapsed
                ? `calc(${FLOATING_BUBBLE_MARGIN}px + env(safe-area-inset-bottom, 0px))`
                : floatingBubblePosition.y === null
                  ? `calc(${floatingBubbleBottomPx + Math.max(0, keyboardInsetPx)}px + env(safe-area-inset-bottom, 0px))`
                  : "auto",
              left:
                collapsed || floatingBubblePosition.x === null
                  ? "auto"
                  : `${floatingBubblePosition.x}px`,
              top:
                collapsed || floatingBubblePosition.y === null
                  ? "auto"
                  : `${floatingBubblePosition.y}px`,
              zIndex: 128,
              width: `${FLOATING_BUBBLE_SIZE}px`,
              height: `${FLOATING_BUBBLE_SIZE}px`,
              borderRadius: "999px",
              border: "1px solid var(--amb-panel-border)",
              background: "var(--amb-panel-surface)",
              color: "var(--amb-panel-text)",
              fontSize: "20px",
              fontWeight: 800,
              boxShadow: "0 12px 30px var(--amb-panel-shadow)",
              transform: "none",
              touchAction: "none",
              cursor: fileTransferSupported ? "pointer" : "not-allowed",
              opacity: fileTransferSupported ? 1 : 0.58,
            }}
            aria-label="文件浏览"
            aria-disabled={!fileTransferSupported}
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2h8A1.5 1.5 0 0 1 21 8.5v8A1.5 1.5 0 0 1 19.5 18h-15A1.5 1.5 0 0 1 3 16.5z" />
            </svg>
        </AmbientButton>
        </>
      )}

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
          {virtualMicActive ? (
            <div
              data-testid="virtual-mic-ptt-bar"
              style={{
                position: "absolute",
                right: `${QUICK_BAR_SIDE_PADDING}px`,
                top: "-52px",
                zIndex: 25,
                display: "flex",
                alignItems: "center",
              }}
            >
              <AmbientButton
                type="button"
                data-testid="virtual-mic-ptt-button"
                aria-label={`按住语音输入 (${selectedPttKeyMeta.shortLabel})`}
                tabIndex={-1}
                disabled={!virtualMicSupported}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  blurCurrentTarget(event.currentTarget);
                  if (!virtualMicSupported) {
                    return;
                  }
                  pttHoldActiveRef.current = true;
                  onStartVirtualMicPtt?.(virtualMicPttKey);
                }}
                onPointerUp={() => {
                  if (pttHoldActiveRef.current) {
                    pttHoldActiveRef.current = false;
                    onStopVirtualMicPtt?.();
                  }
                }}
                onPointerCancel={() => {
                  if (pttHoldActiveRef.current) {
                    pttHoldActiveRef.current = false;
                    onStopVirtualMicPtt?.();
                  }
                }}
                onPointerLeave={() => {
                  if (pttHoldActiveRef.current) {
                    pttHoldActiveRef.current = false;
                    onStopVirtualMicPtt?.();
                  }
                }}
                style={{
                  width: "44px",
                  height: "44px",
                  minWidth: "44px",
                  minHeight: "44px",
                  padding: "2px",
                  borderRadius: "10px",
                  border: virtualMicPttActive
                    ? "1px solid #16a34a"
                    : "1px solid var(--amb-panel-border)",
                  background: virtualMicPttActive ? "#22c55e" : "#ffffff",
                  color: virtualMicPttActive ? "#ffffff" : "#111827",
                  fontSize: "11px",
                  fontWeight: 800,
                  lineHeight: 1.1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  boxShadow: "0 4px 12px var(--amb-panel-shadow)",
                  cursor: virtualMicSupported ? "pointer" : "not-allowed",
                  opacity: virtualMicSupported ? 1 : 0.45,
                  touchAction: "none",
                  userSelect: "none",
                  WebkitUserSelect: "none",
                }}
              >
                <span>语音</span>
                <span style={{ fontSize: "9px", opacity: 0.8 }}>{selectedPttKeyMeta.shortLabel}</span>
              </AmbientButton>
            </div>
          ) : null}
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
                  {topFixedActions.map((action) =>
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
                  {topFixedActions.map((action) =>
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
