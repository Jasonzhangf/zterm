// @policy-table
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS,
  REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS,
  createStorageSchemaTable,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import { MinimalIcon } from '../../components/MinimalIcon';
import {
  DEFAULT_MAC_QUICKBAR_DRAG_POLICY,
  MAC_QUICKBAR_BUTTON_ACTION_CHIPS,
  MAC_QUICKBAR_BUTTON_ACTION_TABLE,
  MAC_QUICKBAR_DRAG_CHIPS,
  MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS,
  MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE,
  formatShortcutDraftLabel,
  keyToDomCode,
  resolveQuickBarMicBadge,
} from '../../operators/mac-quickbar-chips';

export interface ClipboardHistoryItem {
  id: string;
  signature: string;
  kind: 'text' | 'link' | 'image';
  source: 'local' | 'remote';
  text?: string;
  imagePngBase64?: string;
  createdAt: number;
}

export interface MacQuickBarShortcut {
  id: string;
  label: string;
  key: string;
  code: string;
  sequence?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  custom?: boolean;
}

interface MacFloatingQuickBarProps {
  docked?: boolean;
  micActive?: boolean;
  micPending?: boolean;
  keysEnabled?: boolean;
  clipboardHistory: ClipboardHistoryItem[];
  onSendKey: (
    key: string,
    modifiers?: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; code?: string },
  ) => void;
  onSendText?: (sequence: string) => void;
  syncedShortcuts?: SyncedRemoteWindowShortcutItem[];
  onSyncShortcuts?: (items: SyncedRemoteWindowShortcutItem[]) => void;
  onToggleMic?: () => void;
  onCopyToLocal: (item: ClipboardHistoryItem) => void;
  onPasteToRemote: (item: ClipboardHistoryItem) => void;
  onSyncNow: () => void;
  fileTransferOpen?: boolean;
  onOpenWindowPicker?: () => void;
  onStageRelayout?: () => void;
  onToggleFileTransfer?: () => void;
  onPasteLocalClipboard?: () => void;
  onUploadImage?: (file: File) => void;
  onSendFileReveal?: (file: File) => void;
}

