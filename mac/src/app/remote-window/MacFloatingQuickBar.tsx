// @policy-pep
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS,
  REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS,
  SYSTEM_SHORTCUT_LIBRARY,
  buildRemoteWindowPhraseSequence,
  createDefaultMacQuickBarShortcuts,
  createStorageSchemaTable,
  deleteShortcutFromCatalog,
  findShortcutByKeySpec,
  groupShortcutsByCategory,
  isShortcutInQuickPanel,
  listShortcutCategories,
  moveShortcutToTarget,
  moveShortcutWithinCategory,
  normalizeSyncedRemoteWindowShortcuts,
  parseRemoteWindowQuickPhraseSequence,
  resolveShortcutCategory,
  setShortcutCategory,
  toggleShortcutInQuickPanel,
  upsertShortcutInCatalog,
  type SyncedRemoteWindowShortcutItem,
} from '@zterm/shared';
import {
  MAC_LEGACY_CUSTOM_SHORTCUTS_STORAGE_KEY,
  MAC_SHORTCUT_CATALOG_STORAGE_KEY,
  applyRemoteMacShortcutCatalog,
  commitMacShortcutCatalog,
  readMacShortcutCatalogSnapshot,
  subscribeMacShortcutCatalog,
} from './mac-shortcut-catalog-store';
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
  onSyncShortcuts?: (items: SyncedRemoteWindowShortcutItem[], updatedAt?: number) => void;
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

const NEW_CATEGORY_SENTINEL = '__new__';

const EDIT_DRAG_LONG_PRESS_MS = 280;
const EDIT_DRAG_CANCEL_MOVE_PX = 8;

const MAC_QUICKBAR_CONFIG = {
  customShortcutsKey: MAC_LEGACY_CUSTOM_SHORTCUTS_STORAGE_KEY,
  catalogKey: MAC_SHORTCUT_CATALOG_STORAGE_KEY,
  positionKey: 'zterm:mac-rw-quickbar-pos:v1',
  collapsedKey: 'zterm:mac-rw-quickbar-collapsed:v1',
  phraseShortcuts: DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS,
};

function toMacQuickBarShortcut(item: SyncedRemoteWindowShortcutItem): MacQuickBarShortcut {
  return {
    id: item.id,
    label: item.label,
    key: item.keyInput?.key ?? '',
    code: item.keyInput?.code ?? '',
    ...(item.sequence ? { sequence: item.sequence } : {}),
    ...(item.keyInput?.ctrlKey ? { ctrlKey: true } : {}),
    ...(item.keyInput?.metaKey ? { metaKey: true } : {}),
    ...(item.keyInput?.altKey ? { altKey: true } : {}),
    ...(item.keyInput?.shiftKey ? { shiftKey: true } : {}),
    custom: !item.builtIn,
  };
}

function formatCatalogBadge(item: SyncedRemoteWindowShortcutItem): string {
  if (item.sequence) {
    const compact = item.sequence.replace(/\r/g, '↵').replace(/\n/g, '⏎');
    return compact.length > 14 ? `${compact.slice(0, 14)}…` : compact;
  }
  const spec = item.keyInput;
  if (!spec) return '';
  const keyText = spec.key === ' ' ? 'Space' : spec.key.length === 1 ? spec.key.toUpperCase() : spec.key;
  return `${spec.ctrlKey ? '⌃' : ''}${spec.altKey ? '⌥' : ''}${spec.shiftKey ? '⇧' : ''}${spec.metaKey ? '⌘' : ''}${keyText}`;
}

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
  if ((file)) { onFile(file); }
}

export const MAC_FLOATING_QUICKBAR_STORAGE_TABLE = createStorageSchemaTable({
  customShortcuts: {
    kind: 'custom',
    key: MAC_QUICKBAR_CONFIG.customShortcutsKey,
    fallback: [] as MacQuickBarShortcut[],
    parse(raw) {
      if ((!raw)) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    },
    serialize: (items) => JSON.stringify(items),
  },
  shortcutCatalog: {
    kind: 'custom',
    key: MAC_QUICKBAR_CONFIG.catalogKey,
    fallback: [] as SyncedRemoteWindowShortcutItem[],
    parse(raw) {
      if ((!raw)) return [];
      const parsed = JSON.parse(raw);
      return normalizeSyncedRemoteWindowShortcuts(parsed);
    },
    serialize: (items) => JSON.stringify(items),
  },
  offset: {
    kind: 'custom',
    key: MAC_QUICKBAR_CONFIG.positionKey,
    fallback: { x: 0, y: 0 },
    parse(raw) {
      if ((!raw)) return { x: 0, y: 0 };
      const parsed = JSON.parse(raw) as { x?: number; y?: number };
      return {
        x: typeof parsed?.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
        y: typeof parsed?.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
      };
    },
    serialize: (offset) => JSON.stringify(offset),
  },
  collapsed: {
    kind: 'boolean',
    key: MAC_QUICKBAR_CONFIG.collapsedKey,
    fallback: true,
  },
});

const readInitialShortcutCatalog = (): SyncedRemoteWindowShortcutItem[] =>
  readMacShortcutCatalogSnapshot().items;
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
  borderRadius: 6,
  minWidth: 36,
  minHeight: 30,
  height: 30,
  flexShrink: 0,
  whiteSpace: 'nowrap' as const,
};

