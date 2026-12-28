import { useEffect, useMemo, useState } from 'react';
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
import { AmbientButton, AmbientInput, AmbientTextarea } from '../ambient';
import {
  REMOTE_WINDOW_COMMON_PRESETS,
  REMOTE_WINDOW_KEYBOARD_TOKENS,
  buildRemoteWindowShortcutFromTokens,
  buildTokensFromRemoteWindowShortcutAction,
  formatRemoteWindowShortcutSubtitle,
  type RemoteWindowCommonPreset,
  type RemoteWindowShortcutAction,
  type RemoteWindowShortcutToken,
} from '../../lib/remote-window-shortcut-actions';
import {
  compactOverlayIconButton,
  compactOverlayTextButton,
  createShortcutActionId,
  floatingPillButton,
  lightEditorInputStyle,
  shortcutTokenGridButton,
} from './terminal-quickbar-helpers';

const NEW_CATEGORY_SENTINEL = '__new__';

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
  const [mode, setMode] = useState<'list' | 'form'>(initialMode);
  const [tab, setTab] = useState<'keyboard' | 'common'>('keyboard');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftTokens, setDraftTokens] = useState<RemoteWindowShortcutToken[]>([]);
  const [draftTextInput, setDraftTextInput] = useState('');
  const [draftCategory, setDraftCategory] = useState('custom');
  const [draftNewCategory, setDraftNewCategory] = useState('');
  const [draftInPanel, setDraftInPanel] = useState(true);
  const [draftPinnedToStrip, setDraftPinnedToStrip] = useState(true);
  const [listFilter, setListFilter] = useState('__all__');

  useEffect(() => {
    setMode(open ? initialMode : 'list');
    setEditingId(null);
    setDraftLabel('');
    setDraftTokens([]);
    setDraftTextInput('');
    setDraftCategory('custom');
    setDraftNewCategory('');
    setDraftInPanel(true);
    setDraftPinnedToStrip(true);
    setListFilter('__all__');
  }, [open, initialMode]);

  const built = useMemo(
    () => buildRemoteWindowShortcutFromTokens(draftTokens),
    [draftTokens],
  );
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

  if ((!open || typeof document === 'undefined')) return null;

  const openAddForm = (presetCategory?: string) => {
    setEditingId(null);
    setDraftLabel('');
    setDraftTokens([]);
    setDraftTextInput('');
    setDraftCategory(presetCategory || 'custom');
    setDraftNewCategory('');
    setDraftInPanel(true);
    setDraftPinnedToStrip(true);
    setTab('keyboard');
    setMode('form');
  };

  const openEditForm = (action: RemoteWindowShortcutAction) => {
    setEditingId(action.id);
    setDraftLabel(action.label);
    setDraftTokens(buildTokensFromRemoteWindowShortcutAction(action));
    setDraftTextInput('');
    setDraftCategory(resolveShortcutCategory(action, 'mobile'));
    setDraftNewCategory('');
    setDraftInPanel(isShortcutInQuickPanel(action));
    setDraftPinnedToStrip(isShortcutPinnedToStrip(action));
    setTab('keyboard');
    setMode('form');
  };

  const appendToken = (token: RemoteWindowShortcutToken) => {
    setDraftTokens((current) => [...current, token]);
  };

  const applyCommonPreset = (preset: RemoteWindowCommonPreset) => {
    setDraftLabel(preset.label);
    if ((preset.keyInput)) {
      setDraftTokens(
        buildTokensFromRemoteWindowShortcutAction({
          id: 'preset',
          label: preset.label,
          keyInput: preset.keyInput,
          order: 0,
        }),
      );
      setDraftCategory('combo');
    } else if ((preset.sequence)) {
      setDraftTokens([{ label: preset.label, kind: 'text', sequence: preset.sequence }]);
      setDraftCategory('custom');
    }
  };

  const quickPinSystemEntry = (entry: SystemShortcutLibraryEntry) => {
    const existing = entry.keyInput
      ? findShortcutByKeySpec(actions, entry.keyInput)
      : actions.find((item) => item.sequence === entry.sequence);
    const chosenCat = draftCategory === NEW_CATEGORY_SENTINEL
      ? (draftNewCategory.trim() || entry.mobileCategory)
      : (draftCategory || entry.mobileCategory);
    if (existing) {
      const updated = setShortcutCategory(
        toggleShortcutInQuickPanel(actions, existing.id, true),
        existing.id,
        chosenCat,
        'mobile',
      );
      onChange(updated);
      return;
    }
    const next = upsertShortcutInCatalog(actions, {
      id: entry.id,
      label: entry.label,
      ...(entry.keyInput ? { keyInput: entry.keyInput } : { sequence: entry.sequence }),
      category: chosenCat,
      inQuickPanel: true,
      pinnedToStrip: true,
    }, 'mobile');
    onChange(next);
  };

  const appendTextInput = () => {
    const value = draftTextInput.trim();
    if ((!value)) return undefined;
    appendToken({ label: value, kind: 'text', sequence: value });
    setDraftTextInput('');
    return undefined;
  };

  const canSave = Boolean((built.keyInput || built.sequence) && !built.error);

  const handleSave = () => {
    if ((!canSave)) return undefined;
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
    return undefined;
  };

  return createPortal(
    <div
      data-quickbar-allow-pointer="true"
      data-testid="remote-window-shortcut-editor-overlay"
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
        style={{
          width: '100%',
          height: overlaySheetHeightStyle,
          maxHeight: overlaySheetHeightStyle,
          borderRadius: '10px 10px 0 0',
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
            padding: '10px 18px 12px',
            borderBottom: '1px solid var(--zterm-panel-border)',
            backgroundColor: 'var(--zterm-panel-surface)',
          }}
        >
          <div
            style={{
              width: '42px',
              height: '5px',
              borderRadius: '999px',
              backgroundColor: 'var(--zterm-panel-border)',
              margin: '0 auto 12px',
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {mode === 'form' ? (
              <AmbientButton
                onClick={() => setMode('list')}
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '999px',
                  border: 'none',
                  backgroundColor: 'var(--zterm-panel-bg)',
                  color: 'var(--zterm-panel-text)',
                  fontSize: '20px',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
                aria-label="返回串流快捷键列表"
              >
                ‹
              </AmbientButton>
            ) : (
              <div style={{ width: '34px', height: '34px', flexShrink: 0 }} />
            )}
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: '18px', fontWeight: 600, textAlign: 'center' }}>
                {mode === 'form'
                  ? (editingId ? '编辑串流快捷键' : '添加串流快捷键')
                  : '串流快捷按键管理'}
              </div>
            </div>
            <AmbientButton
              onClick={onClose}
              style={{
                width: '34px',
                height: '34px',
                borderRadius: '999px',
                border: 'none',
                backgroundColor: 'var(--zterm-panel-bg)',
                color: 'var(--zterm-panel-text)',
                fontSize: '20px',
                cursor: 'pointer',
                flexShrink: 0,
              }}
              aria-label="关闭串流快捷键设置"
            >
              ×
            </AmbientButton>
          </div>
        </div>

        <div
          style={{
            flex: 1,
            minHeight: 0,
            padding: '12px 14px',
            overflowY: 'auto',
            overflowX: 'hidden',
            WebkitOverflowScrolling: 'touch',
            touchAction: 'pan-y',
            overscrollBehaviorY: 'contain',
            paddingBottom: 'calc(20px + env(safe-area-inset-bottom, 0px))',
          }}
        >
          {mode === 'list' ? (
            <div
              data-testid="remote-window-shortcut-editor-list"
              style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', lineHeight: 1.4, flex: 1 }}>
                  支持编辑、归类、调整顺序，并可自由开关是否在快捷面板或底部快捷栏显示。
                </div>
                <AmbientButton
                  onClick={onReset}
                  style={compactOverlayTextButton(
                    'var(--zterm-panel-surface)',
                    'var(--zterm-panel-text)',
                  )}
                >
                  恢复默认
                </AmbientButton>
                <AmbientButton
                  onClick={() => openAddForm()}
                  data-testid="remote-window-shortcut-add"
                  style={{
                    minHeight: '34px',
                    padding: '0 12px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: 'var(--zterm-panel-active)',
                    color: 'var(--zterm-panel-text)',
                    fontWeight: 600,
                    fontSize: '13px',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  + 添加按键
                </AmbientButton>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {[
                  { id: '__all__', label: `全部 (${actions.length})` },
                  ...categories.map((cat) => ({ id: cat.id, label: cat.label })),
                  { id: '__hidden__', label: '未在面板' },
                ].map((pill) => (
                  <AmbientButton
                    key={pill.id}
                    onClick={() => setListFilter(pill.id)}
                    style={{
                      minHeight: '28px',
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
                <div style={{ padding: '24px 0', textAlign: 'center', fontSize: '13px', color: 'var(--zterm-panel-muted)' }}>
                  当前归类下暂无快捷键，点击右上角「+ 添加按键」创建
                </div>
              ) : groupedActions.map((group) => (
                <div
                  key={group.id}
                  style={{
                    borderRadius: '10px',
                    backgroundColor: 'var(--zterm-panel-surface)',
                    border: '1px solid var(--zterm-panel-border)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '10px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      backgroundColor: 'var(--zterm-panel-surface)',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '14px', fontWeight: 600 }}>{group.label}</div>
                      <div style={{ fontSize: '11px', color: 'var(--zterm-panel-muted)', marginTop: '2px' }}>
                        共 {group.items.length} 个按键，按顺序展示
                      </div>
                    </div>
                    <AmbientButton
                      onClick={() => openAddForm(group.id)}
                      style={compactOverlayTextButton(
                        'var(--zterm-panel-bg)',
                        'var(--zterm-panel-text)',
                      )}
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
                          padding: '10px 12px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                          borderTop: '1px solid var(--zterm-panel-border)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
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
                            <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--zterm-panel-text)' }}>
                              {action.label}
                            </div>
                            <div style={{ fontSize: '11px', color: 'var(--zterm-panel-muted)', marginTop: '2px' }}>
                              {formatRemoteWindowShortcutSubtitle(action)}
                            </div>
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => onChange(moveRemoteWindowShortcutActionInGroup(actions, action.id, -1))}
                            disabled={index === 0}
                            style={compactOverlayIconButton(index === 0)}
                            aria-label={`上移 ${action.label}`}
                          >
                            ↑
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => onChange(moveRemoteWindowShortcutActionInGroup(actions, action.id, 1))}
                            disabled={index === group.items.length - 1}
                            style={compactOverlayIconButton(index === group.items.length - 1)}
                            aria-label={`下移 ${action.label}`}
                          >
                            ↓
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => openEditForm(action)}
                            style={compactOverlayTextButton(
                              'var(--zterm-panel-bg)',
                              'var(--zterm-panel-text)',
                            )}
                            aria-label={`编辑 ${action.label}`}
                          >
                            编辑
                          </AmbientButton>
                          {actions.length > 1 ? (
                            <AmbientButton
                              onClick={() => onChange(deleteShortcutFromCatalog(actions, action.id))}
                              style={compactOverlayTextButton(
                                'var(--zterm-panel-danger-soft)',
                                'var(--zterm-panel-danger)',
                              )}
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
                            style={compactOverlayTextButton(
                              inPanel ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                              'var(--zterm-panel-text)',
                            )}
                          >
                            {inPanel ? '在面板' : '+ 面板'}
                          </AmbientButton>
                          <AmbientButton
                            onClick={() => onChange(toggleShortcutPinnedToStrip(actions, action.id))}
                            aria-label={`底栏显示 ${action.label}`}
                            aria-pressed={inStrip}
                            style={compactOverlayTextButton(
                              inStrip ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                              'var(--zterm-panel-text)',
                            )}
                          >
                            {inStrip ? '在底栏' : '+ 底栏'}
                          </AmbientButton>
                          <select
                            aria-label={`归类 ${action.label}`}
                            value={resolvedCat}
                            onChange={(event) => onChange(setShortcutCategory(actions, action.id, event.target.value, 'mobile'))}
                            style={{
                              minHeight: '28px',
                              padding: '0 8px',
                              borderRadius: '6px',
                              border: '1px solid var(--zterm-panel-border)',
                              backgroundColor: 'var(--zterm-panel-bg)',
                              color: 'var(--zterm-panel-text)',
                              fontSize: '12px',
                            }}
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
          ) : (
            <div
              style={{
                borderRadius: '10px',
                backgroundColor: 'var(--zterm-panel-surface)',
                border: '1px solid var(--zterm-panel-border)',
                padding: '14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <AmbientInput
                value={draftLabel}
                onChange={(event) => setDraftLabel(event.target.value)}
                placeholder="快捷键名称 / 显示名称"
                style={lightEditorInputStyle()}
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <select
                  aria-label="快捷键归类"
                  value={draftCategory}
                  onChange={(event) => setDraftCategory(event.target.value)}
                  style={{
                    flex: '1 1 140px',
                    minHeight: '38px',
                    padding: '0 10px',
                    borderRadius: '8px',
                    border: '1px solid var(--zterm-panel-border)',
                    backgroundColor: 'var(--zterm-panel-bg)',
                    color: 'var(--zterm-panel-text)',
                    fontSize: '13px',
                  }}
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>{cat.label}</option>
                  ))}
                  <option value={NEW_CATEGORY_SENTINEL}>+ 新建归类…</option>
                </select>
                {draftCategory === NEW_CATEGORY_SENTINEL ? (
                  <AmbientInput
                    aria-label="新归类名称"
                    value={draftNewCategory}
                    onChange={(event) => setDraftNewCategory(event.target.value)}
                    placeholder="输入新归类名称"
                    style={{ ...lightEditorInputStyle(), flex: '1 1 140px', minHeight: '38px' }}
                  />
                ) : null}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', fontSize: '12px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    checked={draftInPanel}
                    onChange={(event) => setDraftInPanel(event.target.checked)}
                  />
                  <span>显示在快捷面板</span>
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

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '8px',
                  borderRadius: '8px',
                  backgroundColor: 'var(--zterm-panel-bg)',
                  padding: '4px',
                }}
              >
                <AmbientButton
                  onClick={() => setTab('keyboard')}
                  style={{
                    minHeight: '38px',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: tab === 'keyboard' ? 'var(--zterm-panel-surface)' : 'transparent',
                    color: 'var(--zterm-panel-text)',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  桌面按键 / 组合
                </AmbientButton>
                <AmbientButton
                  onClick={() => setTab('common')}
                  style={{
                    minHeight: '38px',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: tab === 'common' ? 'var(--zterm-panel-surface)' : 'transparent',
                    color: 'var(--zterm-panel-text)',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  系统快捷键与常用
                </AmbientButton>
              </div>
              <AmbientTextarea
                value={built.preview}
                readOnly
                placeholder="点击下方按键组合，或直接输入字符/文本"
                style={{ ...lightEditorInputStyle(), minHeight: '60px' }}
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                {draftTokens.length === 0 ? (
                  <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)' }}>
                    当前还没有加入按键
                  </div>
                ) : (
                  draftTokens.map((token, index) => (
                    <AmbientButton
                      key={`${token.label}-${index}`}
                      onClick={() => setDraftTokens((current) => current.filter((_, i) => i !== index))}
                      style={floatingPillButton(
                        'var(--zterm-panel-active)',
                        'var(--zterm-panel-text)',
                      )}
                    >
                      {token.label} ×
                    </AmbientButton>
                  ))
                )}
                <AmbientButton
                  onClick={() => setDraftTokens([])}
                  disabled={draftTokens.length === 0}
                  style={floatingPillButton(
                    'var(--zterm-panel-bg)',
                    draftTokens.length === 0 ? 'var(--zterm-panel-muted)' : 'var(--zterm-panel-text)',
                  )}
                >
                  清空
                </AmbientButton>
              </div>
              {built.error ? (
                <div style={{ fontSize: '12px', color: 'var(--zterm-panel-danger)', lineHeight: 1.5 }}>
                  {built.error}
                </div>
              ) : null}

              {tab === 'keyboard' ? (
                <>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <AmbientInput
                      value={draftTextInput}
                      onChange={(event) => setDraftTextInput(event.target.value)}
                      placeholder="输入单个字母/数字/符号，或文本指令"
                      style={{ ...lightEditorInputStyle(), minHeight: '40px', flex: 1 }}
                    />
                    <AmbientButton
                      onClick={appendTextInput}
                      style={{
                        minWidth: '80px',
                        minHeight: '40px',
                        border: 'none',
                        borderRadius: '8px',
                        backgroundColor: 'var(--zterm-panel-active)',
                        color: 'var(--zterm-panel-text)',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      加入
                    </AmbientButton>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '6px' }}>
                    {REMOTE_WINDOW_KEYBOARD_TOKENS.map((token) => (
                      <AmbientButton
                        key={`${token.label}-${token.code || token.modifier}`}
                        onClick={() => appendToken(token)}
                        aria-label={token.label}
                        style={shortcutTokenGridButton(
                          token.kind === 'modifier',
                          draftTokens.some((c) => c.label === token.label && c.kind === token.kind),
                        )}
                      >
                        {token.label}
                      </AmbientButton>
                    ))}
                  </div>
                </>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '6px' }}>
                    {REMOTE_WINDOW_COMMON_PRESETS.map((preset) => (
                      <AmbientButton
                        key={preset.label}
                        onClick={() => applyCommonPreset(preset)}
                        style={shortcutTokenGridButton(false, false)}
                      >
                        {preset.label}
                      </AmbientButton>
                    ))}
                  </div>
                  <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--zterm-panel-muted)' }}>
                    一键加入当前快捷面板
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {SYSTEM_SHORTCUT_LIBRARY.map((entry) => {
                      const matched = entry.keyInput
                        ? findShortcutByKeySpec(actions, entry.keyInput)
                        : actions.find((item) => item.sequence === entry.sequence);
                      const alreadyInPanel = Boolean(matched && isShortcutInQuickPanel(matched));
                      return (
                        <AmbientButton
                          key={entry.id}
                          onClick={() => quickPinSystemEntry(entry)}
                          aria-label={`快速加入 ${entry.label}`}
                          style={{
                            minHeight: '30px',
                            padding: '0 8px',
                            borderRadius: '6px',
                            border: '1px solid var(--zterm-panel-border)',
                            backgroundColor: alreadyInPanel ? 'var(--zterm-panel-active)' : 'var(--zterm-panel-bg)',
                            color: 'var(--zterm-panel-text)',
                            fontSize: '12px',
                          }}
                        >
                          {alreadyInPanel ? `✓ ${entry.label}` : `+ ${entry.label}`}
                        </AmbientButton>
                      );
                    })}
                  </div>
                </div>
              )}

              <AmbientButton
                onClick={handleSave}
                disabled={!canSave}
                data-testid="remote-window-shortcut-save"
                style={{
                  width: '100%',
                  minHeight: '46px',
                  border: '1px solid var(--zterm-panel-accent-border)',
                  borderRadius: '8px',
                  backgroundColor: 'var(--zterm-panel-active)',
                  color: 'var(--zterm-panel-text)',
                  fontWeight: 600,
                  fontSize: '16px',
                  cursor: canSave ? 'pointer' : 'not-allowed',
                  opacity: canSave ? 1 : 0.55,
                  marginTop: '4px',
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

function moveRemoteWindowShortcutActionInGroup(
  actions: RemoteWindowShortcutAction[],
  id: string,
  delta: -1 | 1,
): RemoteWindowShortcutAction[] {
  return moveShortcutWithinCategory(actions, id, delta, 'mobile');
}