const MAC_QUICKBAR_CONFIG = {
  customShortcutsKey: 'zterm:mac-rw-custom-shortcuts:v1',
  positionKey: 'zterm:mac-rw-quickbar-pos:v1',
  collapsedKey: 'zterm:mac-rw-quickbar-collapsed:v1',
  singleShortcuts: [
    { id: 'esc', label: 'Esc', key: 'Escape', code: 'Escape' },
    { id: 'tab', label: 'Tab', key: 'Tab', code: 'Tab' },
    { id: 'shift-tab', label: '⇧Tab', key: 'Tab', code: 'Tab', shiftKey: true },
    { id: 'enter', label: 'Enter', key: 'Enter', code: 'Enter' },
    { id: 'space', label: 'Space', key: ' ', code: 'Space' },
    { id: 'arrow-up', label: '↑', key: 'ArrowUp', code: 'ArrowUp' },
    { id: 'arrow-down', label: '↓', key: 'ArrowDown', code: 'ArrowDown' },
    { id: 'arrow-left', label: '←', key: 'ArrowLeft', code: 'ArrowLeft' },
    { id: 'arrow-right', label: '→', key: 'ArrowRight', code: 'ArrowRight' },
    { id: 'home', label: 'Home', key: 'Home', code: 'Home' },
    { id: 'end', label: 'End', key: 'End', code: 'End' },
    { id: 'page-up', label: 'PgUp', key: 'PageUp', code: 'PageUp' },
    { id: 'page-down', label: 'PgDn', key: 'PageDown', code: 'PageDown' },
    { id: 'bksp', label: 'Bksp', key: 'Backspace', code: 'Backspace' },
    { id: 'del', label: 'Del', key: 'Delete', code: 'Delete' },
  ] as MacQuickBarShortcut[],
  ctrlShortcuts: [
    { id: 'ctrl-c', label: '^C', key: 'c', code: 'KeyC', ctrlKey: true },
    { id: 'ctrl-d', label: '^D', key: 'd', code: 'KeyD', ctrlKey: true },
    { id: 'ctrl-z', label: '^Z', key: 'z', code: 'KeyZ', ctrlKey: true },
    { id: 'ctrl-l', label: '^L', key: 'l', code: 'KeyL', ctrlKey: true },
    { id: 'ctrl-a', label: '^A', key: 'a', code: 'KeyA', ctrlKey: true },
    { id: 'ctrl-e', label: '^E', key: 'e', code: 'KeyE', ctrlKey: true },
    { id: 'ctrl-r', label: '^R', key: 'r', code: 'KeyR', ctrlKey: true },
  ] as MacQuickBarShortcut[],
  cmdShortcuts: [
    { id: 'cmd-c', label: '⌘C', key: 'c', code: 'KeyC', metaKey: true },
    { id: 'cmd-v', label: '⌘V', key: 'v', code: 'KeyV', metaKey: true },
    { id: 'cmd-x', label: '⌘X', key: 'x', code: 'KeyX', metaKey: true },
    { id: 'cmd-a', label: '⌘A', key: 'a', code: 'KeyA', metaKey: true },
    { id: 'cmd-z', label: '⌘Z', key: 'z', code: 'KeyZ', metaKey: true },
    { id: 'shift-cmd-z', label: '⇧⌘Z', key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true },
    { id: 'cmd-s', label: '⌘S', key: 's', code: 'KeyS', metaKey: true },
    { id: 'cmd-f', label: '⌘F', key: 'f', code: 'KeyF', metaKey: true },
    { id: 'cmd-w', label: '⌘W', key: 'w', code: 'KeyW', metaKey: true },
    { id: 'cmd-t', label: '⌘T', key: 't', code: 'KeyT', metaKey: true },
    { id: 'cmd-r', label: '⌘R', key: 'r', code: 'KeyR', metaKey: true },
    { id: 'cmd-tab', label: '⌘Tab', key: 'Tab', code: 'Tab', metaKey: true },
    { id: 'cmd-space', label: '⌘Space', key: ' ', code: 'Space', metaKey: true },
    { id: 'ctrl-cmd-a', label: '⌃⌘A 截屏', key: 'a', code: 'KeyA', ctrlKey: true, metaKey: true },
    { id: 'shift-cmd-4', label: '⇧⌘4 截屏', key: '4', code: 'Digit4', metaKey: true, shiftKey: true },
  ] as MacQuickBarShortcut[],
  phraseShortcuts: DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS.map((item) => ({
    id: item.id,
    label: item.label,
    key: '',
    code: '',
    sequence: item.sequence,
  })) as MacQuickBarShortcut[],
};

function activeBtnStyle(active: boolean, subtleBorder = false) {
  return {
    ...btnStyle,
    display: 'inline-flex' as const,
    alignItems: 'center' as const,
    gap: 4,
    background: active ? 'var(--shell-panelActive)' : undefined,
    color: active ? 'var(--shell-panelActiveText)' : undefined,
    borderColor: active
      ? (subtleBorder ? 'color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)' : 'currentColor')
      : undefined,
  };
}

function inlineBtnStyle() {
  return { ...btnStyle, display: 'inline-flex' as const, alignItems: 'center' as const, gap: 4 };
}

function handleSingleFileInputChange(
  event: React.ChangeEvent<HTMLInputElement>,
  onFile: (file: File) => void,
) {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = '';
  ((file) ? (() => { onFile(file); })() : undefined);
}

export const MAC_FLOATING_QUICKBAR_STORAGE_TABLE = createStorageSchemaTable({
  customShortcuts: {
    kind: 'custom',
    key: MAC_QUICKBAR_CONFIG.customShortcutsKey,
    fallback: [] as MacQuickBarShortcut[],
    parse(raw) {
return (!raw) ? (() => { return []; })() : (() => {
const parsed = JSON.parse(raw);
return Array.isArray(parsed) ? parsed : [];
})();
},
    serialize: (items) => JSON.stringify(items),
  },
  offset: {
    kind: 'custom',
    key: MAC_QUICKBAR_CONFIG.positionKey,
    fallback: { x: 0, y: 0 },
    parse(raw) {
return (!raw) ? (() => { return { x: 0, y: 0 }; })() : (() => {
const parsed = JSON.parse(raw) as { x?: number; y?: number };
return {
        x: typeof parsed?.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
        y: typeof parsed?.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
      };
})();
},
    serialize: (offset) => JSON.stringify(offset),
  },
  collapsed: {
    kind: 'boolean',
    key: MAC_QUICKBAR_CONFIG.collapsedKey,
    fallback: true,
  },
});

