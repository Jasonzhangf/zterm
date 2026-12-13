import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS,
  REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
  REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS,
  REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS,
  createStorageSchemaTable,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import { MinimalIcon } from '../../components/MinimalIcon';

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
  micActive: boolean;
  micPending: boolean;
  clipboardHistory: ClipboardHistoryItem[];
  onSendKey: (
    key: string,
    modifiers?: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; code?: string },
  ) => void;
  onSendText?: (sequence: string) => void;
  syncedShortcuts?: SyncedRemoteWindowShortcutItem[];
  onSyncShortcuts?: (items: SyncedRemoteWindowShortcutItem[]) => void;
  onToggleMic: () => void;
  onCopyToLocal: (item: ClipboardHistoryItem) => void;
  onPasteToRemote: (item: ClipboardHistoryItem) => void;
  onSyncNow: () => void;
  fileTransferOpen?: boolean;
  onOpenWindowPicker?: () => void;
  onToggleFileTransfer?: () => void;
  onPasteLocalClipboard?: () => void;
  onUploadImage?: (file: File) => void;
  onSendFileReveal?: (file: File) => void;
  cornerInputOnly?: boolean;
}

const MAC_QUICKBAR_CONFIG = {
  customShortcutsKey: 'zterm:mac-rw-custom-shortcuts:v1',
  positionKey: 'zterm:mac-rw-quickbar-pos:v1',
  dragThresholdPx: 6,
  singleShortcuts: [
    { id: 'esc', label: 'Esc', key: 'Escape', code: 'Escape' },
    { id: 'tab', label: 'Tab', key: 'Tab', code: 'Tab' },
    { id: 'enter', label: 'Enter', key: 'Enter', code: 'Enter' },
    { id: 'arrow-up', label: '↑', key: 'ArrowUp', code: 'ArrowUp' },
    { id: 'arrow-down', label: '↓', key: 'ArrowDown', code: 'ArrowDown' },
    { id: 'arrow-left', label: '←', key: 'ArrowLeft', code: 'ArrowLeft' },
    { id: 'arrow-right', label: '→', key: 'ArrowRight', code: 'ArrowRight' },
    { id: 'bksp', label: 'Bksp', key: 'Backspace', code: 'Backspace' },
  ] as MacQuickBarShortcut[],
  comboShortcuts: [
    { id: 'ctrl-c', label: '^C', key: 'c', code: 'KeyC', ctrlKey: true },
    { id: 'ctrl-d', label: '^D', key: 'd', code: 'KeyD', ctrlKey: true },
    { id: 'ctrl-z', label: '^Z', key: 'z', code: 'KeyZ', ctrlKey: true },
    { id: 'cmd-c', label: '⌘C', key: 'c', code: 'KeyC', metaKey: true },
    { id: 'cmd-v', label: '⌘V', key: 'v', code: 'KeyV', metaKey: true },
    { id: 'cmd-a', label: '⌘A', key: 'a', code: 'KeyA', metaKey: true },
    { id: 'ctrl-cmd-a', label: '⌃⌘A 截屏', key: 'a', code: 'KeyA', ctrlKey: true, metaKey: true },
  ] as MacQuickBarShortcut[],
  phraseShortcuts: DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS.map((item) => ({
    id: item.id,
    label: item.label,
    key: '',
    code: '',
    sequence: item.sequence,
  })) as MacQuickBarShortcut[],
};

function isComboShortcut(sc: MacQuickBarShortcut): boolean {
  return Boolean(sc.ctrlKey || sc.metaKey || sc.altKey || sc.shiftKey);
}

function keyToDomCode(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (/^[a-zA-Z]$/.test(trimmed)) return `Key${trimmed.toUpperCase()}`;
  if (/^[0-9]$/.test(trimmed)) return `Digit${trimmed}`;
  if (trimmed === ' ') return 'Space';
  return trimmed;
}

