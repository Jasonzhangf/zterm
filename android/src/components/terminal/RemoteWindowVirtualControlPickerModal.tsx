// @policy-table
import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  VIRTUAL_CONTROL_FULL_KEY_CATALOG,
  VIRTUAL_CONTROL_KEY_CATEGORY_TABS,
  VIRTUAL_CONTROL_PRESET_TABLE,
  addCustomVirtualKeyWidget,
  addVirtualControlWidget,
  formatVirtualControlActionSummary,
  formatVirtualControlKeySpec,
  parseVirtualControlKeyExpression,
  parseVirtualControlKeyFromKeyboardEvent,
  removeVirtualControlWidget,
  resolveVirtualControlModifier,
  updateCustomVirtualKeyWidget,
  type VirtualControlKeyCatalogCategory,
  type VirtualControlKeySpec,
  type VirtualControlWidget,
  type VirtualControlsState,
} from '@zterm/shared';
import { readStoredRemoteWindowShortcutActions } from '../../hooks/useRemoteWindowShortcutStorage';
import type { RemoteWindowShortcutAction } from '../../lib/remote-window-shortcut-actions';

export interface RemoteWindowVirtualControlPickerModalProps {
  state: VirtualControlsState;
  editingWidget: VirtualControlWidget | null;
  onUpdateState: (next: VirtualControlsState) => void;
  onClose: () => void;
}

type BuilderMode = 'key' | 'macro' | 'text';

const PICKER_CATEGORIES: ReadonlyArray<{
  category: 'mouse' | 'dpad' | 'key';
  title: string;
}> = Object.freeze([
  { category: 'mouse', title: '鼠标与滚轮' },
  { category: 'dpad', title: '方向轮盘' },
  { category: 'key', title: '内置按键与快捷组合' },
]);

const MODIFIER_OPTIONS: ReadonlyArray<{
  flag: 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey';
  testId: string;
  label: string;
}> = Object.freeze([
  { flag: 'ctrlKey', testId: 'virtual-custom-mod-ctrl', label: 'Ctrl' },
  { flag: 'altKey', testId: 'virtual-custom-mod-alt', label: 'Alt' },
  { flag: 'shiftKey', testId: 'virtual-custom-mod-shift', label: 'Shift' },
  { flag: 'metaKey', testId: 'virtual-custom-mod-meta', label: 'Win/⌘' },
]);

function combineKeyWithModifiers(
  baseSpec: VirtualControlKeySpec | null,
  mods: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean },
): VirtualControlKeySpec | null {
return (!baseSpec) ? (() => { return null; })() : (resolveVirtualControlModifier(baseSpec)) ? (() => {
    return { ...baseSpec };
  })() : (() => {
return {
    key: baseSpec.key,
    code: baseSpec.code,
    ...(mods.ctrlKey ? { ctrlKey: true } : {}),
    ...(mods.altKey ? { altKey: true } : {}),
    ...(mods.shiftKey ? { shiftKey: true } : {}),
    ...(mods.metaKey ? { metaKey: true } : {}),
  };
})();
}

