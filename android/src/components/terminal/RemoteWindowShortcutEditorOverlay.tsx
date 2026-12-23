// @policy-table
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AmbientButton, AmbientInput, AmbientTextarea } from '../ambient';
import {
  REMOTE_WINDOW_COMMON_PRESETS,
  REMOTE_WINDOW_KEYBOARD_TOKENS,
  buildRemoteWindowShortcutFromTokens,
  buildTokensFromRemoteWindowShortcutAction,
  formatRemoteWindowShortcutSubtitle,
  moveRemoteWindowShortcutAction,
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

interface RemoteWindowShortcutEditorOverlayProps {
  open: boolean;
  actions: RemoteWindowShortcutAction[];
  onChange: (nextActions: RemoteWindowShortcutAction[]) => void;
  onReset: () => void;
  onClose: () => void;
  overlayBottomInsetStyle: string;
  overlaySheetHeightStyle: string;
}

export function RemoteWindowShortcutEditorOverlay({
  open,
  actions,
  onChange,
  onReset,
  onClose,
  overlayBottomInsetStyle,
  overlaySheetHeightStyle,
}: RemoteWindowShortcutEditorOverlayProps) {
const [mode, setMode] = useState<'list' | 'form'>('list');
const [tab, setTab] = useState<'keyboard' | 'common'>('keyboard');
const [editingId, setEditingId] = useState<string | null>(null);
const [draftLabel, setDraftLabel] = useState('');
const [draftTokens, setDraftTokens] = useState<RemoteWindowShortcutToken[]>([]);
const [draftTextInput, setDraftTextInput] = useState('');
useEffect(() => {
    ((!open) ? (() => {
      setMode('list');
      setEditingId(null);
      setDraftLabel('');
      setDraftTokens([]);
      setDraftTextInput('');
    })() : undefined);
  }, [open]);
const built = useMemo(
    () => buildRemoteWindowShortcutFromTokens(draftTokens),
    [draftTokens],
  );
return (!open || typeof document === 'undefined') ? (() => {
    return null;
  })() : (() => {
const openAddForm = () => {
    setEditingId(null);
    setDraftLabel('');
    setDraftTokens([]);
    setDraftTextInput('');
    setTab('keyboard');
    setMode('form');
  };
const openEditForm = (action: RemoteWindowShortcutAction) => {
    setEditingId(action.id);
    setDraftLabel(action.label);
    setDraftTokens(buildTokensFromRemoteWindowShortcutAction(action));
    setDraftTextInput('');
    setTab('keyboard');
    setMode('form');
  };
const appendToken = (token: RemoteWindowShortcutToken) => {
    setDraftTokens((current) => [...current, token]);
  };
const applyCommonPreset = (preset: RemoteWindowCommonPreset) => {
    setDraftLabel(preset.label);
    ((preset.keyInput) ? (() => {
      setDraftTokens(
        buildTokensFromRemoteWindowShortcutAction({
          id: 'preset',
          label: preset.label,
          keyInput: preset.keyInput,
          order: 0,
        }),
      );
    })() : (() => { ((preset.sequence) ? (() => {
      setDraftTokens([
        { label: preset.label, kind: 'text', sequence: preset.sequence },
      ]);
    })() : undefined); })());
  };
const appendTextInput = () => {
const value = draftTextInput.trim();
return (!value) ? (() => { return; })() : (() => {
appendToken({ label: value, kind: 'text', sequence: value });
setDraftTextInput('');
})();
};
const canSave = Boolean((built.keyInput || built.sequence) && !built.error);
const handleSave = () => {
return (!canSave) ? (() => { return; })() : (() => {
const nextLabel = draftLabel.trim() || built.preview;
const payload = built.keyInput
      ? { keyInput: built.keyInput, sequence: undefined }
      : { sequence: built.sequence, keyInput: undefined };
const nextActions = editingId
      ? actions.map((item) => (
          item.id === editingId
            ? { ...item, label: nextLabel, ...payload }
            : item
        ))
      : [
          ...actions,
          {
            id: createShortcutActionId(),
            label: nextLabel,
            ...payload,
            order: actions.length,
          },
        ];
onChange(nextActions);
setMode('list');
})();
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
        backdropFilter: 'blur(10px)',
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
          borderRadius: '26px 26px 0 0',
          backgroundColor: 'var(--zterm-panel-bg)',
          color: 'var(--zterm-panel-text)',
          boxShadow: '0 20px 50px var(--zterm-panel-shadow)',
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
              <div style={{ fontSize: '20px', fontWeight: 800, textAlign: 'center' }}>
                {mode === 'form'
                  ? (editingId ? '编辑串流快捷键' : '添加串流快捷键')
                  : '串流快捷按键设置'}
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
            padding: '16px',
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
              style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', lineHeight: 1.5, flex: 1 }}>
                  仅用于远程窗口串流，与 TUI 终端快捷键独立配置。支持 ⌘ / ⌥ / ⌃ / ⇧ 组合、功能键与常用文本。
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
              </div>

              <div
                style={{
                  borderRadius: '20px',
                  backgroundColor: 'var(--zterm-panel-surface)',
                  border: '1px solid var(--zterm-panel-border)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    padding: '16px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '16px', fontWeight: 800 }}>串流快捷栏按键</div>
                    <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', marginTop: '4px' }}>
                      共 {actions.length} 个按键，按顺序显示在串流工具栏第一行
                    </div>
                  </div>
                  <AmbientButton
                    onClick={openAddForm}
                    data-testid="remote-window-shortcut-add"
                    style={{
                      minHeight: '38px',
                      padding: '0 14px',
                      borderRadius: '999px',
                      border: 'none',
                      backgroundColor: 'color-mix(in srgb, var(--zterm-panel-accent) 14%, transparent)',
                      color: 'var(--zterm-panel-accent)',
                      fontWeight: 800,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    + 添加按键
                  </AmbientButton>
                </div>

                {actions.map((action, index) => (
                  <div
                    key={action.id}
                    style={{
                      padding: '12px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      borderTop: '1px solid var(--zterm-panel-border)',
                    }}
                  >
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
                      <div style={{ fontSize: '16px', fontWeight: 700, color: 'var(--zterm-panel-text)' }}>
                        {action.label}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted)', marginTop: '2px' }}>
                        {formatRemoteWindowShortcutSubtitle(action)}
                      </div>
                    </AmbientButton>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                      <AmbientButton
                        onClick={() => openEditForm(action)}
                        style={compactOverlayTextButton(
                          'color-mix(in srgb, var(--zterm-panel-accent) 14%, transparent)',
                          'var(--zterm-panel-accent)',
                        )}
                        aria-label={`编辑 ${action.label}`}
                      >
                        编辑
                      </AmbientButton>
                      <AmbientButton
                        onClick={() => onChange(moveRemoteWindowShortcutAction(actions, index, index - 1))}
                        disabled={index === 0}
                        style={compactOverlayIconButton(index === 0)}
                        aria-label={`上移 ${action.label}`}
                      >
                        ↑
                      </AmbientButton>
                      <AmbientButton
                        onClick={() => onChange(moveRemoteWindowShortcutAction(actions, index, index + 1))}
                        disabled={index === actions.length - 1}
                        style={compactOverlayIconButton(index === actions.length - 1)}
                        aria-label={`下移 ${action.label}`}
                      >
                        ↓
                      </AmbientButton>
                      {actions.length > 1 ? (
                        <AmbientButton
                          onClick={() => onChange(actions.filter((item) => item.id !== action.id))}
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
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div
              style={{
                borderRadius: '24px',
                backgroundColor: 'var(--zterm-panel-surface)',
                border: '1px solid var(--zterm-panel-border)',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
              }}
            >
              <AmbientInput
                value={draftLabel}
                onChange={(event) => setDraftLabel(event.target.value)}
                placeholder="快捷键名称 / 显示名称"
                style={lightEditorInputStyle()}
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '8px',
                  borderRadius: '18px',
                  backgroundColor: 'var(--zterm-panel-bg)',
                  padding: '6px',
                }}
              >
                <AmbientButton
                  onClick={() => setTab('keyboard')}
                  style={{
                    minHeight: '44px',
                    borderRadius: '14px',
                    border: 'none',
                    backgroundColor: tab === 'keyboard' ? 'var(--zterm-panel-surface)' : 'transparent',
                    color: tab === 'keyboard' ? 'var(--zterm-panel-accent)' : 'var(--zterm-panel-text)',
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  桌面按键 / 组合
                </AmbientButton>
                <AmbientButton
                  onClick={() => setTab('common')}
                  style={{
                    minHeight: '44px',
                    borderRadius: '14px',
                    border: 'none',
                    backgroundColor: tab === 'common' ? 'var(--zterm-panel-surface)' : 'transparent',
                    color: tab === 'common' ? 'var(--zterm-panel-accent)' : 'var(--zterm-panel-text)',
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  常用串流操作
                </AmbientButton>
              </div>
              <AmbientTextarea
                value={built.preview}
                readOnly
                placeholder="点击下方按键组合，或直接输入字符/文本"
                style={{ ...lightEditorInputStyle(), minHeight: '68px' }}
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
                        'color-mix(in srgb, var(--zterm-panel-accent) 10%, transparent)',
                        'var(--zterm-panel-accent)',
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
                        minWidth: '84px',
                        minHeight: '40px',
                        border: 'none',
                        borderRadius: '14px',
                        backgroundColor: 'color-mix(in srgb, var(--zterm-panel-accent) 14%, transparent)',
                        color: 'var(--zterm-panel-accent)',
                        fontWeight: 800,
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
              )}

              <AmbientButton
                onClick={handleSave}
                disabled={!canSave}
                data-testid="remote-window-shortcut-save"
                style={{
                  width: '100%',
                  minHeight: '52px',
                  border: '1px solid var(--zterm-panel-accent-border)',
                  borderRadius: '16px',
                  backgroundColor: 'var(--zterm-panel-active)',
                  color: 'var(--zterm-panel-accent)',
                  fontWeight: 800,
                  fontSize: '18px',
                  cursor: canSave ? 'pointer' : 'not-allowed',
                  opacity: canSave ? 1 : 0.55,
                  marginTop: '6px',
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
})();
}
