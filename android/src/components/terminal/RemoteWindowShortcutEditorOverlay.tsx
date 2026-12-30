import { useEffect, useMemo, useState, type CSSProperties, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  SYSTEM_SHORTCUT_LIBRARY,
  deleteShortcutFromCatalog,
  findShortcutByKeySpec,
  groupShortcutsByCategory,
  isShortcutInQuickPanel,
  isShortcutPinnedToStrip,
  listShortcutCategories,
  moveShortcutWithinCategory,
  resolveShortcutCategory,
  setShortcutCategory,
  toggleShortcutInQuickPanel,
  toggleShortcutPinnedToStrip,
  upsertShortcutInCatalog,
  type SystemShortcutLibraryEntry,
} from '@zterm/shared';
import { AmbientButton, AmbientInput } from '../ambient';
import {
  REMOTE_WINDOW_COMMON_PRESETS,
  REMOTE_WINDOW_KEYBOARD_TOKENS,
  buildRemoteWindowShortcutFromTokens,
  formatRemoteWindowShortcutSubtitle,
  inferRemoteWindowKeyCode,
  type RemoteWindowCommonPreset,
  type RemoteWindowShortcutAction,
  type RemoteWindowShortcutToken,
} from '../../lib/remote-window-shortcut-actions';
import {
  compactOverlayIconButton,
  compactOverlayTextButton,
  createShortcutActionId,
  lightEditorInputStyle,
} from './terminal-quickbar-helpers';

const NEW_CATEGORY_SENTINEL = '__new__';
const AUTO_CATEGORY_SENTINEL = '__auto__';

type EditorMode = 'list' | 'presets' | 'form';
type FormKind = 'key' | 'phrase';
type ModifierFlag = 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey';

const MODIFIER_OPTIONS: readonly { readonly flag: ModifierFlag; readonly label: string }[] = [
  { flag: 'metaKey', label: '⌘ Command' },
  { flag: 'ctrlKey', label: '⌃ Ctrl' },
  { flag: 'altKey', label: '⌥ Option' },
  { flag: 'shiftKey', label: '⇧ Shift' },
];

const COMMON_LETTER_KEYS: readonly string[] = [
  'B', 'C', 'V', 'X', 'A', 'Z', 'S', 'F', 'W', 'T', 'R', 'H', 'L',
];

const FUNCTION_KEY_TOKENS = REMOTE_WINDOW_KEYBOARD_TOKENS.filter((token) => token.kind === 'key');

const PRESET_GROUPS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'cmd', label: '常用 ⌘ 快捷键' },
  { id: 'ctrl', label: '终端 Ctrl' },
  { id: 'nav', label: '导航与控制' },
  { id: 'phrase-custom', label: '常用短语' },
];

const PHRASE_PRESETS = REMOTE_WINDOW_COMMON_PRESETS.filter((preset) => Boolean(preset.sequence));
const KEY_PRESETS = REMOTE_WINDOW_COMMON_PRESETS.filter((preset) => Boolean(preset.keyInput));

const STOP_PROPAGATION = (event: SyntheticEvent) => {
  event.stopPropagation();
};

const SELECT_STYLE: CSSProperties = {
  minHeight: '32px',
  padding: '0 8px',
  borderRadius: '6px',
  border: '1px solid var(--zterm-panel-border)',
  backgroundColor: 'var(--zterm-panel-bg)',
  color: 'var(--zterm-panel-text)',
  fontSize: '12px',
};

const EMPTY_MODS: Record<ModifierFlag, boolean> = {
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
};

interface MainKeyChoice {
  readonly kind: 'key' | 'char';
  readonly label: string;
  readonly key: string;
  readonly code: string;
}

function splitTrailingEnter(sequence: string): { text: string; autoEnter: boolean } {
  if (sequence.endsWith('\r\n')) {
    return { text: sequence.slice(0, -2), autoEnter: true };
  }
  if (sequence.endsWith('\r') || sequence.endsWith('\n')) {
    return { text: sequence.slice(0, -1), autoEnter: true };
  }
  return { text: sequence, autoEnter: false };
}

function mainKeyChoiceFromAction(action: RemoteWindowShortcutAction): MainKeyChoice | null {
  const spec = action.keyInput;
  if (!spec) return null;
  const matched = FUNCTION_KEY_TOKENS.find((token) => token.key === spec.key && token.code === spec.code);
  if (matched && matched.key && matched.code) {
    return { kind: 'key', label: matched.label, key: matched.key, code: matched.code };
  }
  const normalized = spec.key.length === 1 && /^[a-z]$/i.test(spec.key) ? spec.key.toLowerCase() : spec.key;
  return {
    kind: 'char',
    label: normalized === ' ' ? 'Space' : normalized.toUpperCase(),
    key: normalized,
    code: spec.code || inferRemoteWindowKeyCode(normalized),
  };
}