const readCustomShortcuts = () => MAC_FLOATING_QUICKBAR_STORAGE_TABLE.customShortcuts.read();
const writeCustomShortcuts = (items: MacQuickBarShortcut[]) => {
  MAC_FLOATING_QUICKBAR_STORAGE_TABLE.customShortcuts.write(items);
};
const readQuickBarOffset = () => MAC_FLOATING_QUICKBAR_STORAGE_TABLE.offset.read();
const writeQuickBarOffset = (offset: { x: number; y: number }) => {
  MAC_FLOATING_QUICKBAR_STORAGE_TABLE.offset.write(offset);
};
const readQuickBarCollapsed = () => MAC_FLOATING_QUICKBAR_STORAGE_TABLE.collapsed.read();
const writeQuickBarCollapsed = (collapsed: boolean) => {
  MAC_FLOATING_QUICKBAR_STORAGE_TABLE.collapsed.write(collapsed);
};

const btnStyle = {
  fontSize: 13,
  fontWeight: 500,
  padding: '4px var(--mac-shortcut-inset, 10px)',
  borderRadius: 8,
  minWidth: 36,
  minHeight: 30,
  height: 30,
  flexShrink: 0,
  whiteSpace: 'nowrap' as const,
};

export function MacFloatingQuickBar({
  docked = false,
  micActive = false,
  micPending = false,
  keysEnabled = true,
  clipboardHistory,
  onSendKey,
  onSendText,
  syncedShortcuts,
  onSyncShortcuts,
  onToggleMic,
  onCopyToLocal,
  onPasteToRemote,
  onSyncNow,
  fileTransferOpen = false,
  onOpenWindowPicker,
  onStageRelayout,
  onToggleFileTransfer,
  onPasteLocalClipboard,
  onUploadImage,
  onSendFileReveal,
}: MacFloatingQuickBarProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() => readQuickBarCollapsed());
  const [relayoutFeedback, setRelayoutFeedback] = useState(false);
  const [clipboardDialogOpen, setClipboardDialogOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [customShortcuts, setCustomShortcuts] = useState<MacQuickBarShortcut[]>(() => readCustomShortcuts());
  const [offset, setOffset] = useState<{ x: number; y: number }>(() => readQuickBarOffset());

  const [draftLabel, setDraftLabel] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [draftMeta, setDraftMeta] = useState(true);
  const [draftCtrl, setDraftCtrl] = useState(false);
  const [draftAlt, setDraftAlt] = useState(false);
  const [draftShift, setDraftShift] = useState(false);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const sendFileRevealInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const [repeatingId, setRepeatingId] = useState<string | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const stopRepeating = useCallback(() => {
    ((repeatIntervalRef.current !== null) ? (() => {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    })() : undefined);
    setRepeatingId(null);
  }, []);

  const clearLongPressTimer = useCallback(() => {
    ((longPressTimerRef.current !== null) ? (() => {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    })() : undefined);
  }, []);

  useEffect(() => {
    ((!keysEnabled) ? (() => {
      clearLongPressTimer();
      stopRepeating();
    })() : undefined);
  }, [keysEnabled, clearLongPressTimer, stopRepeating]);

  useEffect(() => () => {
    clearLongPressTimer();
    ((repeatIntervalRef.current !== null) ? (() => {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    })() : undefined);
  }, [clearLongPressTimer]);

  // Apply synced custom shortcuts from daemon (shared with Android).
  useEffect(() => {
return (!syncedShortcuts || syncedShortcuts.length === 0) ? (() => { return; })() : (() => {
const syncedCustom: MacQuickBarShortcut[] = syncedShortcuts
      .filter((item) => !item.builtIn)
      .map((item) => ({
        id: item.id,
        label: item.label,
        key: item.keyInput?.key ?? '',
        code: item.keyInput?.code ?? '',
        ...(item.sequence ? { sequence: item.sequence } : {}),
        ...(item.keyInput?.ctrlKey ? { ctrlKey: true } : {}),
        ...(item.keyInput?.metaKey ? { metaKey: true } : {}),
        ...(item.keyInput?.altKey ? { altKey: true } : {}),
        ...(item.keyInput?.shiftKey ? { shiftKey: true } : {}),
        custom: true,
      }));
setCustomShortcuts(syncedCustom);
writeCustomShortcuts(syncedCustom);
})();
}, [syncedShortcuts]);

  const toSyncedItems = (items: MacQuickBarShortcut[]): SyncedRemoteWindowShortcutItem[] =>
    items.map((sc, idx) => ({
      id: sc.id,
      label: sc.label,
      ...(sc.sequence
        ? { sequence: sc.sequence }
        : {
          keyInput: {
            key: sc.key,
            code: sc.code,
            ...(sc.metaKey ? { metaKey: true } : {}),
            ...(sc.ctrlKey ? { ctrlKey: true } : {}),
            ...(sc.altKey ? { altKey: true } : {}),
            ...(sc.shiftKey ? { shiftKey: true } : {}),
          },
        }),
      order: 100 + idx,
    }));

  const fireShortcut = useCallback((sc: MacQuickBarShortcut) => {
const route = MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, sc);
return (route.dispatchKind === 'send-text' && sc.sequence) ? (() => {
      onSendText?.(sc.sequence);
      return;
    })() : (() => {
onSendKey(sc.key, {
      code: sc.code,
      ctrlKey: sc.ctrlKey,
      metaKey: sc.metaKey,
      altKey: sc.altKey,
      shiftKey: sc.shiftKey,
    });
})();
}, [onSendKey, onSendText]);

  const navShortcuts = [
    ...MAC_QUICKBAR_CONFIG.singleShortcuts,
    ...customShortcuts.filter((sc) => MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, sc).rowBucket === 'single-row'),
  ];
  const phraseAndCustomShortcuts = [
    ...MAC_QUICKBAR_CONFIG.phraseShortcuts,
    ...customShortcuts.filter((sc) => MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, sc).rowBucket === 'combo-row'),
  ];
  const shortcutCategories = [
    { id: 'nav', label: '导航与控制', items: navShortcuts },
    { id: 'ctrl', label: '终端 Ctrl', items: MAC_QUICKBAR_CONFIG.ctrlShortcuts },
    { id: 'cmd', label: '系统 ⌘', items: MAC_QUICKBAR_CONFIG.cmdShortcuts },
    { id: 'phrase-custom', label: '短语与自定义', items: phraseAndCustomShortcuts },
  ].filter((category) => category.items.length > 0);

  const handleDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