export function RemoteWindowVirtualControlPickerModal({
  state,
  editingWidget,
  onUpdateState,
  onClose,
}: RemoteWindowVirtualControlPickerModalProps) {
  const [builderMode, setBuilderMode] = useState<BuilderMode>('key');
  const [activeCategory, setActiveCategory] = useState<VirtualControlKeyCatalogCategory>('common');
  const [customLabel, setCustomLabel] = useState('Ctrl+S');
  const [labelTouched, setLabelTouched] = useState(false);
  const [keyExpr, setKeyExpr] = useState('S');
  const [baseSpec, setBaseSpec] = useState<VirtualControlKeySpec | null>({ key: 's', code: 'KeyS' });
  const [mods, setMods] = useState({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
  const [macroSteps, setMacroSteps] = useState<VirtualControlKeySpec[]>([]);
  const [textBody, setTextBody] = useState('');
  const [textAutoEnter, setTextAutoEnter] = useState(true);
  const [presetQuery, setPresetQuery] = useState('');

  const savedShortcuts = useMemo(() => readStoredRemoteWindowShortcutActions(), []);

  useEffect(() => {
return (!editingWidget) ? (() => {
      setBuilderMode('key');
      setCustomLabel('Ctrl+S');
      setLabelTouched(false);
      setKeyExpr('S');
      setBaseSpec({ key: 's', code: 'KeyS' });
      setMods({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
      setMacroSteps([]);
      setTextBody('');
      setTextAutoEnter(true);
      return;
    })() : (() => {
setCustomLabel(editingWidget.label);
setLabelTouched(true);
return (editingWidget.textSequence) ? (() => {
      setBuilderMode('text');
      const hasEnter = editingWidget.textSequence.endsWith('\r');
      setTextBody(hasEnter ? editingWidget.textSequence.slice(0, -1) : editingWidget.textSequence);
      setTextAutoEnter(hasEnter);
      return;
    })() : (editingWidget.keySequence && editingWidget.keySequence.length > 0) ? (() => {
      setBuilderMode('macro');
      setMacroSteps(editingWidget.keySequence.map((step) => ({ ...step })));
      const last = editingWidget.keySequence[editingWidget.keySequence.length - 1]!;
      setBaseSpec({ key: last.key, code: last.code });
      setMods({
        ctrlKey: Boolean(last.ctrlKey),
        altKey: Boolean(last.altKey),
        shiftKey: Boolean(last.shiftKey),
        metaKey: Boolean(last.metaKey),
      });
      setKeyExpr(formatVirtualControlKeySpec({ key: last.key, code: last.code }));
      return;
    })() : (() => {
setBuilderMode('key');
const spec = editingWidget.keySpec ?? { key: 's', code: 'KeyS' };
setBaseSpec({ key: spec.key, code: spec.code });
setMods({
      ctrlKey: Boolean(spec.ctrlKey),
      altKey: Boolean(spec.altKey),
      shiftKey: Boolean(spec.shiftKey),
      metaKey: Boolean(spec.metaKey),
    });
setKeyExpr(formatVirtualControlKeySpec({ key: spec.key, code: spec.code }));
})();
})();
}, [editingWidget]);

  const effectiveSingleSpec = useMemo(
    () => combineKeyWithModifiers(baseSpec, mods),
    [baseSpec, mods],
  );

  useEffect(() => {
return (labelTouched) ? (() => { return; })() : (() => {
((builderMode === 'key' && effectiveSingleSpec) ? (() => {
      setCustomLabel(formatVirtualControlKeySpec(effectiveSingleSpec));
    })() : (() => { ((builderMode === 'macro' && macroSteps.length > 0) ? (() => {
      setCustomLabel(macroSteps.map((step) => formatVirtualControlKeySpec(step)).join('→').slice(0, 16));
    })() : (() => { ((builderMode === 'text' && textBody.trim()) ? (() => {
      setCustomLabel(textBody.trim().slice(0, 16));
    })() : undefined); })()); })());
})();
}, [builderMode, effectiveSingleSpec, labelTouched, macroSteps, textBody]);

  const filteredCategoryKeys = useMemo(
    () => VIRTUAL_CONTROL_FULL_KEY_CATALOG.filter((entry) => entry.category === activeCategory),
    [activeCategory],
  );

  const normalizedQuery = presetQuery.trim().toLowerCase();

  const applyParsedSpec = (spec: VirtualControlKeySpec, syncModifiers: boolean, displayExpr?: string) => {
const standaloneMod = resolveVirtualControlModifier(spec);
return (standaloneMod) ? (() => {
      setBaseSpec({ ...spec });
      setMods({
        ctrlKey: standaloneMod === 'ctrl',
        altKey: standaloneMod === 'alt',
        shiftKey: standaloneMod === 'shift',
        metaKey: standaloneMod === 'meta',
      });
      ((displayExpr !== undefined) ? (() => { setKeyExpr(displayExpr); })() : undefined);
      return;
    })() : (() => {
setBaseSpec({ key: spec.key, code: spec.code });
((syncModifiers) ? (() => {
      setMods({
        ctrlKey: Boolean(spec.ctrlKey),
        altKey: Boolean(spec.altKey),
        shiftKey: Boolean(spec.shiftKey),
        metaKey: Boolean(spec.metaKey),
      });
    })() : undefined);
((displayExpr !== undefined) ? (() => {
      setKeyExpr(displayExpr);
    })() : undefined);
})();
};

  const handleKeyExpressionInput = (raw: string) => {
setKeyExpr(raw);
const parsed = parseVirtualControlKeyExpression(raw);
return (!parsed) ? (() => {
      setBaseSpec(null);
      return;
    })() : (() => {
const hasExplicitChord = raw.includes('+') || /\s+\S/.test(raw.trim());
const hasShiftedChar = Boolean(parsed.shiftKey) && !hasExplicitChord;
applyParsedSpec(parsed, hasExplicitChord || hasShiftedChar);
})();
};

  const handleCaptureKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
const hasAnyMod = event.ctrlKey || event.altKey || event.metaKey;
const isSpecialNonPrintable = event.key.length > 1 && event.key !== 'Process' && event.key !== 'Unidentified';
return (!hasAnyMod && !isSpecialNonPrintable) ? (() => {
      return;
    })() : (() => {
const captured = parseVirtualControlKeyFromKeyboardEvent({
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
    });
return (!captured) ? (() => { return; })() : (() => {
event.preventDefault();
event.stopPropagation();
applyParsedSpec(captured, true, formatVirtualControlKeySpec(captured));
})();
})();
};

  const handleSaveCustomWidget = () => {
let nextState: VirtualControlsState | null = null;
for (const __policyCond2 of [(builderMode === 'key')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      for (let __policyOnce5 = (!effectiveSingleSpec) ? 1 : 0; __policyOnce5-- > 0;) { return; }
      const liveSingleSpec = effectiveSingleSpec!;
      const patch = { label: customLabel, keySpec: liveSingleSpec };
      nextState = editingWidget
        ? updateCustomVirtualKeyWidget(state, editingWidget.id, patch)
        : addCustomVirtualKeyWidget(state, patch);
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond2 of [(builderMode === 'macro')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      const steps = macroSteps.length > 0 ? macroSteps : (effectiveSingleSpec ? [effectiveSingleSpec] : []);
      for (let __policyOnce6 = (steps.length === 0) ? 1 : 0; __policyOnce6-- > 0;) { return; }
      const patch = { label: customLabel, keySequence: steps };
      nextState = editingWidget
        ? updateCustomVirtualKeyWidget(state, editingWidget.id, patch)
        : addCustomVirtualKeyWidget(state, patch);
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
      const raw = textBody;
      for (let __policyOnce7 = (!raw) ? 1 : 0; __policyOnce7-- > 0;) { return; }
      const seq = textAutoEnter && !raw.endsWith('\r') && !raw.endsWith('\n') ? `${raw}\r` : raw;
      const patch = { label: customLabel, textSequence: seq };
      nextState = editingWidget
        ? updateCustomVirtualKeyWidget(state, editingWidget.id, patch)
        : addCustomVirtualKeyWidget(state, patch);
    } } } }
return (!nextState) ? (() => { return; })() : (() => {
onUpdateState(nextState);
((editingWidget) ? (() => {
      onClose();
    })() : undefined);
})();
};

  const pinSavedShortcut = (action: RemoteWindowShortcutAction) => {
const patch = action.keyInput
      ? {
          label: action.label,
          keySpec: {
            key: action.keyInput.key,
            code: action.keyInput.code,
            ...(action.keyInput.ctrlKey ? { ctrlKey: true } : {}),
            ...(action.keyInput.altKey ? { altKey: true } : {}),
            ...(action.keyInput.shiftKey ? { shiftKey: true } : {}),
            ...(action.keyInput.metaKey ? { metaKey: true } : {}),
          },
        }
      : action.sequence
        ? { label: action.label, textSequence: action.sequence }
        : null;
return (!patch) ? (() => { return; })() : (() => {
onUpdateState(addCustomVirtualKeyWidget(state, patch));
})();
};

  const canSaveCustom =
    builderMode === 'key'
      ? Boolean(effectiveSingleSpec)
      : builderMode === 'macro'
        ? macroSteps.length > 0 || Boolean(effectiveSingleSpec)
        : textBody.length > 0;

  return (
    <div
      data-testid="virtual-controls-picker"
      onPointerDown={(event) => event.stopPropagation()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 440,
        background: 'rgba(6, 10, 18, 0.56)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 12,
        pointerEvents: 'auto',
      }}
      onClick={(e) => {
        ((e.target === e.currentTarget) ? (() => { onClose(); })() : undefined);
      }}
    >
      <div
        style={{
          width: 'min(480px, 100%)',
          maxHeight: '84dvh',
          overflowY: 'auto',
          borderRadius: 16,
          padding: 14,
          background: 'var(--zterm-panel-bg, #151c28)',
          border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.16))',
          color: 'var(--zterm-panel-text, #f1f5f9)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong style={{ fontSize: 14 }}>
            {editingWidget ? `编辑浮钮 · ${editingWidget.label}` : '添加虚拟键鼠与任意浮钮'}
          </strong>
          <button type="button" onClick={onClose} style={pillBtnStyle}>关闭</button>
        </div>

        {/* Universal Custom Button Builder */}
        <div
          style={{
            padding: 10,
            borderRadius: 12,
            border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.14))',
            background: 'color-mix(in srgb, currentColor 4%, transparent)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, fontWeight: 700 }}>自定义任意浮钮</span>
            <div style={{ display: 'flex', gap: 4 }}>
              {(
                [
                  { id: 'key', testId: 'virtual-builder-mode-key', label: '按键/组合' },
                  { id: 'macro', testId: 'virtual-builder-mode-macro', label: '多步宏' },
                  { id: 'text', testId: 'virtual-builder-mode-text', label: '文本/指令' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={item.testId}
                  onClick={() => setBuilderMode(item.id)}
                  style={builderMode === item.id ? pillBtnAccentStyle : pillBtnStyle}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="text"
              aria-label="自定义按键名称"
              data-testid="virtual-custom-label-input"
              value={customLabel}
              onChange={(e) => {
                setLabelTouched(true);
                setCustomLabel(e.currentTarget.value);
              }}
              placeholder="浮钮显示名称（可选）"
              style={{ ...inputStyle, flex: '1 1 120px', minWidth: 100 }}
            />
            {builderMode !== 'text' && (
              <input
                type="text"
                aria-label="按键公式或实体键捕获"
                data-testid="virtual-custom-key-input"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                value={keyExpr}
                onKeyDown={handleCaptureKeyDown}
                onChange={(e) => handleKeyExpressionInput(e.currentTarget.value)}
                placeholder="输入如 Ctrl+Shift+P / F2 / /"
                style={{ ...inputStyle, flex: '1 1 150px', minWidth: 120 }}
              />
            )}
          </div>

          {builderMode !== 'text' ? (
            <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {MODIFIER_OPTIONS.map((mod) => {
                  const active = mods[mod.flag];
                  const disabled = Boolean(baseSpec && resolveVirtualControlModifier(baseSpec));
                  return (
                    <button
                      key={mod.flag}
                      type="button"
                      data-testid={mod.testId}
                      aria-pressed={active}
                      disabled={disabled}
                      onClick={() => setMods((prev) => ({ ...prev, [mod.flag]: !prev[mod.flag] }))}
                      style={{
                        ...(active ? pillBtnAccentStyle : pillBtnStyle),
                        opacity: disabled ? 0.45 : 1,
                      }}
                    >
                      {mod.label}
                    </button>
                  );
                })}
                {builderMode === 'macro' && (
                  <button
                    type="button"
                    data-testid="virtual-macro-append-step"
                    disabled={!effectiveSingleSpec || macroSteps.length >= 12}
                    onClick={() => {
return (!effectiveSingleSpec) ? (() => { return; })() : (() => {
setMacroSteps((prev) => [...prev.slice(0, 11), effectiveSingleSpec]);
})();
}}
                    style={pillBtnAccentStyle}
                  >
                    + 追加步骤
                  </button>
                )}
              </div>

              {builderMode === 'macro' && (
                <div
                  data-testid="virtual-macro-steps"
                  style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center', minHeight: 24 }}
                >
                  {macroSteps.length === 0 ? (
                    <span style={{ fontSize: 11, opacity: 0.7 }}>先选一个键，再点“+ 追加步骤”依次录入宏序列</span>
                  ) : (
                    <>
                      {macroSteps.map((step, idx) => (
                        <button
                          key={`${step.code}-${idx}`}
                          type="button"
                          onClick={() => setMacroSteps((prev) => prev.filter((_, i) => i !== idx))}
                          style={pillBtnStyle}
                          title="点击删除此步骤"
                        >
                          {`${idx + 1}. ${formatVirtualControlKeySpec(step)} ×`}
                        </button>
                      ))}
                      <button type="button" onClick={() => setMacroSteps([])} style={pillBtnStyle}>清空</button>
                    </>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {VIRTUAL_CONTROL_KEY_CATEGORY_TABS.map((tab) => (
                  <button
                    key={tab.category}
                    type="button"
                    data-testid={`virtual-key-cat-${tab.category}`}
                    onClick={() => setActiveCategory(tab.category)}
                    style={activeCategory === tab.category ? pillBtnAccentStyle : pillBtnStyle}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', maxHeight: 132, overflowY: 'auto' }}>
                {filteredCategoryKeys.map((entry) => {
                  const selected =
                    baseSpec?.code === entry.spec.code
                    && baseSpec?.key === entry.spec.key;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      data-testid={`virtual-key-choice-${entry.id}`}
                      onClick={() => {
                        const mod = resolveVirtualControlModifier(entry.spec);
                        applyParsedSpec(entry.spec, Boolean(mod), entry.label);
                      }}
                      style={{
                        minWidth: 32,
                        padding: '4px 8px',
                        borderRadius: 8,
                        border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.2))',
                        background: selected ? 'var(--zterm-settings-accent, #60a5fa)' : 'transparent',
                        color: selected ? 'var(--zterm-settings-accent-text, #0f172a)' : 'inherit',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {entry.label}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                aria-label="发送的文本或指令"
                data-testid="virtual-custom-text-input"
                rows={2}
                value={textBody}
                onChange={(e) => setTextBody(e.currentTarget.value)}
                placeholder="输入任意命令、提示词或文本，例如：继续执行 或 /compact"
                style={{ ...inputStyle, width: '100%', boxSizing: 'border-box', resize: 'vertical' }}
              />
              <label style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="checkbox"
                  data-testid="virtual-custom-text-enter"
                  checked={textAutoEnter}
                  onChange={(e) => setTextAutoEnter(e.currentTarget.checked)}
                />
                发送后自动回车 (Enter)
              </label>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 11, opacity: 0.78 }}>
              预览：
              {builderMode === 'key'
                ? (effectiveSingleSpec ? formatVirtualControlKeySpec(effectiveSingleSpec) : '请输入有效键位')
                : builderMode === 'macro'
                  ? formatVirtualControlActionSummary({ keySequence: macroSteps.length ? macroSteps : (effectiveSingleSpec ? [effectiveSingleSpec] : []) })
                  : formatVirtualControlActionSummary({
                      textSequence: textAutoEnter && textBody && !textBody.endsWith('\r') ? `${textBody}\r` : textBody,
                    }) || '请输入文本'}
            </span>
            <button
              type="button"
              data-testid="virtual-custom-key-add"
              disabled={!canSaveCustom}
              onClick={handleSaveCustomWidget}
              style={{ ...pillBtnAccentStyle, opacity: canSaveCustom ? 1 : 0.45 }}
            >
              {editingWidget ? '保存修改' : '+ 添加浮钮'}
            </button>
          </div>
        </div>

        {/* One-tap pin from user's saved shortcuts */}
        {savedShortcuts.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 11, opacity: 0.72 }}>我的快捷键一键转为浮钮</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {savedShortcuts.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  data-testid={`virtual-shortcut-pin-${action.id}`}
                  onClick={() => pinSavedShortcut(action)}
                  style={pillBtnStyle}
                  title={`添加浮钮：${action.label}`}
                >
                  {`+ ${action.label}`}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Built-in Mouse / D-Pad / Preset Keys */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 11, opacity: 0.72 }}>内置组件与预设</span>
          <input
            type="text"
            aria-label="筛选内置预设"
            data-testid="virtual-preset-filter"
            value={presetQuery}
            onChange={(e) => setPresetQuery(e.currentTarget.value)}
            placeholder="搜索预设..."
            style={{ ...inputStyle, width: 130, padding: '3px 8px' }}
          />
        </div>

        {PICKER_CATEGORIES.map((group) => {
const rows = VIRTUAL_CONTROL_PRESET_TABLE.filter((preset) => {
return (preset.category !== group.category) ? (() => { return false; })() : (!normalizedQuery) ? (() => { return true; })() : (() => {
return (
              preset.label.toLowerCase().includes(normalizedQuery)
              || preset.description.toLowerCase().includes(normalizedQuery)
              || preset.presetId.toLowerCase().includes(normalizedQuery)
            );
})();
});
return (rows.length === 0) ? (() => { return null; })() : (() => {
return (
            <div key={group.category} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 11, opacity: 0.68 }}>{group.title}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {rows.map((preset) => {
                  const added = state.widgets.some((w) => w.id === preset.presetId);
                  return (
                    <button
                      key={preset.presetId}
                      type="button"
                      data-testid={`virtual-preset-${preset.presetId}`}
                      onClick={() => {
                        onUpdateState(
                          added
                            ? removeVirtualControlWidget(state, preset.presetId)
                            : addVirtualControlWidget(state, preset.presetId),
                        );
                      }}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 10,
                        border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.2))',
                        background: added ? 'var(--zterm-settings-accent, #60a5fa)' : 'transparent',
                        color: added ? 'var(--zterm-settings-accent-text, #0f172a)' : 'inherit',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                      title={preset.description}
                    >
                      {added ? `✓ ${preset.label}` : `+ ${preset.label}`}
                    </button>
                  );
                })}
              </div>
            </div>
          );
})();
})}
      </div>
    </div>
  );
}

const inputStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 8,
  border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.22))',
  background: 'transparent',
  color: 'inherit',
  fontSize: 12,
};

const pillBtnStyle: CSSProperties = {
  padding: '4px 10px',
  borderRadius: 999,
  border: '1px solid color-mix(in srgb, currentColor 24%, transparent)',
  background: 'transparent',
  color: 'inherit',
  fontSize: 12,
  cursor: 'pointer',
};

const pillBtnAccentStyle: CSSProperties = {
  padding: '4px 10px',
  borderRadius: 999,
  border: 'none',
  background: 'var(--zterm-settings-accent, #60a5fa)',
  color: 'var(--zterm-settings-accent-text, #0f172a)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};