const inputFieldStyle = {
  padding: '5px 8px',
  borderRadius: 6,
  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 36%, transparent)',
  background: 'var(--shell-panelBg)',
  color: 'var(--shell-panelText)',
  fontSize: 12,
  minHeight: 28,
  boxSizing: 'border-box' as const,
};

const compactRowBtnStyle = {
  fontSize: 11,
  padding: '2px 6px',
  minHeight: 24,
  minWidth: 24,
  borderRadius: 6,
};

export function MacFloatingQuickBar({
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
  const [editMode, setEditMode] = useState(false);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<SyncedRemoteWindowShortcutItem | null>(null);
  const [editDraggingItem, setEditDraggingItem] = useState<SyncedRemoteWindowShortcutItem | null>(null);
  const [editDragTargetCategory, setEditDragTargetCategory] = useState<string | null>(null);
  const [editDragPos, setEditDragPos] = useState<{ x: number; y: number } | null>(null);
  const [catalog, setCatalog] = useState<SyncedRemoteWindowShortcutItem[]>(() => readInitialShortcutCatalog());
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const [offset, setOffset] = useState<{ x: number; y: number }>(() => readQuickBarOffset());

  const [editorMode, setEditorMode] = useState<'key' | 'phrase' | 'system'>('key');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [draftCode, setDraftCode] = useState('');
  const [draftMeta, setDraftMeta] = useState(true);
  const [draftCtrl, setDraftCtrl] = useState(false);
  const [draftAlt, setDraftAlt] = useState(false);
  const [draftShift, setDraftShift] = useState(false);
  const [draftPhrase, setDraftPhrase] = useState('');
  const [draftAutoEnter, setDraftAutoEnter] = useState(true);
  const [draftCategory, setDraftCategory] = useState('cmd');
  const [draftNewCategory, setDraftNewCategory] = useState('');
  const [draftInPanel, setDraftInPanel] = useState(true);
  const [listFilter, setListFilter] = useState('__all__');
  const [draggedId, setDraggedId] = useState<string | null>(null);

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
  const editLongPressTimerRef = useRef<number | null>(null);
  const editDragCleanupRef = useRef<(() => void) | null>(null);
  const editDragStateRef = useRef<{
    item: SyncedRemoteWindowShortcutItem;
    sourceCategory: string;
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
    targetCategory: string;
    targetTileId: string | null;
  } | null>(null);
  const suppressEditClickRef = useRef(false);

  const commitCatalog = useCallback((next: SyncedRemoteWindowShortcutItem[]) => {
    const snap = commitMacShortcutCatalog(next, {
      onDaemonSync: (saved) => onSyncShortcuts?.(saved.items, saved.updatedAt),
    });
    setCatalog(snap.items);
  }, [onSyncShortcuts]);

  const stopEditDrag = useCallback(() => {
    if (editLongPressTimerRef.current !== null) {
      window.clearTimeout(editLongPressTimerRef.current);
      editLongPressTimerRef.current = null;
    }
    if (editDragCleanupRef.current) {
      editDragCleanupRef.current();
      editDragCleanupRef.current = null;
    }
    editDragStateRef.current = null;
    setEditDraggingItem(null);
    setEditDragTargetCategory(null);
    setEditDragPos(null);
  }, []);

  const stopRepeating = useCallback(() => {
    if ((repeatIntervalRef.current !== null)) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
    setRepeatingId(null);
  }, []);

  const clearLongPressTimer = useCallback(() => {
    if ((longPressTimerRef.current !== null)) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if ((!keysEnabled)) {
      clearLongPressTimer();
      stopRepeating();
    }
  }, [keysEnabled, clearLongPressTimer, stopRepeating]);

  useEffect(() => () => {
    clearLongPressTimer();
    stopEditDrag();
    if ((repeatIntervalRef.current !== null)) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, [clearLongPressTimer, stopEditDrag]);

  useEffect(() => subscribeMacShortcutCatalog((snapshot) => {
    setCatalog(snapshot.items);
  }), []);

  // Merge daemon-synced shortcuts without clobbering newer account-synced catalog state.
  useEffect(() => {
    if (!syncedShortcuts || syncedShortcuts.length === 0) return;
    const applied = applyRemoteMacShortcutCatalog({
      items: syncedShortcuts,
      updatedAt: 0,
    });
    setCatalog(applied.items);
  }, [syncedShortcuts]);

  const categories = useMemo(() => listShortcutCategories(catalog, 'mac'), [catalog]);
  const shortcutCategories = useMemo(
    () => groupShortcutsByCategory(catalog, 'mac', { onlyInQuickPanel: true, includeEmptyBuiltIns: editMode }),
    [catalog, editMode],
  );
  const filteredCatalog = useMemo(() => {
    if (listFilter === '__all__') return catalog;
    if (listFilter === '__hidden__') return catalog.filter((item) => !isShortcutInQuickPanel(item));
    return catalog.filter((item) => resolveShortcutCategory(item, 'mac') === listFilter);
  }, [catalog, listFilter]);

  const fireShortcut = useCallback((sc: MacQuickBarShortcut) => {
    const route = MAC_QUICKBAR_SHORTCUT_ROUTE_CHIPS.run(MAC_QUICKBAR_SHORTCUT_ROUTE_TABLE, sc);
    if ((route.dispatchKind === 'send-text' && sc.sequence)) {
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

  const resetForm = useCallback(() => {
    setEditingId(null);
    setDraftLabel('');
    setDraftKey('');
    setDraftCode('');
    setDraftMeta(true);
    setDraftCtrl(false);
    setDraftAlt(false);
    setDraftShift(false);
    setDraftPhrase('');
    setDraftAutoEnter(true);
    setDraftNewCategory('');
    setDraftInPanel(true);
  }, []);

  const loadItemIntoForm = useCallback((item: SyncedRemoteWindowShortcutItem) => {
    setEditingId(item.id);
    setDraftLabel(item.label);
    setDraftCategory(resolveShortcutCategory(item, 'mac'));
    setDraftNewCategory('');
    setDraftInPanel(isShortcutInQuickPanel(item));
    if (item.sequence && !item.keyInput?.key) {
      setEditorMode('phrase');
      const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(item.sequence);
      setDraftPhrase(text);
      setDraftAutoEnter(hasTrailingEnter);
      setDraftKey('');
      setDraftCode('');
    } else {
      setEditorMode('key');
      setDraftKey(item.keyInput?.key ?? '');
      setDraftCode(item.keyInput?.code ?? '');
      setDraftMeta(Boolean(item.keyInput?.metaKey));
      setDraftCtrl(Boolean(item.keyInput?.ctrlKey));
      setDraftAlt(Boolean(item.keyInput?.altKey));
      setDraftShift(Boolean(item.keyInput?.shiftKey));
      setDraftPhrase('');
    }
  }, []);

  const resolveFormCategory = (): string => {
    if (draftCategory === NEW_CATEGORY_SENTINEL) {
      return draftNewCategory.trim() || 'phrase-custom';
    }
    return draftCategory || (editorMode === 'phrase' ? 'phrase-custom' : 'cmd');
  };

  const handleCaptureKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const isModifierOnly = event.key === 'Meta' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Shift';
    if (isModifierOnly) return;
    const hasAnyMod = event.metaKey || event.ctrlKey || event.altKey;
    const isSpecial = event.key.length > 1 && event.key !== 'Process' && event.key !== 'Unidentified';
    if (!hasAnyMod && !isSpecial) return;
    event.preventDefault();
    event.stopPropagation();
    const capturedKey = event.key.length === 1 && /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.key;
    setDraftKey(capturedKey);
    setDraftCode(event.code || keyToDomCode(capturedKey));
    setDraftMeta(event.metaKey);
    setDraftCtrl(event.ctrlKey);
    setDraftAlt(event.altKey);
    setDraftShift(event.shiftKey);
  };

  const handleSaveShortcut = () => {
    const targetCategory = resolveFormCategory();
    if (editorMode === 'phrase') {
      const text = draftPhrase;
      if (!text.trim()) return;
      const sequence = buildRemoteWindowPhraseSequence(text, draftAutoEnter);
      if (!sequence) return;
      const label = draftLabel.trim() || text.trim().slice(0, 14);
      const next = upsertShortcutInCatalog(catalog, {
        ...(editingId ? { id: editingId } : {}),
        label,
        sequence,
        category: targetCategory,
        inQuickPanel: draftInPanel,
      }, 'mac');
      commitCatalog(next);
      resetForm();
      return;
    }
    const key = draftKey.trim();
    if (!key) return;
    const label = formatShortcutDraftLabel({
      draftLabel,
      key,
      ctrlKey: draftCtrl,
      altKey: draftAlt,
      shiftKey: draftShift,
      metaKey: draftMeta,
    });
    const next = upsertShortcutInCatalog(catalog, {
      ...(editingId ? { id: editingId } : {}),
      label,
      keyInput: {
        key,
        code: draftCode.trim() || keyToDomCode(key),
        ...(draftMeta ? { metaKey: true } : {}),
        ...(draftCtrl ? { ctrlKey: true } : {}),
        ...(draftAlt ? { altKey: true } : {}),
        ...(draftShift ? { shiftKey: true } : {}),
      },
      category: targetCategory,
      inQuickPanel: draftInPanel,
    }, 'mac');
    commitCatalog(next);
    resetForm();
  };

  const handleAddSystemPreset = (entry: (typeof SYSTEM_SHORTCUT_LIBRARY)[number]) => {
    const existing = entry.keyInput
      ? findShortcutByKeySpec(catalog, entry.keyInput)
      : catalog.find((item) => item.sequence === entry.sequence);
    const chosenCategory = draftCategory === NEW_CATEGORY_SENTINEL
      ? (draftNewCategory.trim() || entry.macCategory)
      : (draftCategory || entry.macCategory);
    if (existing) {
      const updated = setShortcutCategory(
        toggleShortcutInQuickPanel(catalog, existing.id, true),
        existing.id,
        chosenCategory,
        'mac',
      );
      commitCatalog(updated);
      return;
    }
    const next = upsertShortcutInCatalog(catalog, {
      id: entry.id,
      label: entry.label,
      ...(entry.keyInput ? { keyInput: entry.keyInput } : { sequence: entry.sequence }),
      category: chosenCategory,
      inQuickPanel: true,
    }, 'mac');
    commitCatalog(next);
  };

  const handleDragPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if ((e.button !== 0)) return;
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
    if ((!drag)) return;
    const plan = MAC_QUICKBAR_DRAG_CHIPS.run(DEFAULT_MAC_QUICKBAR_DRAG_POLICY, {
      phase: 'move',
      pointerMatches: drag.pointerId === e.pointerId,
      alreadyMoved: drag.moved,
      dx: e.clientX - drag.startX,
      dy: e.clientY - drag.startY,
      originX: drag.originX,
      originY: drag.originY,
    });
    if ((plan.outcome === 'ignore')) return;
    drag.moved = plan.moved;
    if ((plan.outcome === 'update-offset' && plan.nextOffset)) setOffset(plan.nextOffset);
  };

  const handleDragPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if ((!drag || drag.pointerId !== e.pointerId)) return;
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
    if ((plan.outcome === 'commit-offset-and-suppress-click' && plan.nextOffset)) {
      setOffset(plan.nextOffset);
      writeQuickBarOffset(plan.nextOffset);
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 180);
    }
    dragRef.current = null;
  };

  const resolveEditDropHit = useCallback((clientX: number, clientY: number, fallbackTarget: EventTarget | null) => {
    const sections = Array.from(document.querySelectorAll<HTMLElement>('[data-quickbar-category-id]'));
    let hitCategory: string | null = null;
    for (const section of sections) {
      const rect = section.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        hitCategory = section.dataset.quickbarCategoryId || null;
        break;
      }
    }
    const targetEl = fallbackTarget instanceof Element ? fallbackTarget : null;
    if (!hitCategory && targetEl) {
      const section = targetEl.closest<HTMLElement>('[data-quickbar-category-id]');
      hitCategory = section?.dataset.quickbarCategoryId || null;
    }

    const tiles = Array.from(document.querySelectorAll<HTMLElement>('[data-quickbar-tile-id]'));
    let hitTileId: string | null = null;
    for (const tile of tiles) {
      const rect = tile.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        hitTileId = tile.dataset.quickbarTileId || null;
        break;
      }
    }
    if (!hitTileId && targetEl) {
      const tile = targetEl.closest<HTMLElement>('[data-quickbar-tile-id]');
      hitTileId = tile?.dataset.quickbarTileId || null;
    }
    return { hitCategory, hitTileId };
  }, []);

  const startEditTilePointerDown = useCallback((
    e: ReactPointerEvent<HTMLButtonElement>,
    item: SyncedRemoteWindowShortcutItem,
    categoryId: string,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    stopEditDrag();

    const dragState = {
      item,
      sourceCategory: categoryId,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      targetCategory: categoryId,
      targetTileId: null as string | null,
    };
    editDragStateRef.current = dragState;

    const onMove = (moveEvent: PointerEvent) => {
      const current = editDragStateRef.current;
      if (!current || moveEvent.pointerId !== current.pointerId) return;
      if (!current.active) {
        const dist = Math.hypot(moveEvent.clientX - current.startX, moveEvent.clientY - current.startY);
        if (dist > EDIT_DRAG_CANCEL_MOVE_PX) {
          stopEditDrag();
        }
        return;
      }
      moveEvent.preventDefault();
      setEditDragPos({ x: moveEvent.clientX, y: moveEvent.clientY });
      const { hitCategory, hitTileId } = resolveEditDropHit(moveEvent.clientX, moveEvent.clientY, moveEvent.target);
      if (hitCategory) {
        current.targetCategory = hitCategory;
        setEditDragTargetCategory(hitCategory);
      }
      current.targetTileId = hitTileId && hitTileId !== current.item.id ? hitTileId : null;
    };

    const onEnd = (endEvent: PointerEvent) => {
      const current = editDragStateRef.current;
      if (!current || endEvent.pointerId !== current.pointerId) return;
      const wasActive = current.active;
      const sourceId = current.item.id;
      const sourceCategory = current.sourceCategory;
      const { hitCategory, hitTileId } = resolveEditDropHit(endEvent.clientX, endEvent.clientY, endEvent.target);
      const targetCategory = hitCategory || current.targetCategory;
      const targetTileId = (hitTileId && hitTileId !== sourceId) ? hitTileId : current.targetTileId;
      stopEditDrag();
      if (!wasActive) return;

      suppressEditClickRef.current = true;
      window.setTimeout(() => { suppressEditClickRef.current = false; }, 160);

      if (targetTileId && targetCategory) {
        commitCatalog(moveShortcutToTarget(catalogRef.current, sourceId, targetTileId, targetCategory, 'mac'));
      } else if (targetCategory && targetCategory !== sourceCategory) {
        commitCatalog(setShortcutCategory(catalogRef.current, sourceId, targetCategory, 'mac'));
      }
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
    editDragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
    };

    editLongPressTimerRef.current = window.setTimeout(() => {
      editLongPressTimerRef.current = null;
      const current = editDragStateRef.current;
      if (!current || current.pointerId !== dragState.pointerId) return;
      current.active = true;
      suppressEditClickRef.current = true;
      setEditDraggingItem(item);
      setEditDragTargetCategory(categoryId);
      setEditDragPos({ x: dragState.startX, y: dragState.startY });
    }, EDIT_DRAG_LONG_PRESS_MS);
  }, [commitCatalog, resolveEditDropHit, stopEditDrag]);

  const toggleEditMode = useCallback(() => {
    setEditMode((prev) => {
      const next = !prev;
      clearLongPressTimer();
      stopRepeating();
      stopEditDrag();
      if (!next) {
        setEditorOpen(false);
        setPendingDeleteItem(null);
      }
      return next;
    });
  }, [clearLongPressTimer, stopEditDrag, stopRepeating]);

  const renderShortcutBtn = (item: SyncedRemoteWindowShortcutItem, categoryId: string) => {
    const sc = toMacQuickBarShortcut(item);
    if (editMode) {
      const isDragging = editDraggingItem?.id === item.id;
      return (
        <span
          key={sc.id}
          className="mac-quickbar-tile-wrap"
          data-testid={`mac-quickbar-tile-${sc.id}`}
          data-quickbar-tile-id={sc.id}
          data-jiggling="true"
        >
          <button
            type="button"
            className={`mac-secondary-button ${isDragging ? 'mac-quickbar-tile-dragging' : 'mac-quickbar-tile-jiggle'}`}
            title="点击编辑，长按拖到其他分组"
            style={{ ...btnStyle, cursor: isDragging ? 'grabbing' : 'grab' }}
            onPointerDown={(e) => startEditTilePointerDown(e, item, categoryId)}
            onClick={() => {
              if (suppressEditClickRef.current) {
                suppressEditClickRef.current = false;
                return;
              }
              loadItemIntoForm(item);
              setEditorOpen(true);
            }}
          >
            {sc.label}
          </button>
          <button
            type="button"
            className="mac-quickbar-tile-delete"
            data-testid={`mac-quickbar-tile-delete-${sc.id}`}
            aria-label={`删除快捷键 ${sc.label}`}
            title={`删除 ${sc.label}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setPendingDeleteItem(item);
            }}
          >
            ×
          </button>
        </span>
      );
    }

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
        onPointerDown={(e) => (!keysEnabled || e.button !== 0) ? undefined : (() => {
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
        })()}
        onPointerUp={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onClick={() => {
          const decision = MAC_QUICKBAR_BUTTON_ACTION_CHIPS.run(MAC_QUICKBAR_BUTTON_ACTION_TABLE, {
            keysEnabled,
            longPressTriggered: longPressTriggeredRef.current,
            isRepeating: repeatingId === sc.id,
          });
          if ((decision.clearsLongPressFlag)) longPressTriggeredRef.current = false;
          if ((decision.action === 'stop-repeat')) {
            stopRepeating();
            return;
          }
          if ((decision.action === 'fire-shortcut')) fireShortcut(sc);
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
        style={{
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
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
          borderRadius: collapsed ? 999 : 10,
          zIndex: 1250,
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
              bottom: 'calc(100% + 10px)',
              left: '50%',
              transform: 'translateX(-50%)',
              width: 440,
              maxWidth: 'calc(100vw - 24px)',
              maxHeight: 'min(480px, calc(100vh - 110px))',
              background: 'var(--shell-panelSurface)',
              border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
              borderRadius: 10,
              padding: 12,
              zIndex: 1320,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              color: 'var(--shell-panelText)',
              fontSize: 12,
              boxSizing: 'border-box',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{editingId ? '编辑快捷键' : '快捷键管理'}</span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="mac-secondary-button"
                  style={{ fontSize: 11, padding: '2px 8px', minHeight: 26, borderRadius: 6 }}
                  onClick={() => {
                    commitCatalog(createDefaultMacQuickBarShortcuts());
                    resetForm();
                  }}
                >
                  恢复默认
                </button>
                <button
                  type="button"
                  className="mac-secondary-button"
                  style={{ fontSize: 11, padding: '2px 8px', minHeight: 26, borderRadius: 6 }}
                  onClick={() => setEditorOpen(false)}
                >
                  关闭
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 4 }}>
              {(
                [
                  { id: 'key', label: '按键组合', testId: 'mac-quickbar-mode-key' },
                  { id: 'phrase', label: '短语文本', testId: 'mac-quickbar-mode-phrase' },
                  { id: 'system', label: '系统预设', testId: 'mac-quickbar-mode-system' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={tab.testId}
                  className="mac-secondary-button"
                  onClick={() => setEditorMode(tab.id)}
                  style={{
                    flex: 1,
                    fontSize: 12,
                    minHeight: 28,
                    borderRadius: 6,
                    background: editorMode === tab.id ? 'var(--shell-panelActive)' : undefined,
                    color: editorMode === tab.id ? 'var(--shell-panelActiveText)' : undefined,
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <select
                aria-label="快捷键归类"
                value={draftCategory}
                onChange={(e) => setDraftCategory(e.target.value)}
                style={{ ...inputFieldStyle, flex: '1 1 130px' }}
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>{cat.label}</option>
                ))}
                <option value={NEW_CATEGORY_SENTINEL}>+ 新建归类…</option>
              </select>
              {draftCategory === NEW_CATEGORY_SENTINEL ? (
                <input
                  type="text"
                  aria-label="新归类名称"
                  value={draftNewCategory}
                  onChange={(e) => setDraftNewCategory(e.target.value)}
                  placeholder="输入新归类名称"
                  style={{ ...inputFieldStyle, flex: '1 1 130px' }}
                />
              ) : null}
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, whiteSpace: 'nowrap' }}>
                <input
                  type="checkbox"
                  checked={draftInPanel}
                  onChange={(e) => setDraftInPanel(e.target.checked)}
                />
                <span>显示在当前快捷面板</span>
              </label>
            </div>

            {editorMode === 'system' ? (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 4,
                  maxHeight: 112,
                  overflowY: 'auto',
                  padding: 6,
                  borderRadius: 6,
                  background: 'var(--shell-panelBg)',
                  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)',
                }}
              >
                {SYSTEM_SHORTCUT_LIBRARY.map((entry) => {
                  const matched = entry.keyInput
                    ? findShortcutByKeySpec(catalog, entry.keyInput)
                    : catalog.find((item) => item.sequence === entry.sequence);
                  const alreadyInPanel = Boolean(matched && isShortcutInQuickPanel(matched));
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className="mac-secondary-button"
                      title={entry.hint}
                      onClick={() => handleAddSystemPreset(entry)}
                      style={{
                        fontSize: 11,
                        padding: '3px 7px',
                        minHeight: 26,
                        borderRadius: 6,
                        background: alreadyInPanel ? 'var(--shell-panelActive)' : undefined,
                        color: alreadyInPanel ? 'var(--shell-panelActiveText)' : undefined,
                      }}
                    >
                      {alreadyInPanel ? `✓ ${entry.label}` : `+ ${entry.label}`}
                    </button>
                  );
                })}
              </div>
            ) : editorMode === 'phrase' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    value={draftLabel}
                    onChange={(e) => setDraftLabel(e.target.value)}
                    placeholder="按钮名 (如 部署)"
                    style={{ ...inputFieldStyle, width: 120 }}
                  />
                  <input
                    type="text"
                    value={draftPhrase}
                    onChange={(e) => setDraftPhrase(e.target.value)}
                    placeholder="发送的短语文本"
                    style={{ ...inputFieldStyle, flex: 1, minWidth: 0 }}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                    <input
                      type="checkbox"
                      checked={draftAutoEnter}
                      onChange={(e) => setDraftAutoEnter(e.target.checked)}
                    />
                    <span>自动加回车 (Enter)</span>
                  </label>
                  <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6 }}>
                    {editingId ? (
                      <button type="button" className="mac-secondary-button" style={{ fontSize: 12, minHeight: 28, padding: '2px 10px', borderRadius: 6 }} onClick={resetForm}>
                        取消
                      </button>
                    ) : null}
                    <button type="button" className="mac-primary-button" style={{ fontSize: 12, minHeight: 28, padding: '2px 12px', borderRadius: 6 }} onClick={handleSaveShortcut}>
                      {editingId ? '保存修改' : '+ 添加'}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    value={draftLabel}
                    onChange={(e) => setDraftLabel(e.target.value)}
                    placeholder="按钮名 (如 保存)"
                    style={{ ...inputFieldStyle, flex: 1, minWidth: 0 }}
                  />
                  <input
                    type="text"
                    value={draftKey}
                    onKeyDown={handleCaptureKeyDown}
                    onChange={(e) => {
                      setDraftKey(e.target.value);
                      setDraftCode(keyToDomCode(e.target.value));
                    }}
                    placeholder="按键或直接按下组合键"
                    style={{ ...inputFieldStyle, width: 152 }}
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
                        fontSize: 12,
                        padding: '2px 9px',
                        minHeight: 26,
                        borderRadius: 6,
                        background: m.active ? 'var(--shell-panelActive)' : undefined,
                        color: m.active ? 'var(--shell-panelActiveText)' : undefined,
                      }}
                    >
                      {m.label}
                    </button>
                  ))}
                  <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6 }}>
                    {editingId ? (
                      <button type="button" className="mac-secondary-button" style={{ fontSize: 12, minHeight: 28, padding: '2px 10px', borderRadius: 6 }} onClick={resetForm}>
                        取消
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="mac-primary-button"
                      style={{ fontSize: 12, minHeight: 28, padding: '2px 12px', borderRadius: 6 }}
                      onClick={handleSaveShortcut}
                    >
                      {editingId ? '保存修改' : '+ 添加'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)' }}>
              {[
                { id: '__all__', label: `全部 (${catalog.length})`, testId: 'mac-quickbar-filter-all' },
                ...categories.map((cat) => ({ id: cat.id, label: cat.label, testId: `mac-quickbar-filter-${cat.id}` })),
                { id: '__hidden__', label: '未在面板', testId: 'mac-quickbar-filter-hidden' },
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  data-testid={pill.testId}
                  className="mac-secondary-button"
                  onClick={() => setListFilter(pill.id)}
                  style={{
                    fontSize: 11,
                    padding: '2px 7px',
                    minHeight: 24,
                    borderRadius: 6,
                    background: listFilter === pill.id ? 'var(--shell-panelActive)' : undefined,
                    color: listFilter === pill.id ? 'var(--shell-panelActiveText)' : undefined,
                  }}
                >
                  {pill.label}
                </button>
              ))}
            </div>

            <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minHeight: 90, maxHeight: 190 }}>
              {filteredCatalog.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)', padding: '12px 0', textAlign: 'center' }}>
                  当前筛选下没有快捷键，可在上方添加或切换归类
                </div>
              ) : filteredCatalog.map((item) => {
                const inPanel = isShortcutInQuickPanel(item);
                const resolvedCat = resolveShortcutCategory(item, 'mac');
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={() => setDraggedId(item.id)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!draggedId || draggedId === item.id) return;
                      commitCatalog(moveShortcutToTarget(catalog, draggedId, item.id, resolvedCat, 'mac'));
                      setDraggedId(null);
                    }}
                    onDragEnd={() => setDraggedId(null)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '4px 6px',
                      borderRadius: 6,
                      background: 'var(--shell-panelBg)',
                      border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 20%, transparent)',
                    }}
                  >
                    <span title="拖拽排序" style={{ cursor: 'grab', color: 'var(--shell-panelMuted)', fontSize: 12 }}>⠿</span>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                      <span style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.label}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', whiteSpace: 'nowrap' }}>
                        {formatCatalogBadge(item)}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`面板显示 ${item.label}`}
                      className="mac-secondary-button"
                      onClick={() => commitCatalog(toggleShortcutInQuickPanel(catalog, item.id))}
                      style={{
                        ...compactRowBtnStyle,
                        background: inPanel ? 'var(--shell-panelActive)' : undefined,
                        color: inPanel ? 'var(--shell-panelActiveText)' : undefined,
                      }}
                    >
                      {inPanel ? '在面板' : '+ 面板'}
                    </button>
                    <select
                      aria-label={`归类 ${item.label}`}
                      value={resolvedCat}
                      onChange={(e) => commitCatalog(setShortcutCategory(catalog, item.id, e.target.value, 'mac'))}
                      style={{ ...inputFieldStyle, padding: '2px 4px', minHeight: 24, fontSize: 11, maxWidth: 88 }}
                    >
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>{cat.label}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label={`上移 ${item.label}`}
                      className="mac-secondary-button"
                      style={compactRowBtnStyle}
                      onClick={() => commitCatalog(moveShortcutWithinCategory(catalog, item.id, -1, 'mac'))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`下移 ${item.label}`}
                      className="mac-secondary-button"
                      style={compactRowBtnStyle}
                      onClick={() => commitCatalog(moveShortcutWithinCategory(catalog, item.id, 1, 'mac'))}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`编辑 ${item.label}`}
                      className="mac-secondary-button"
                      style={compactRowBtnStyle}
                      onClick={() => loadItemIntoForm(item)}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      aria-label={`删除 ${item.label}`}
                      onClick={() => setPendingDeleteItem(item)}
                      style={{ background: 'transparent', border: 'none', color: '#ee8178', cursor: 'pointer', padding: '0 4px', fontSize: 13 }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {pendingDeleteItem ? (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="确认删除快捷键"
            data-testid="mac-quickbar-delete-confirm"
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              bottom: 'calc(100% + 10px)',
              left: '50%',
              transform: 'translateX(-50%)',
              width: 320,
              maxWidth: 'calc(100vw - 24px)',
              background: 'var(--shell-panelSurface)',
              border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)',
              borderRadius: 10,
              padding: 12,
              zIndex: 1360,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              color: 'var(--shell-panelText)',
              boxSizing: 'border-box',
            }}
          >
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>
              确认删除快捷键「{pendingDeleteItem.label}」？
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--shell-panelMuted)', lineHeight: 1.4 }}>
              删除后会同步到当前账号下的全部设备。
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-quickbar-delete-cancel"
                style={{ fontSize: 12, minHeight: 28, padding: '2px 10px', borderRadius: 6 }}
                onClick={() => setPendingDeleteItem(null)}
              >
                取消
              </button>
              <button
                type="button"
                data-testid="mac-quickbar-delete-confirm-btn"
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  minHeight: 28,
                  padding: '2px 12px',
                  borderRadius: 6,
                  background: '#ee8178',
                  color: '#0d0f11',
                  border: 'none',
                  cursor: 'pointer',
                }}
                onClick={() => {
                  const deletingId = pendingDeleteItem.id;
                  commitCatalog(deleteShortcutFromCatalog(catalog, deletingId));
                  if (editingId === deletingId) resetForm();
                  setPendingDeleteItem(null);
                }}
              >
                确认删除
              </button>
            </div>
          </div>
        ) : null}

        {clipboardDialogOpen ? (
          <div
            data-testid="mac-clipboard-history-dialog"
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              bottom: 'calc(100% + 10px)',
              left: '50%',
              transform: 'translateX(-50%)',
              width: 460,
              maxWidth: 'calc(100vw - 24px)',
              maxHeight: 360,
              background: 'var(--shell-panelSurface)',
              border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
              borderRadius: 10,
              padding: 12,
              zIndex: 1300,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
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
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onClick={() => {
              if ((!suppressClickRef.current)) { setCollapsedState(false); }
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'grab',
              fontSize: 13,
              fontWeight: 600,
              background: 'transparent',
              border: 'none',
              color: 'var(--shell-panelText)',
              padding: '4px 6px',
              whiteSpace: 'nowrap',
            }}
            title="拖拽移动位置，点击展开快捷键"
          >
            <span data-testid="mac-quickbar-drag-handle" style={{ opacity: 0.65 }}>⠿</span>
            <MinimalIcon name="keyboard" size={15} />
            <span>快捷键</span>
          </button>
        ) : (
          <div
            data-testid="mac-quickbar-scroll-body"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              maxHeight: 'min(430px, calc(100vh - 96px))',
              overflowY: 'auto',
            }}
          >
            {/* Header & Utility Actions */}
            <div data-testid="mac-quickbar-row-1" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                onPointerDown={(e) => {
                  if ((e.target as Element | null)?.closest('button, input, select, textarea, a')) return;
                  handleDragPointerDown(e);
                }}
                onPointerMove={handleDragPointerMove}
                onPointerUp={handleDragPointerUp}
                onDoubleClick={(e) => {
                  if ((e.target as Element | null)?.closest('button, input, select, textarea, a')) return;
                  const next = { x: 0, y: 0 };
                  setOffset(next);
                  writeQuickBarOffset(next);
                }}
                title="拖拽移动快捷栏，双击复位"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  cursor: 'grab',
                }}
              >
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span
                    data-testid="mac-quickbar-drag-handle"
                    title="拖拽移动快捷栏"
                    style={{ cursor: 'grab', padding: '2px 4px', opacity: 0.7, fontSize: 14 }}
                  >
                    ⠿
                  </span>
                  <MinimalIcon name="keyboard" size={15} />
                  <span style={{ fontSize: 13, fontWeight: 600 }}>快捷键</span>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-quickbar-add-shortcut"
                    aria-pressed={editMode}
                    style={activeBtnStyle(editMode)}
                    onClick={toggleEditMode}
                  >
                    {editMode ? '完成编辑' : '编辑快捷键'}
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

            {/* Edit Mode Action Bar */}
            {editMode ? (
              <div
                data-testid="mac-quickbar-edit-bar"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: 'var(--shell-panelBg)',
                  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)',
                }}
              >
                <button
                  type="button"
                  className="mac-primary-button"
                  data-testid="mac-quickbar-open-add-form"
                  style={{ fontSize: 12, minHeight: 26, padding: '2px 10px', borderRadius: 6 }}
                  onClick={() => {
                    resetForm();
                    setEditorOpen(true);
                  }}
                >
                  + 新增快捷键
                </button>
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-quickbar-open-editor"
                  style={{ fontSize: 12, minHeight: 26, padding: '2px 10px', borderRadius: 6 }}
                  onClick={() => setEditorOpen((v) => !v)}
                >
                  管理列表
                </button>
                <span style={{ fontSize: 11.5, color: 'var(--shell-panelMuted)', marginLeft: 'auto' }}>
                  点击编辑 · 长按拖动分组 · 点击 × 删除
                </span>
              </div>
            ) : null}

            {/* Categorized Multi-Row Shortcut Grid */}
            <div data-testid="mac-quickbar-row-2" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {shortcutCategories.map((category) => {
                const isDropTarget = editMode && editDragTargetCategory === category.id && editDraggingItem !== null;
                return (
                  <section
                    key={category.id}
                    data-testid={`mac-quickbar-category-${category.id}`}
                    data-quickbar-category-id={category.id}
                    data-drop-target={isDropTarget ? 'true' : undefined}
                    aria-label={category.label}
                    className={isDropTarget ? 'mac-quickbar-category-drop-target' : undefined}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      padding: editMode ? '6px 6px' : 0,
                      borderRadius: 6,
                      border: editMode
                        ? '1px dashed color-mix(in srgb, var(--shell-panelMuted) 28%, transparent)'
                        : '1px solid transparent',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--shell-panelMuted)',
                        letterSpacing: 0.3,
                      }}
                    >
                      {category.label}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      {category.items.length === 0 && editMode ? (
                        <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '4px 2px' }}>
                          拖到这里移入此分组
                        </span>
                      ) : category.items.map((item) => renderShortcutBtn(item, category.id))}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        )}
      </div>
      {editDraggingItem && editDragPos ? (
        <div
          data-testid="mac-quickbar-drag-ghost"
          style={{
            position: 'fixed',
            left: editDragPos.x + 12,
            top: editDragPos.y - 16,
            padding: '4px 10px',
            borderRadius: 6,
            background: 'var(--shell-panelActive, #25282b)',
            color: 'var(--shell-panelActiveText, #eceef0)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)',
            fontSize: 12,
            fontWeight: 600,
            pointerEvents: 'none',
            zIndex: 1500,
          }}
        >
          {editDraggingItem.label}
        </div>
      ) : null}
    </>
  );

  return quickBarBody;
}