return (e.button !== 0) ? (() => { return; })() : (() => {
e.stopPropagation();
dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: offset.x,
      originY: offset.y,
      moved: false,
    };
try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
})();
};

  const handleDragPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
const drag = dragRef.current;
return (!drag) ? (() => { return; })() : (() => {
const plan = MAC_QUICKBAR_DRAG_CHIPS.run(DEFAULT_MAC_QUICKBAR_DRAG_POLICY, {
      phase: 'move',
      pointerMatches: drag.pointerId === e.pointerId,
      alreadyMoved: drag.moved,
      dx: e.clientX - drag.startX,
      dy: e.clientY - drag.startY,
      originX: drag.originX,
      originY: drag.originY,
    });
return (plan.outcome === 'ignore') ? (() => { return; })() : (() => {
drag.moved = plan.moved;
((plan.outcome === 'update-offset' && plan.nextOffset) ? (() => {
      setOffset(plan.nextOffset);
    })() : undefined);
})();
})();
};

  const handleDragPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
const drag = dragRef.current;
return (!drag || drag.pointerId !== e.pointerId) ? (() => { return; })() : (() => {
try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
const plan = MAC_QUICKBAR_DRAG_CHIPS.run(DEFAULT_MAC_QUICKBAR_DRAG_POLICY, {
      phase: 'up',
      pointerMatches: true,
      alreadyMoved: drag.moved,
      dx: e.clientX - drag.startX,
      dy: e.clientY - drag.startY,
      originX: drag.originX,
      originY: drag.originY,
    });
((plan.outcome === 'commit-offset-and-suppress-click' && plan.nextOffset) ? (() => {
      setOffset(plan.nextOffset);
      writeQuickBarOffset(plan.nextOffset);
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 180);
    })() : undefined);
dragRef.current = null;
})();
};

  const handleAddShortcut = () => {
const key = draftKey.trim();
return (!key) ? (() => { return; })() : (() => {
const label = formatShortcutDraftLabel({
      draftLabel,
      key,
      ctrlKey: draftCtrl,
      altKey: draftAlt,
      shiftKey: draftShift,
      metaKey: draftMeta,
    });
const nextItem: MacQuickBarShortcut = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      key,
      code: keyToDomCode(key),
      ...(draftMeta ? { metaKey: true } : {}),
      ...(draftCtrl ? { ctrlKey: true } : {}),
      ...(draftAlt ? { altKey: true } : {}),
      ...(draftShift ? { shiftKey: true } : {}),
      custom: true,
    };
const next = [...customShortcuts, nextItem];
setCustomShortcuts(next);
writeCustomShortcuts(next);
onSyncShortcuts?.(toSyncedItems(next));
setDraftLabel('');
setDraftKey('');
})();
};

  const handleDeleteShortcut = (id: string) => {
    const next = customShortcuts.filter((item) => item.id !== id);
    setCustomShortcuts(next);
    writeCustomShortcuts(next);
    onSyncShortcuts?.(toSyncedItems(next));
  };

  const renderShortcutBtn = (sc: MacQuickBarShortcut) => {
    const isRepeating = repeatingId === sc.id;
    return (
      <button
        key={sc.id}
        type="button"
        className="mac-secondary-button"
        title={isRepeating ? '持续输出中，短按取消' : '短按发送，长按开启持续输出'}
        data-repeating={isRepeating ? 'true' : undefined}
        disabled={!keysEnabled}
        style={btnStyle}
        onPointerDown={(e) => {
return (!keysEnabled || e.button !== 0) ? (() => { return; })() : (() => {
longPressTriggeredRef.current = false;
clearLongPressTimer();
longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            longPressTriggeredRef.current = true;
            stopRepeating();
            setRepeatingId(sc.id);
            fireShortcut(sc);
            const { repeatIntervalMs } = MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, sc);
            repeatIntervalRef.current = window.setInterval(() => {
              fireShortcut(sc);
            }, repeatIntervalMs);
          }, REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS);
})();
}}
        onPointerUp={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onClick={() => {
const decision = MAC_QUICKBAR_BUTTON_ACTION_CHIPS.run(MAC_QUICKBAR_BUTTON_ACTION_TABLE, {
            keysEnabled,
            longPressTriggered: longPressTriggeredRef.current,
            isRepeating: repeatingId === sc.id,
          });
((decision.clearsLongPressFlag) ? (() => {
            longPressTriggeredRef.current = false;
          })() : undefined);
return (decision.action === 'stop-repeat') ? (() => {
            stopRepeating();
            return;
          })() : (() => {
((decision.action === 'fire-shortcut') ? (() => {
            fireShortcut(sc);
          })() : undefined);
})();
}}
      >
        {isRepeating ? `⟳ ${sc.label}` : sc.label}
      </button>
    );
  };

  const setCollapsedState = useCallback((nextCollapsed: boolean) => {
    setCollapsed(nextCollapsed);
    writeQuickBarCollapsed(nextCollapsed);
  }, []);

  const quickBarBody = (
    <>
      {onUploadImage ? (
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => handleSingleFileInputChange(e, onUploadImage)}
        />
      ) : null}
      {onSendFileReveal ? (
        <input
          ref={sendFileRevealInputRef}
          type="file"
          data-testid="mac-quickbar-send-file-reveal-input"
          style={{ display: 'none' }}
          onChange={(e) => handleSingleFileInputChange(e, onSendFileReveal)}
        />
      ) : null}

      <div
        className="mac-floating-quickbar"
        data-testid="mac-floating-quickbar"
        data-collapsed={collapsed ? 'true' : 'false'}
        role="toolbar"
        aria-label="Remote input shortcuts"
        onPointerDown={(e) => e.stopPropagation()}
        onWheelCapture={(e) => e.stopPropagation()}
        onKeyDownCapture={(e) => e.stopPropagation()}
        onKeyUpCapture={(e) => e.stopPropagation()}
        style={docked ? {
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: collapsed ? '4px 10px' : '8px 10px',
          minHeight: collapsed ? 32 : undefined,
          background: 'var(--shell-panelSurface)',
          color: 'var(--shell-panelText)',
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
          borderRadius: collapsed ? 999 : 10,
          zIndex: 30,
          boxShadow: 'none',
          width: collapsed ? 'auto' : '100%',
          maxWidth: '100%',
          flex: collapsed ? '0 0 auto' : '1 0 100%',
          order: collapsed ? 0 : 3,
          boxSizing: 'border-box',
          userSelect: 'none',
        } : {
          position: 'absolute',
          bottom: 10,
          left: '50%',
          transform: `translate3d(calc(-50% + ${offset.x}px), ${offset.y}px, 0)`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: collapsed ? '4px 12px' : '10px 12px',
          minHeight: collapsed ? 32 : undefined,
          background: 'var(--shell-panelSurface)',
          color: 'var(--shell-panelText)',
          backdropFilter: 'blur(12px)',
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
          borderRadius: collapsed ? 999 : 14,
          zIndex: 1250,
          boxShadow: '0 8px 28px color-mix(in srgb, var(--shell-panelText) 20%, transparent)',
          width: collapsed ? 'auto' : 440,
          maxWidth: 'calc(100% - 24px)',
          boxSizing: 'border-box',
          userSelect: 'none',
        }}
      >
        {editorOpen ? (
          <div
            data-testid="mac-quickbar-shortcut-editor"
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              bottom: docked ? 'calc(100% + 8px)' : 'calc(100% + 10px)',
              left: '50%',
              transform: 'translateX(-50%)',
              width: 380,
              maxWidth: 'calc(100vw - 24px)',
              background: 'var(--shell-panelSurface)',
              border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
              borderRadius: 12,
              padding: 12,
              zIndex: 1320,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              boxShadow: '0 18px 48px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
              color: 'var(--shell-panelText)',
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>自定义快捷键</strong>
              <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '3px 10px', minHeight: 28 }} onClick={() => setEditorOpen(false)}>
                关闭
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                value={draftLabel}
                onChange={(e) => setDraftLabel(e.target.value)}
                placeholder="按钮名 (如 保存)"
                style={{ flex: 1, minWidth: 0, padding: '5px 8px', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', fontSize: 13 }}
              />
              <input
                type="text"
                value={draftKey}
                onChange={(e) => setDraftKey(e.target.value)}
                placeholder="按键 (如 s / Enter)"
                style={{ width: 124, padding: '5px 8px', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', fontSize: 13 }}
              />
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {[
                { label: '⌘', active: draftMeta, toggle: () => setDraftMeta((v) => !v) },
                { label: '⌃', active: draftCtrl, toggle: () => setDraftCtrl((v) => !v) },
                { label: '⌥', active: draftAlt, toggle: () => setDraftAlt((v) => !v) },
                { label: '⇧', active: draftShift, toggle: () => setDraftShift((v) => !v) },
              ].map((m) => (
                <button
                  key={m.label}
                  type="button"
                  className="mac-secondary-button"
                  onClick={m.toggle}
                  style={{
                    fontSize: 13,
                    padding: '3px 10px',
                    minHeight: 28,
                    background: m.active ? 'var(--shell-panelActive)' : undefined,
                    color: m.active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: m.active ? 'currentColor' : undefined,
                  }}
                >
                  {m.label}
                </button>
              ))}
              <button
                type="button"
                className="mac-primary-button"
                style={{ marginLeft: 'auto', fontSize: 12, padding: '4px 12px', minHeight: 28 }}
                onClick={handleAddShortcut}
              >
                + 添加
              </button>
            </div>
            {customShortcuts.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)' }}>
                {customShortcuts.map((item) => (
                  <span key={item.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', borderRadius: 6, background: 'var(--shell-panelBg)', border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', fontSize: 12 }}>
                    <span>{item.label}</span>
                    <button type="button" onClick={() => handleDeleteShortcut(item.id)} style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', padding: 0, fontSize: 13 }}>
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {clipboardDialogOpen ? (
          <div
            data-testid="mac-clipboard-history-dialog"
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              bottom: docked ? 'calc(100% + 8px)' : 'calc(100% + 10px)',
              left: '50%',
              transform: 'translateX(-50%)',
              width: 460,
              maxWidth: 'calc(100vw - 24px)',
              maxHeight: 360,
              background: 'var(--shell-panelSurface)',
              border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
              borderRadius: 12,
              padding: 12,
              zIndex: 1300,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              boxShadow: '0 18px 48px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
              color: 'var(--shell-panelText)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 14 }}>剪贴板共享对话（文字 · 链接 · 图片）</strong>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '3px 10px', minHeight: 28 }} onClick={onSyncNow}>
                  立即同步
                </button>
                <button
                  type="button"
                  className="mac-secondary-button"
                  style={{ fontSize: 12, padding: '3px 10px', minHeight: 28 }}
                  onClick={() => setClipboardDialogOpen(false)}
                >
                  关闭
                </button>
              </div>
            </div>

            <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
              {clipboardHistory.length === 0 ? (
                <div style={{ fontSize: 13, opacity: 0.75, padding: '16px 0', textAlign: 'center' }}>
                  暂无剪贴板记录，复制文字、链接或图片后会自动幂等同步
                </div>
              ) : (
                clipboardHistory.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      background: 'var(--shell-panelBg)',
                      border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 18%, transparent)',
                      borderRadius: 8,
                      padding: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, opacity: 0.75 }}>
                      <span>{item.source === 'remote' ? '宿主机 → 本机' : '本机 → 宿主机'} · {item.kind}</span>
                      <span>{new Date(item.createdAt).toLocaleTimeString()}</span>
                    </div>
                    {item.imagePngBase64 ? (
                      <img
                        src={`data:image/png;base64,${item.imagePngBase64}`}
                        alt="clipboard"
                        style={{ maxHeight: 110, maxWidth: '100%', objectFit: 'contain', borderRadius: 6, alignSelf: 'flex-start' }}
                      />
                    ) : (
                      <div style={{ fontSize: 13, wordBreak: 'break-all', whiteSpace: 'pre-wrap', maxHeight: 72, overflow: 'hidden' }}>
                        {item.text}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '3px 10px', minHeight: 28 }} onClick={() => onCopyToLocal(item)}>
                        复制到本机
                      </button>
                      <button type="button" className="mac-primary-button" style={{ fontSize: 12, padding: '3px 10px', minHeight: 28 }} onClick={() => onPasteToRemote(item)}>
                        粘贴到远端
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}

        {collapsed ? (
          <button
            type="button"
            data-testid="mac-quickbar-toggle"
            aria-label="展开快捷键"
            aria-expanded="false"
            onPointerDown={docked ? undefined : handleDragPointerDown}
            onPointerMove={docked ? undefined : handleDragPointerMove}
            onPointerUp={docked ? undefined : handleDragPointerUp}
            onClick={() => {
              ((docked || !suppressClickRef.current) ? (() => { setCollapsedState(false); })() : undefined);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: docked ? 'pointer' : 'grab',
              fontSize: 13,
              fontWeight: 600,
              background: 'transparent',
              border: 'none',
              color: 'var(--shell-panelText)',
              padding: '4px 6px',
              whiteSpace: 'nowrap',
            }}
            title={docked ? '点击展开快捷键' : '拖拽移动位置，点击展开快捷键'}
          >
            {!docked ? <span data-testid="mac-quickbar-drag-handle" style={{ opacity: 0.65 }}>⠿</span> : null}
            <MinimalIcon name="keyboard" size={15} />
            <span>快捷键</span>
          </button>
        ) : (
          <div
            data-testid="mac-quickbar-scroll-body"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: docked ? 8 : 10,
              maxHeight: docked ? 320 : 'min(430px, calc(100vh - 96px))',
              overflowY: 'auto',
            }}
          >
            {/* Header & Utility Actions */}
            <div data-testid="mac-quickbar-row-1" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {!docked ? (
                    <span
                      data-testid="mac-quickbar-drag-handle"
                      onPointerDown={handleDragPointerDown}
                      onPointerMove={handleDragPointerMove}
                      onPointerUp={handleDragPointerUp}
                      title="拖拽移动快捷栏"
                      style={{ cursor: 'grab', padding: '2px 4px', opacity: 0.7, fontSize: 14 }}
                    >
                      ⠿
                    </span>
                  ) : null}
                  <MinimalIcon name="keyboard" size={15} />
                  <span style={{ fontSize: 13, fontWeight: 700 }}>快捷键</span>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-add-shortcut"
                    style={btnStyle}
                    onClick={() => setEditorOpen((v) => !v)}
                  >
                    + 快捷键
                  </button>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-collapse"
                    aria-label="收起快捷键"
                    aria-expanded="true"
                    style={btnStyle}
                    title="收起快捷栏"
                    onClick={() => setCollapsedState(true)}
                  >
                    − 收起
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 6,
                  paddingBottom: 8,
                  borderBottom: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)',
                }}
              >
                {onPasteLocalClipboard ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    style={btnStyle}
                    title="将本机剪贴板文本粘贴到远端"
                    onClick={onPasteLocalClipboard}
                  >
                    贴入
                  </button>
                ) : null}
                {onToggleMic ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    style={activeBtnStyle(micActive)}
                    title="语音虚拟麦克风"
                    onClick={onToggleMic}
                  >
                    <MinimalIcon name="mic" size={14} />
                    {resolveQuickBarMicBadge(micPending, micActive)}
                  </button>
                ) : null}
                {onOpenWindowPicker ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-window-picker"
                    style={inlineBtnStyle()}
                    title="快速选择或打开新的串流窗口"
                    onClick={onOpenWindowPicker}
                  >
                    + 选窗口
                  </button>
                ) : null}
                {onStageRelayout ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-stage-relayout"
                    style={activeBtnStyle(relayoutFeedback)}
                    title="一键排版远端桌面窗口（按比例对齐位置与尺寸）"
                    onClick={() => {
                      onStageRelayout();
                      setRelayoutFeedback(true);
                      window.setTimeout(() => setRelayoutFeedback(false), 1500);
                    }}
                  >
                    ⊞ {relayoutFeedback ? '已排版' : '一键排版'}
                  </button>
                ) : null}
                {onUploadImage ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    style={inlineBtnStyle()}
                    title="选择图片发送到远端并粘贴"
                    onClick={() => imageInputRef.current?.click()}
                  >
                    <MinimalIcon name="image" size={14} /> 传图
                  </button>
                ) : null}
                {onSendFileReveal ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-send-file-reveal"
                    style={inlineBtnStyle()}
                    title="传输文件到远端下载目录并弹窗定位"
                    onClick={() => sendFileRevealInputRef.current?.click()}
                  >
                    发文件
                  </button>
                ) : null}
                {onToggleFileTransfer ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-file-transfer-toggle"
                    style={activeBtnStyle(fileTransferOpen, true)}
                    title="打开右侧双向文件浏览与传输 (FTP)"
                    onClick={onToggleFileTransfer}
                  >
                    <MinimalIcon name="folder" size={14} /> 文件
                  </button>
                ) : null}
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-quickbar-clipboard-dialog-toggle"
                  style={activeBtnStyle(clipboardDialogOpen, true)}
                  onClick={() => setClipboardDialogOpen((v) => !v)}
                >
                  <MinimalIcon name="clipboard" size={14} /> {clipboardHistory.length}
                </button>
              </div>
            </div>

            {/* Categorized Multi-Row Shortcut Grid */}
            <div data-testid="mac-quickbar-row-2" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {shortcutCategories.map((category) => (
                <section
                  key={category.id}
                  data-testid={`mac-quickbar-category-${category.id}`}
                  aria-label={category.label}
                  style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--shell-panelMuted)',
                      letterSpacing: 0.3,
                    }}
                  >
                    {category.label}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    {category.items.map(renderShortcutBtn)}
                  </div>
                </section>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );

  return quickBarBody;
}