interface RemoteWindowShortcutEditorOverlayProps {
  open: boolean;
  initialMode?: 'list' | 'form';
  actions: RemoteWindowShortcutAction[];
  onChange: (nextActions: RemoteWindowShortcutAction[]) => void;
  onReset: () => void;
  onClose: () => void;
  overlayBottomInsetStyle: string;
  overlaySheetHeightStyle: string;
}

export function RemoteWindowShortcutEditorOverlay({
  open,
  initialMode = 'list',
  actions,
  onChange,
  onReset,
  onClose,
  overlayBottomInsetStyle,
  overlaySheetHeightStyle,
}: RemoteWindowShortcutEditorOverlayProps) {
  const [mode, setMode] = useState<EditorMode>(initialMode);
  const [formKind, setFormKind] = useState<FormKind>('key');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftMods, setDraftMods] = useState<Record<ModifierFlag, boolean>>(EMPTY_MODS);
  const [draftMainKey, setDraftMainKey] = useState<MainKeyChoice | null>(null);
  const [draftKeyInputText, setDraftKeyInputText] = useState('');
  const [draftPhraseText, setDraftPhraseText] = useState('');
  const [draftPhraseAutoEnter, setDraftPhraseAutoEnter] = useState(true);
  const [draftCategory, setDraftCategory] = useState('combo');
  const [draftNewCategory, setDraftNewCategory] = useState('');
  const [draftInPanel, setDraftInPanel] = useState(true);
  const [draftPinnedToStrip, setDraftPinnedToStrip] = useState(true);
  const [listFilter, setListFilter] = useState('__all__');
  const [presetTargetCategory, setPresetTargetCategory] = useState(AUTO_CATEGORY_SENTINEL);
  const [presetNotice, setPresetNotice] = useState('');

  useEffect(() => {
    setMode(open ? initialMode : 'list');
    setFormKind('key');
    setEditingId(null);
    setDraftLabel('');
    setDraftMods(EMPTY_MODS);
    setDraftMainKey(null);
    setDraftKeyInputText('');
    setDraftPhraseText('');
    setDraftPhraseAutoEnter(true);
    setDraftCategory('combo');
    setDraftNewCategory('');
    setDraftInPanel(true);
    setDraftPinnedToStrip(true);
    setListFilter('__all__');
    setPresetTargetCategory(AUTO_CATEGORY_SENTINEL);
    setPresetNotice('');
  }, [open, initialMode]);

  useEffect(() => {
    if (!presetNotice) return undefined;
    const timer = window.setTimeout(() => setPresetNotice(''), 2200);
    return () => window.clearTimeout(timer);
  }, [presetNotice]);

  const built = useMemo(() => {
    if (formKind === 'phrase') {
      const trimmed = draftPhraseText.trim();
      if (!trimmed) {
        return { preview: '', error: '' };
      }
      const sequence = draftPhraseAutoEnter ? `${trimmed}\r` : trimmed;
      return {
        sequence,
        preview: sequence.replace(/\r/g, '↵').replace(/\n/g, '⏎'),
        error: '',
      };
    }
    const tokens: RemoteWindowShortcutToken[] = [];
    for (const mod of MODIFIER_OPTIONS) {
      if (draftMods[mod.flag]) {
        tokens.push({ label: mod.label, kind: 'modifier', modifier: mod.flag });
      }
    }
    if (draftMainKey) {
      if (draftMainKey.kind === 'key') {
        tokens.push({ label: draftMainKey.label, kind: 'key', key: draftMainKey.key, code: draftMainKey.code });
      } else {
        tokens.push({ label: draftMainKey.label, kind: 'text', sequence: draftMainKey.key });
      }
    }
    return buildRemoteWindowShortcutFromTokens(tokens);
  }, [draftMainKey, draftMods, draftPhraseAutoEnter, draftPhraseText, formKind]);

  const categories = useMemo(
    () => listShortcutCategories(actions, 'mobile'),
    [actions],
  );

  const groupedActions = useMemo(() => {
    const filtered = listFilter === '__all__'
      ? actions
      : listFilter === '__hidden__'
        ? actions.filter((action) => !isShortcutInQuickPanel(action))
        : actions.filter((action) => resolveShortcutCategory(action, 'mobile') === listFilter);
    return groupShortcutsByCategory(filtered, 'mobile', { onlyInQuickPanel: false });
  }, [actions, listFilter]);

  if (!open || typeof document === 'undefined') return null;

  const openAddForm = (presetCategory?: string) => {
    const nextCategory = presetCategory || 'combo';
    setEditingId(null);
    setFormKind(nextCategory === 'custom' ? 'phrase' : 'key');
    setDraftLabel('');
    setDraftMods(EMPTY_MODS);
    setDraftMainKey(null);
    setDraftKeyInputText('');
    setDraftPhraseText('');
    setDraftPhraseAutoEnter(true);
    setDraftCategory(nextCategory);
    setDraftNewCategory('');
    setDraftInPanel(true);
    setDraftPinnedToStrip(true);
    setMode('form');
  };

  const openEditForm = (action: RemoteWindowShortcutAction) => {
    setEditingId(action.id);
    setDraftLabel(action.label);
    setDraftCategory(resolveShortcutCategory(action, 'mobile'));
    setDraftNewCategory('');
    setDraftInPanel(isShortcutInQuickPanel(action));
    setDraftPinnedToStrip(isShortcutPinnedToStrip(action));
    if (action.keyInput) {
      setFormKind('key');
      setDraftMods({
        metaKey: Boolean(action.keyInput.metaKey),
        ctrlKey: Boolean(action.keyInput.ctrlKey),
        altKey: Boolean(action.keyInput.altKey),
        shiftKey: Boolean(action.keyInput.shiftKey),
      });
      const mainKey = mainKeyChoiceFromAction(action);
      setDraftMainKey(mainKey);
      setDraftKeyInputText(mainKey?.kind === 'char' ? mainKey.key : '');
      setDraftPhraseText('');
      setDraftPhraseAutoEnter(true);
    } else {
      const split = splitTrailingEnter(action.sequence ?? '');
      setFormKind('phrase');
      setDraftMods(EMPTY_MODS);
      setDraftMainKey(null);
      setDraftKeyInputText('');
      setDraftPhraseText(split.text);
      setDraftPhraseAutoEnter(split.autoEnter);
    }
    setMode('form');
  };

  const handleToggleModifier = (flag: ModifierFlag) => {
    setDraftMods((prev) => ({ ...prev, [flag]: !prev[flag] }));
  };

  const handleSingleKeyTextChange = (raw: string) => {
    const chars = Array.from(raw);
    if (chars.length === 0) {
      setDraftKeyInputText('');
      setDraftMainKey((prev) => (prev?.kind === 'char' ? null : prev));
      return;
    }
    const ch = chars[chars.length - 1]!;
    const key = /^[a-z]$/i.test(ch) ? ch.toLowerCase() : ch;
    const code = inferRemoteWindowKeyCode(key);
    setDraftKeyInputText(key);
    setDraftMainKey({
      kind: 'char',
      label: key === ' ' ? 'Space' : key.toUpperCase(),
      key,
      code,
    });
  };

  const applyCommonKeyPreset = (preset: RemoteWindowCommonPreset) => {
    if (!preset.keyInput) return;
    setFormKind('key');
    setDraftLabel(preset.label);
    setDraftMods({
      metaKey: Boolean(preset.keyInput.metaKey),
      ctrlKey: Boolean(preset.keyInput.ctrlKey),
      altKey: Boolean(preset.keyInput.altKey),
      shiftKey: Boolean(preset.keyInput.shiftKey),
    });
    const mainKey = mainKeyChoiceFromAction({
      id: 'preset',
      label: preset.label,
      keyInput: preset.keyInput,
      order: 0,
    });
    setDraftMainKey(mainKey);
    setDraftKeyInputText(mainKey?.kind === 'char' ? mainKey.key : '');
    if (draftCategory === 'custom') {
      setDraftCategory('combo');
    }
  };

  const applyCommonPhrasePreset = (preset: RemoteWindowCommonPreset) => {
    if (!preset.sequence) return;
    const split = splitTrailingEnter(preset.sequence);
    setFormKind('phrase');
    setDraftLabel(preset.label);
    setDraftPhraseText(split.text);
    setDraftPhraseAutoEnter(split.autoEnter);
    if (draftCategory === 'combo' || draftCategory === 'nav') {
      setDraftCategory('custom');
    }
  };

  const toggleSystemEntry = (entry: SystemShortcutLibraryEntry) => {
    const existing = entry.keyInput
      ? findShortcutByKeySpec(actions, entry.keyInput)
      : actions.find((item) => item.sequence === entry.sequence);
    const chosenCategory = presetTargetCategory === AUTO_CATEGORY_SENTINEL
      ? entry.mobileCategory
      : presetTargetCategory;
    if (existing) {
      const nextVisible = !isShortcutInQuickPanel(existing);
      const toggled = toggleShortcutInQuickPanel(actions, existing.id, nextVisible);
      const updated = nextVisible && presetTargetCategory !== AUTO_CATEGORY_SENTINEL
        ? setShortcutCategory(toggled, existing.id, chosenCategory, 'mobile')
        : toggled;
      onChange(updated);
      setPresetNotice(nextVisible ? `已加入工具面板：${entry.label}` : `已从工具面板移出：${entry.label}`);
      return;
    }
    const next = upsertShortcutInCatalog(actions, {
      id: entry.id,
      label: entry.label,
      ...(entry.keyInput ? { keyInput: entry.keyInput } : { sequence: entry.sequence }),
      category: chosenCategory,
      inQuickPanel: true,
      pinnedToStrip: true,
    }, 'mobile');
    onChange(next);
    setPresetNotice(`已加入工具面板：${entry.label}`);
  };

  const canSave = Boolean((built.keyInput || built.sequence) && !built.error);

  const handleSave = () => {
    if (!canSave) return;
    const nextLabel = draftLabel.trim() || built.preview;
    const targetCategory = draftCategory === NEW_CATEGORY_SENTINEL
      ? (draftNewCategory.trim() || (built.sequence ? 'custom' : 'combo'))
      : draftCategory;
    const nextActions = upsertShortcutInCatalog(actions, {
      id: editingId ?? createShortcutActionId(),
      label: nextLabel,
      ...(built.keyInput ? { keyInput: built.keyInput } : { sequence: built.sequence }),
      category: targetCategory,
      inQuickPanel: draftInPanel,
      pinnedToStrip: draftPinnedToStrip,
    }, 'mobile');
    onChange(nextActions);
    setMode('list');
  };

  const headerTitle = mode === 'form'
    ? (editingId ? '编辑快捷键' : '新建快捷键')
    : mode === 'presets'
      ? '系统预设库'
      : '快捷键管理';

  return createPortal(
    <div
      data-quickbar-allow-pointer="true"
      data-no-drag="true"
      data-no-panel-drag="true"
      data-testid="remote-window-shortcut-editor-overlay"
      onPointerDown={STOP_PROPAGATION}
      onPointerMove={STOP_PROPAGATION}
      onPointerUp={STOP_PROPAGATION}
      onTouchStart={STOP_PROPAGATION}
      onTouchMove={STOP_PROPAGATION}
      onTouchEnd={STOP_PROPAGATION}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 240,
        backgroundColor: 'var(--zterm-sheet-overlay)',
        display: 'flex',
        alignItems: 'flex-end',
        paddingBottom: overlayBottomInsetStyle,
      }}
    >
      <div
        data-no-drag="true"
        data-no-panel-drag="true"
        onPointerDown={STOP_PROPAGATION}
        onTouchStart={STOP_PROPAGATION}
        onClick={STOP_PROPAGATION}
        style={{
          width: '100%',
          height: overlaySheetHeightStyle,
          maxHeight: overlaySheetHeightStyle,
          borderRadius: '10px 10px 0 0',
          border: '1px solid var(--zterm-panel-border)',
          borderBottom: 'none',
          backgroundColor: 'var(--zterm-panel-bg)',
          color: 'var(--zterm-panel-text)',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '10px 12px',
            borderBottom: '1px solid var(--zterm-panel-border)',
            backgroundColor: 'var(--zterm-panel-surface)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          {mode !== 'list' ? (
            <AmbientButton
              onClick={() => setMode('list')}
              aria-label="返回串流快捷键列表"
              style={{
                minWidth: '32px',
                height: '32px',
                borderRadius: '6px',
                border: '1px solid var(--zterm-panel-border)',
                backgroundColor: 'var(--zterm-panel-bg)',
                color: 'var(--zterm-panel-text)',
                fontSize: '18px',
                lineHeight: 1,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              ‹
            </AmbientButton>
          ) : null}
          <div style={{ flex: 1, fontSize: '15px', fontWeight: 650, minWidth: 0 }}>
            {headerTitle}
          </div>
          {mode === 'list' ? (
            <AmbientButton
              onClick={onReset}
              style={{
                ...compactOverlayTextButton(
                  'var(--zterm-panel-bg)',
                  'var(--zterm-panel-text)',
                ),
                minHeight: '32px',
                border: '1px solid var(--zterm-panel-border)',
                borderRadius: '6px',
                fontSize: '12px',
              }}
            >
              恢复默认
            </AmbientButton>
          ) : null}
          <AmbientButton
            onClick={onClose}
            aria-label="关闭串流快捷键设置"
            style={{
              minWidth: '32px',
              height: '32px',
              borderRadius: '6px',
              border: '1px solid var(--zterm-panel-border)',
              backgroundColor: 'var(--zterm-panel-bg)',
              color: 'var(--zterm-panel-text)',
              fontSize: '18px',
              lineHeight: 1,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            ×
          </AmbientButton>
        </div>

        <div
          style={{
            flex: 1,
            minHeight: 0,
            padding: '10px 12px',
            overflowY: 'auto',
            overflowX: 'hidden',
            WebkitOverflowScrolling: 'touch',
            touchAction: 'pan-y',
            overscrollBehaviorY: 'contain',
            paddingBottom: 'calc(18px + env(safe-area-inset-bottom, 0px))',
          }}
        >
          {mode === 'list' ? (
            <div
              data-testid="remote-window-shortcut-editor-list"
              style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                <AmbientButton
                  onClick={() => openAddForm()}
                  data-testid="remote-window-shortcut-add"
                  style={{
                    minHeight: '36px',
                    padding: '0 10px',
                    borderRadius: '6px',
                    border: '1px solid var(--zterm-panel-border)',
                    backgroundColor: 'var(--zterm-panel-active)',
                    color: 'var(--zterm-panel-text)',
                    fontWeight: 600,
                    fontSize: '13.5px',
                    cursor: 'pointer',
                  }}
                >
                  + 新建快捷键
                </AmbientButton>
                <AmbientButton
                  onClick={() => setMode('presets')}
                  data-testid="remote-window-shortcut-open-presets"
                  style={{
                    minHeight: '36px',
                    padding: '0 10px',
                    borderRadius: '6px',
                    border: '1px solid var(--zterm-panel-border)',
                    backgroundColor: 'var(--zterm-panel-surface)',
                    color: 'var(--zterm-panel-text)',
                    fontWeight: 600,
                    fontSize: '13.5px',
                    cursor: 'pointer',
                  }}
                >
                  系统预设库
                </AmbientButton>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {[
                  { id: '__all__', label: `全部 (${actions.length})` },
                  ...categories.map((cat) => ({ id: cat.id, label: cat.label })),
                  { id: '__hidden__', label: '已隐藏' },
                ].map((pill) => (
                  <AmbientButton
                    key={pill.id}
                    onClick={() => setListFilter(pill.id)}
                    style={{
                      minHeight: '32px',
                      padding: '0 10px',
                      borderRadius: '6px',
                      border: '1px solid var(--zterm-panel-border)',
                      backgroundColor: listFilter === pill.id ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-surface)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: '12px',
                      fontWeight: listFilter === pill.id ? 600 : 500,
                    }}
                  >
                    {pill.label}
                  </AmbientButton>
                ))}
              </div>

              {groupedActions.length === 0 ? (
                <div style={{ padding: '20px 0', textAlign: 'center', fontSize: '13px', color: 'var(--zterm-panel-muted)' }}>
                  当前分组暂无快捷键，点击「+ 新建快捷键」或「系统预设库」添加
                </div>
              ) : groupedActions.map((group) => (
                <div
                  key={group.id}
                  style={{
                    borderRadius: '8px',
                    backgroundColor: 'var(--zterm-panel-surface)',
                    border: '1px solid var(--zterm-panel-border)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '8px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      backgroundColor: 'var(--zterm-panel-surface)',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '13.5px', fontWeight: 600 }}>{group.label}</div>
                      <div style={{ fontSize: '11.5px', color: 'var(--zterm-panel-muted)', marginTop: '2px' }}>
                        共 {group.items.length} 项
                      </div>
                    </div>
                    <AmbientButton
                      onClick={() => openAddForm(group.id)}
                      style={{
                        ...compactOverlayTextButton(
                          'var(--zterm-panel-bg)',
                          'var(--zterm-panel-text)',
                        ),
                        minHeight: '32px',
                        border: '1px solid var(--zterm-panel-border)',
                        borderRadius: '6px',
                        fontSize: '12px',
                      }}
                    >
                      + 添加到此组
                    </AmbientButton>
                  </div>

                  {group.items.map((action, index) => {
                    const inPanel = isShortcutInQuickPanel(action);
                    const inStrip = isShortcutPinnedToStrip(action);
                    const resolvedCat = resolveShortcutCategory(action, 'mobile');
                    return (
                      <div
                        key={action.id}
                        style={{
                          padding: '8px 10px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          borderTop: '1px solid var(--zterm-panel-border)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <AmbientButton
                            onClick={() => openEditForm(action)}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              border: 'none',
                              background: 'transparent',
                              padding: 0,
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <div style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--zterm-panel-text)' }}>
                              {action.label}
                            </div>
                            <div style={{ fontSize: '11.5px', color: 'var(--zterm-panel-muted)', marginTop: '2px' }}>
                              {formatRemoteWindowShortcutSubtitle(action)}
                            </div>
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => onChange(moveShortcutWithinCategory(actions, action.id, -1, 'mobile'))}
                            disabled={index === 0}
                            style={{ ...compactOverlayIconButton(index === 0), minWidth: '32px', minHeight: '32px', borderRadius: '6px' }}
                            aria-label={`上移 ${action.label}`}
                          >
                            ↑
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => onChange(moveShortcutWithinCategory(actions, action.id, 1, 'mobile'))}
                            disabled={index === group.items.length - 1}
                            style={{ ...compactOverlayIconButton(index === group.items.length - 1), minWidth: '32px', minHeight: '32px', borderRadius: '6px' }}
                            aria-label={`下移 ${action.label}`}
                          >
                            ↓
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => openEditForm(action)}
                            style={{
                              ...compactOverlayTextButton('var(--zterm-panel-bg)', 'var(--zterm-panel-text)'),
                              minHeight: '32px',
                              border: '1px solid var(--zterm-panel-border)',
                              borderRadius: '6px',
                            }}
                            aria-label={`编辑 ${action.label}`}
                          >
                            编辑
                          </AmbientButton>
                          {actions.length > 1 ? (
                            <AmbientButton
                              onClick={() => onChange(deleteShortcutFromCatalog(actions, action.id))}
                              style={{
                                ...compactOverlayTextButton('var(--zterm-panel-danger-soft)', 'var(--zterm-panel-danger)'),
                                minHeight: '32px',
                                borderRadius: '6px',
                              }}
                              aria-label={`删除 ${action.label}`}
                            >
                              删除
                            </AmbientButton>
                          ) : null}
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                          <AmbientButton
                            onClick={() => onChange(toggleShortcutInQuickPanel(actions, action.id))}
                            aria-label={`面板显示 ${action.label}`}
                            aria-pressed={inPanel}
                            style={{
                              ...compactOverlayTextButton(
                                inPanel ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                                'var(--zterm-panel-text)',
                              ),
                              minHeight: '32px',
                              border: '1px solid var(--zterm-panel-border)',
                              borderRadius: '6px',
                              fontSize: '12px',
                            }}
                          >
                            {inPanel ? '工具面板：显示' : '工具面板：隐藏'}
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => onChange(toggleShortcutPinnedToStrip(actions, action.id))}
                            aria-label={`底栏显示 ${action.label}`}
                            aria-pressed={inStrip}
                            style={{
                              ...compactOverlayTextButton(
                                inStrip ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                                'var(--zterm-panel-text)',
                              ),
                              minHeight: '32px',
                              border: '1px solid var(--zterm-panel-border)',
                              borderRadius: '6px',
                              fontSize: '12px',
                            }}
                          >
                            {inStrip ? '底部栏：固定' : '底部栏：未固定'}
                          </AmbientButton>
                          <select
                            aria-label={`归类 ${action.label}`}
                            value={resolvedCat}
                            onPointerDown={STOP_PROPAGATION}
                            onTouchStart={STOP_PROPAGATION}
                            onChange={(event) => onChange(setShortcutCategory(actions, action.id, event.target.value, 'mobile'))}
                            style={SELECT_STYLE}
                          >
                            {categories.map((cat) => (
                              <option key={cat.id} value={cat.id}>{cat.label}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : mode === 'presets' ? (
            <div
              data-testid="remote-window-shortcut-presets-list"
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: '8px',
                  border: '1px solid var(--zterm-panel-border)',
                  backgroundColor: 'var(--zterm-panel-surface)',
                  fontSize: '12px',
                  color: 'var(--zterm-panel-text)',
                  lineHeight: 1.45,
                }}
              >
                点击即可加入或移出工具面板，不会向远端发送按键。
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>加入分组</span>
                <select
                  aria-label="预设加入分组"
                  value={presetTargetCategory}
                  onPointerDown={STOP_PROPAGATION}
                  onTouchStart={STOP_PROPAGATION}
                  onChange={(event) => setPresetTargetCategory(event.target.value)}
                  style={{ ...SELECT_STYLE, flex: 1 }}
                >
                  <option value={AUTO_CATEGORY_SENTINEL}>自动按类型归类</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>{cat.label}</option>
                  ))}
                </select>
              </div>

              {presetNotice ? (
                <div
                  role="status"
                  style={{
                    fontSize: '12px',
                    color: 'var(--zterm-panel-text)',
                    padding: '6px 10px',
                    borderRadius: '6px',
                    backgroundColor: 'var(--zterm-panel-active)',
                    border: '1px solid var(--zterm-panel-border)',
                  }}
                >
                  {presetNotice}
                </div>
              ) : null}

              {PRESET_GROUPS.map((group) => {
                const entries = SYSTEM_SHORTCUT_LIBRARY.filter((entry) => entry.macCategory === group.id);
                if (entries.length === 0) return null;
                return (
                  <div
                    key={group.id}
                    style={{
                      borderRadius: '8px',
                      border: '1px solid var(--zterm-panel-border)',
                      backgroundColor: 'var(--zterm-panel-surface)',
                      padding: '8px 10px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    }}
                  >
                    <div style={{ fontSize: '13.5px', fontWeight: 600 }}>{group.label}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px' }}>
                      {entries.map((entry) => {
                        const matched = entry.keyInput
                          ? findShortcutByKeySpec(actions, entry.keyInput)
                          : actions.find((item) => item.sequence === entry.sequence);
                        const alreadyInPanel = Boolean(matched && isShortcutInQuickPanel(matched));
                        return (
                          <AmbientButton
                            key={entry.id}
                            onClick={() => toggleSystemEntry(entry)}
                            aria-label={`快速加入 ${entry.label}`}
                            aria-pressed={alreadyInPanel}
                            style={{
                              minHeight: '38px',
                              padding: '6px 8px',
                              borderRadius: '6px',
                              border: '1px solid var(--zterm-panel-border)',
                              backgroundColor: alreadyInPanel ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                              color: 'var(--zterm-panel-text)',
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'flex-start',
                              justifyContent: 'center',
                              gap: '2px',
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <span style={{ fontSize: '12.5px', fontWeight: 600 }}>
                              {alreadyInPanel ? `✓ ${entry.label}` : `+ ${entry.label}`}
                            </span>
                            <span style={{ fontSize: '11.5px', color: 'var(--zterm-panel-muted)' }}>
                              {entry.hint} · {alreadyInPanel ? '已在面板' : '加入面板'}
                            </span>
                          </AmbientButton>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              style={{
                borderRadius: '8px',
                backgroundColor: 'var(--zterm-panel-surface)',
                border: '1px solid var(--zterm-panel-border)',
                padding: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '6px',
                  borderRadius: '6px',
                  backgroundColor: 'var(--zterm-panel-bg)',
                  padding: '4px',
                  border: '1px solid var(--zterm-panel-border)',
                }}
              >
                <AmbientButton
                  onClick={() => setFormKind('key')}
                  aria-pressed={formKind === 'key'}
                  style={{
                    minHeight: '34px',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: formKind === 'key' ? 'var(--zterm-panel-active)' : 'transparent',
                    color: 'var(--zterm-panel-text)',
                    fontWeight: 600,
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  组合键 / 按键
                </AmbientButton>
                <AmbientButton
                  onClick={() => setFormKind('phrase')}
                  aria-pressed={formKind === 'phrase'}
                  style={{
                    minHeight: '34px',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: formKind === 'phrase' ? 'var(--zterm-panel-active)' : 'transparent',
                    color: 'var(--zterm-panel-text)',
                    fontWeight: 600,
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  快捷短语
                </AmbientButton>
              </div>

              {formKind === 'key' ? (
                <>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', fontWeight: 600 }}>常用组合（点一下填入）</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {KEY_PRESETS.map((preset) => (
                        <AmbientButton
                          key={preset.label}
                          onClick={() => applyCommonKeyPreset(preset)}
                          style={{
                            minHeight: '32px',
                            padding: '0 10px',
                            borderRadius: '6px',
                            border: '1px solid var(--zterm-panel-border)',
                            backgroundColor: 'var(--zterm-panel-bg)',
                            color: 'var(--zterm-panel-text)',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          {preset.label}
                        </AmbientButton>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', fontWeight: 600 }}>1. 选择修饰键（可多选，再点取消）</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px' }}>
                      {MODIFIER_OPTIONS.map((mod) => {
                        const active = draftMods[mod.flag];
                        return (
                          <AmbientButton
                            key={mod.flag}
                            onClick={() => handleToggleModifier(mod.flag)}
                            aria-pressed={active}
                            style={{
                              minHeight: '36px',
                              padding: '0 10px',
                              borderRadius: '6px',
                              border: '1px solid var(--zterm-panel-border)',
                              backgroundColor: active ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                              color: 'var(--zterm-panel-text)',
                              fontSize: '13px',
                              fontWeight: active ? 600 : 500,
                              cursor: 'pointer',
                            }}
                          >
                            {active ? `✓ ${mod.label}` : mod.label}
                          </AmbientButton>
                        );
                      })}
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', fontWeight: 600 }}>2. 选择主按键</div>
                    <AmbientInput
                      aria-label="主按键字符"
                      value={draftKeyInputText}
                      onChange={(event) => handleSingleKeyTextChange(event.target.value)}
                      placeholder="输入字母/数字/符号，如 b、s、1"
                      style={{ ...lightEditorInputStyle(), minHeight: '36px' }}
                    />
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {COMMON_LETTER_KEYS.map((letter) => {
                        const lower = letter.toLowerCase();
                        const selected = draftMainKey?.kind === 'char' && draftMainKey.key === lower;
                        return (
                          <AmbientButton
                            key={letter}
                            onClick={() => {
                              setDraftKeyInputText(lower);
                              setDraftMainKey({
                                kind: 'char',
                                label: letter,
                                key: lower,
                                code: `Key${letter}`,
                              });
                            }}
                            aria-pressed={selected}
                            style={{
                              minWidth: '34px',
                              minHeight: '32px',
                              padding: '0 8px',
                              borderRadius: '6px',
                              border: '1px solid var(--zterm-panel-border)',
                              backgroundColor: selected ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                              color: 'var(--zterm-panel-text)',
                              fontSize: '12.5px',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            {letter}
                          </AmbientButton>
                        );
                      })}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '6px' }}>
                      {FUNCTION_KEY_TOKENS.map((token) => {
                        const selected = draftMainKey?.kind === 'key' && draftMainKey.code === token.code;
                        return (
                          <AmbientButton
                            key={`${token.label}-${token.code}`}
                            onClick={() => {
                              setDraftKeyInputText('');
                              setDraftMainKey({
                                kind: 'key',
                                label: token.label,
                                key: token.key || token.label,
                                code: token.code || inferRemoteWindowKeyCode(token.key || token.label),
                              });
                            }}
                            aria-label={token.label}
                            aria-pressed={selected}
                            style={{
                              minHeight: '32px',
                              padding: '0 4px',
                              borderRadius: '6px',
                              border: '1px solid var(--zterm-panel-border)',
                              backgroundColor: selected ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                              color: 'var(--zterm-panel-text)',
                              fontSize: '12px',
                              fontWeight: selected ? 600 : 500,
                              cursor: 'pointer',
                            }}
                          >
                            {token.label}
                          </AmbientButton>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', fontWeight: 600 }}>常用短语（点一下填入）</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {PHRASE_PRESETS.map((preset) => (
                      <AmbientButton
                        key={preset.label}
                        onClick={() => applyCommonPhrasePreset(preset)}
                        style={{
                          minHeight: '32px',
                          padding: '0 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--zterm-panel-border)',
                          backgroundColor: 'var(--zterm-panel-bg)',
                          color: 'var(--zterm-panel-text)',
                          fontSize: '12.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {preset.label}
                      </AmbientButton>
                    ))}
                  </div>
                  <AmbientInput
                    aria-label="快捷短语内容"
                    value={draftPhraseText}
                    onChange={(event) => setDraftPhraseText(event.target.value)}
                    placeholder="输入要发送的文字或命令，如：继续执行"
                    style={{ ...lightEditorInputStyle(), minHeight: '38px' }}
                  />
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px' }}>
                    <input
                      type="checkbox"
                      checked={draftPhraseAutoEnter}
                      onChange={(event) => setDraftPhraseAutoEnter(event.target.checked)}
                    />
                    <span>发送后自动回车 (Enter)</span>
                  </label>
                </div>
              )}

              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--zterm-panel-border)',
                  backgroundColor: 'var(--zterm-panel-bg)',
                  fontSize: '12.5px',
                  color: built.error ? 'var(--zterm-panel-danger)' : 'var(--zterm-panel-text)',
                  lineHeight: 1.4,
                }}
              >
                {built.error
                  ? built.error
                  : built.preview
                    ? `${formKind === 'phrase' ? '将发送文本' : '将发送按键'}：${built.preview}`
                    : (formKind === 'phrase' ? '请输入短语内容' : '请先选择修饰键/主按键，或点选上方常用组合')}
              </div>

              <AmbientInput
                value={draftLabel}
                onChange={(event) => setDraftLabel(event.target.value)}
                placeholder="快捷键名称 / 显示名称"
                style={{ ...lightEditorInputStyle(), minHeight: '36px' }}
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <span style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', flexShrink: 0 }}>所属分组</span>
                <select
                  aria-label="快捷键归类"
                  value={draftCategory}
                  onPointerDown={STOP_PROPAGATION}
                  onTouchStart={STOP_PROPAGATION}
                  onChange={(event) => setDraftCategory(event.target.value)}
                  style={{ ...SELECT_STYLE, flex: '1 1 140px', minHeight: '36px' }}
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>{cat.label}</option>
                  ))}
                  <option value={NEW_CATEGORY_SENTINEL}>+ 新建分组…</option>
                </select>
                {draftCategory === NEW_CATEGORY_SENTINEL ? (
                  <AmbientInput
                    aria-label="新归类名称"
                    value={draftNewCategory}
                    onChange={(event) => setDraftNewCategory(event.target.value)}
                    placeholder="输入新分组名称"
                    style={{ ...lightEditorInputStyle(), flex: '1 1 140px', minHeight: '36px' }}
                  />
                ) : null}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', fontSize: '12.5px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    checked={draftInPanel}
                    onChange={(event) => setDraftInPanel(event.target.checked)}
                  />
                  <span>显示在工具面板</span>
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    checked={draftPinnedToStrip}
                    onChange={(event) => setDraftPinnedToStrip(event.target.checked)}
                  />
                  <span>固定到底部快捷栏</span>
                </label>
              </div>

              <AmbientButton
                onClick={handleSave}
                disabled={!canSave}
                data-testid="remote-window-shortcut-save"
                style={{
                  width: '100%',
                  minHeight: '42px',
                  border: '1px solid var(--zterm-panel-border)',
                  borderRadius: '6px',
                  backgroundColor: 'var(--zterm-panel-active)',
                  color: 'var(--zterm-panel-text)',
                  fontWeight: 600,
                  fontSize: '14.5px',
                  cursor: canSave ? 'pointer' : 'not-allowed',
                  opacity: canSave ? 1 : 0.55,
                  marginTop: '2px',
                }}
              >
                {editingId ? '保存快捷键' : '添加快捷键'}
              </AmbientButton>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