export const MAC_FLOATING_QUICKBAR_STORAGE_TABLE = createStorageSchemaTable({
  customShortcuts: {
    kind: 'custom',
    key: MAC_QUICKBAR_CONFIG.customShortcutsKey,
    fallback: [] as MacQuickBarShortcut[],
    parse(raw) {
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    },
    serialize: (items) => JSON.stringify(items),
  },
  offset: {
    kind: 'custom',
    key: MAC_QUICKBAR_CONFIG.positionKey,
    fallback: { x: 0, y: 0 },
    parse(raw) {
      if (!raw) return { x: 0, y: 0 };
      const parsed = JSON.parse(raw) as { x?: number; y?: number };
      return {
        x: typeof parsed?.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
        y: typeof parsed?.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
      };
    },
    serialize: (offset) => JSON.stringify(offset),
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

const btnStyle = {
  fontSize: 11,
  padding: '3px 8px',
  borderRadius: 7,
  minWidth: 28,
  height: 26,
  flexShrink: 0,
  whiteSpace: 'nowrap' as const,
};

export function MacFloatingQuickBar({
  micActive,
  micPending,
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
  onToggleFileTransfer,
  onPasteLocalClipboard,
  onUploadImage,
  onSendFileReveal,
  cornerInputOnly = false,
}: MacFloatingQuickBarProps) {
  const [collapsed, setCollapsed] = useState(false);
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
    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
    setRepeatingId(null);
  }, []);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    clearLongPressTimer();
    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, [clearLongPressTimer]);

  // Apply synced custom shortcuts from daemon (shared with Android).
  useEffect(() => {
    if (!syncedShortcuts || syncedShortcuts.length === 0) return;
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
    if (sc.sequence) {
      onSendText?.(sc.sequence);
      return;
    }
    onSendKey(sc.key, {
      code: sc.code,
      ctrlKey: sc.ctrlKey,
      metaKey: sc.metaKey,
      altKey: sc.altKey,
      shiftKey: sc.shiftKey,
    });
  }, [onSendKey, onSendText]);

  const singleRowShortcuts = [
    ...MAC_QUICKBAR_CONFIG.singleShortcuts,
    ...customShortcuts.filter((sc) => !isComboShortcut(sc) && !sc.sequence),
  ];
  const comboRowShortcuts = [
    ...MAC_QUICKBAR_CONFIG.phraseShortcuts,
    ...MAC_QUICKBAR_CONFIG.comboShortcuts,
    ...customShortcuts.filter((sc) => isComboShortcut(sc) || Boolean(sc.sequence)),
  ];

  const handleDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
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
  };

  const handleDragPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) >= MAC_QUICKBAR_CONFIG.dragThresholdPx) {
      drag.moved = true;
    }
    if (drag.moved) {
      setOffset({ x: Math.round(drag.originX + dx), y: Math.round(drag.originY + dy) });
    }
  };

  const handleDragPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (drag.moved) {
      const next = {
        x: Math.round(drag.originX + (e.clientX - drag.startX)),
        y: Math.round(drag.originY + (e.clientY - drag.startY)),
      };
      setOffset(next);
      writeQuickBarOffset(next);
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 180);
    }
    dragRef.current = null;
  };

  const handleAddShortcut = () => {
    const key = draftKey.trim();
    const label = draftLabel.trim() || `${draftCtrl ? '⌃' : ''}${draftAlt ? '⌥' : ''}${draftShift ? '⇧' : ''}${draftMeta ? '⌘' : ''}${key.toUpperCase()}`;
    if (!key) return;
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
        style={{
          ...btnStyle,
          ...(isRepeating
            ? {
              background: 'rgba(245, 158, 11, 0.22)',
              color: '#fde68a',
              borderColor: 'rgba(245, 158, 11, 0.72)',
            }
            : {}),
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          longPressTriggeredRef.current = false;
          clearLongPressTimer();
          longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            longPressTriggeredRef.current = true;
            stopRepeating();
            setRepeatingId(sc.id);
            fireShortcut(sc);
            const intervalMs = sc.sequence
              ? REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS
              : REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS;
            repeatIntervalRef.current = window.setInterval(() => {
              fireShortcut(sc);
            }, intervalMs);
          }, REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS);
        }}
        onPointerUp={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onClick={() => {
          if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
          }
          if (repeatingId === sc.id) {
            stopRepeating();
            return;
          }
          fireShortcut(sc);
        }}
      >
        {isRepeating ? `⟳ ${sc.label}` : sc.label}
      </button>
    );
  };

  return (
    <>
      {onUploadImage ? (
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) onUploadImage(file);
          }}
        />
      ) : null}
      {onSendFileReveal ? (
        <input
          ref={sendFileRevealInputRef}
          type="file"
          data-testid="mac-quickbar-send-file-reveal-input"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) onSendFileReveal(file);
          }}
        />
      ) : null}

      {editorOpen ? (
        <div
          data-testid="mac-quickbar-shortcut-editor"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            bottom: 92,
            left: '50%',
            transform: 'translateX(-50%)',
            width: 360,
            maxWidth: 'calc(100% - 24px)',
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
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>自定义快捷键</strong>
            <button type="button" className="mac-secondary-button" style={{ fontSize: 11, padding: '2px 8px' }} onClick={() => setEditorOpen(false)}>
              关闭
            </button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={draftLabel}
              onChange={(e) => setDraftLabel(e.target.value)}
              placeholder="按钮名 (如 保存)"
              style={{ flex: 1, minWidth: 0, padding: '4px 8px', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', fontSize: 12 }}
            />
            <input
              type="text"
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              placeholder="按键 (如 s / Enter)"
              style={{ width: 110, padding: '4px 8px', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', fontSize: 12 }}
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
                  fontSize: 11,
                  padding: '2px 8px',
                  background: m.active ? 'rgba(226, 232, 240, 0.1)' : undefined,
                  color: m.active ? '#f1f5f9' : undefined,
                  borderColor: m.active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                }}
              >
                {m.label}
              </button>
            ))}
            <button
              type="button"
              className="mac-primary-button"
              style={{ marginLeft: 'auto', fontSize: 11, padding: '3px 10px' }}
              onClick={handleAddShortcut}
            >
              + 添加
            </button>
          </div>
          {customShortcuts.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)' }}>
              {customShortcuts.map((item) => (
                <span key={item.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 6px', borderRadius: 6, background: 'var(--shell-panelBg)', border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', fontSize: 11 }}>
                  <span>{item.label}</span>
                  <button type="button" onClick={() => handleDeleteShortcut(item.id)} style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer', padding: 0, fontSize: 12 }}>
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
            bottom: 92,
            left: '50%',
            transform: 'translateX(-50%)',
            width: 460,
            maxWidth: 'calc(100% - 24px)',
            maxHeight: 340,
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
            <strong style={{ fontSize: 13 }}>剪贴板共享对话（文字 · 链接 · 图片）</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="mac-secondary-button" style={{ fontSize: 11, padding: '2px 8px' }} onClick={onSyncNow}>
                立即同步
              </button>
              <button
                type="button"
                className="mac-secondary-button"
                style={{ fontSize: 11, padding: '2px 8px' }}
                onClick={() => setClipboardDialogOpen(false)}
              >
                关闭
              </button>
            </div>
          </div>

          <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
            {clipboardHistory.length === 0 ? (
              <div style={{ fontSize: 12, opacity: 0.7, padding: '16px 0', textAlign: 'center' }}>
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
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, opacity: 0.7 }}>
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
                    <div style={{ fontSize: 12, wordBreak: 'break-all', whiteSpace: 'pre-wrap', maxHeight: 72, overflow: 'hidden' }}>
                      {item.text}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="mac-secondary-button" style={{ fontSize: 11, padding: '2px 8px' }} onClick={() => onCopyToLocal(item)}>
                      复制到本机
                    </button>
                    <button type="button" className="mac-primary-button" style={{ fontSize: 11, padding: '2px 8px' }} onClick={() => onPasteToRemote(item)}>
                      粘贴到远端
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}

      <div
        data-testid="mac-floating-quickbar"
        role="toolbar"
        aria-label="Remote input shortcuts"
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          position: cornerInputOnly ? 'relative' : 'absolute',
          bottom: cornerInputOnly ? 'auto' : 10,
          left: cornerInputOnly ? 'auto' : '50%',
          transform: cornerInputOnly ? 'none' : `translate3d(calc(-50% + ${offset.x}px), ${offset.y}px, 0)`,
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          padding: collapsed ? '4px 8px' : '6px 8px',
          background: 'var(--shell-panelSurface)',
          color: 'var(--shell-panelText)',
          backdropFilter: 'blur(12px)',
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
          borderRadius: collapsed ? 999 : 14,
          zIndex: 1250,
          boxShadow: '0 8px 28px color-mix(in srgb, var(--shell-panelText) 20%, transparent)',
          maxWidth: cornerInputOnly ? '100%' : 'calc(100% - 24px)',
          width: cornerInputOnly ? '100%' : undefined,
          userSelect: 'none',
        }}
      >
        {collapsed && !cornerInputOnly ? (
          <div
            data-testid="mac-quickbar-drag-handle"
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onClick={() => {
              if (!suppressClickRef.current) setCollapsed(false);
            }}
            style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'grab', fontSize: 11, color: '#f8fafc', padding: '1px 4px' }}
            title="拖拽移动位置，点击展开快捷栏"
          >
            <span style={{ opacity: 0.6 }}>⠿</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <MinimalIcon name="keyboard" size={13} /> 快捷栏
            </span>
          </div>
        ) : (
          <>
            {/* Row 1: Fixed left actions + scrollable single-key shortcuts */}
            <div data-testid="mac-quickbar-row-1" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <div
                style={{
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  paddingRight: 6,
                  borderRight: '1px solid rgba(255,255,255,0.14)',
                }}
              >
                {!cornerInputOnly ? <span
                  data-testid="mac-quickbar-drag-handle"
                  onPointerDown={handleDragPointerDown}
                  onPointerMove={handleDragPointerMove}
                  onPointerUp={handleDragPointerUp}
                  title="拖拽移动快捷栏"
                  style={{ cursor: 'grab', padding: '2px 4px', opacity: 0.7, fontSize: 12 }}
                >
                  ⠿
                </span> : null}
                {!cornerInputOnly ? <button
                  type="button"
                  className="mac-secondary-button"
                  style={btnStyle}
                  title="收起快捷栏"
                  onClick={() => setCollapsed(true)}
                >
                  −
                </button> : null}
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
                {!cornerInputOnly ? <button
                  type="button"
                  className="mac-secondary-button"
                  style={{
                    ...btnStyle,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    background: micActive ? 'rgba(244, 63, 94, 0.09)' : undefined,
                    color: micActive ? '#fda4af' : undefined,
                    borderColor: micActive ? 'rgba(244, 63, 94, 0.42)' : undefined,
                  }}
                  title="语音虚拟麦克风"
                  onClick={onToggleMic}
                >
                  <MinimalIcon name="mic" size={13} />
                  {micPending ? '…' : micActive ? '开' : null}
                </button> : null}
              </div>
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  overflowX: 'auto',
                  scrollbarWidth: 'none',
                }}
              >
                {singleRowShortcuts.map(renderShortcutBtn)}
              </div>
            </div>

            {/* Row 2: Fixed left file/image/clipboard actions + scrollable combo shortcuts + add button */}
            <div data-testid="mac-quickbar-row-2" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <div
                style={{
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  paddingRight: 6,
                  borderRight: '1px solid rgba(255,255,255,0.14)',
                }}
              >
                {!cornerInputOnly && onOpenWindowPicker ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-window-picker"
                    style={{ ...btnStyle, display: 'inline-flex', alignItems: 'center', gap: 4, color: '#7dd3fc', borderColor: 'rgba(125, 211, 252, 0.36)' }}
                    title="快速选择或打开新的串流窗口"
                    onClick={onOpenWindowPicker}
                  >
                    + 选窗口
                  </button>
                ) : null}
                {onUploadImage ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    style={{ ...btnStyle, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    title="选择图片发送到远端并粘贴"
                    onClick={() => imageInputRef.current?.click()}
                  >
                    <MinimalIcon name="image" size={13} /> 传图
                  </button>
                ) : null}
                {onSendFileReveal ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-send-file-reveal"
                    style={{ ...btnStyle, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    title="传输文件到远端下载目录并弹窗定位"
                    onClick={() => sendFileRevealInputRef.current?.click()}
                  >
                    发文件
                  </button>
                ) : null}
                {!cornerInputOnly && onToggleFileTransfer ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-file-transfer-toggle"
                    style={{
                      ...btnStyle,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      background: fileTransferOpen ? 'rgba(226, 232, 240, 0.09)' : undefined,
                      color: fileTransferOpen ? '#f1f5f9' : undefined,
                      borderColor: fileTransferOpen ? 'rgba(226, 232, 240, 0.34)' : undefined,
                    }}
                    title="打开右侧双向文件浏览与传输 (FTP)"
                    onClick={onToggleFileTransfer}
                  >
                    <MinimalIcon name="folder" size={13} /> 文件
                  </button>
                ) : null}
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-quickbar-clipboard-dialog-toggle"
                  style={{
                    ...btnStyle,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    background: clipboardDialogOpen ? 'rgba(226, 232, 240, 0.09)' : undefined,
                    color: clipboardDialogOpen ? '#f1f5f9' : undefined,
                    borderColor: clipboardDialogOpen ? 'rgba(226, 232, 240, 0.34)' : undefined,
                  }}
                  onClick={() => setClipboardDialogOpen((v) => !v)}
                >
                  <MinimalIcon name="clipboard" size={13} /> {clipboardHistory.length}
                </button>
              </div>
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  overflowX: 'auto',
                  scrollbarWidth: 'none',
                }}
              >
                {comboRowShortcuts.map(renderShortcutBtn)}
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-quickbar-add-shortcut"
                  style={{ ...btnStyle, color: '#cbd5e1', borderColor: 'rgba(226, 232, 240, 0.24)' }}
                  onClick={() => setEditorOpen((v) => !v)}
                >
                  + 快捷键
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}
