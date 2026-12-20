import type { CSSProperties, RefObject } from 'react';
import { RemoteWindowIcon } from './remote-window-icons';
import {
  PC_KEYBOARD_LAYOUT_TABLE,
  PC_VIEWS,
  buildPcShortcutCards,
  resolvePcModifierLabel,
  stepPcKeyboardView,
  type PcKeyboardKeySpec,
  type PcKeyboardModifiers,
  type PcKeyboardView,
} from './remote-window-bottom-docks-policy';

export interface RemoteWindowPcKeyboardProps {
  panelRef: RefObject<HTMLDivElement | null>;
  view: PcKeyboardView;
  onViewChange: (next: PcKeyboardView | ((cur: PcKeyboardView) => PcKeyboardView)) => void;
  isMacHost: boolean;
  comboMode: boolean;
  onToggleComboMode: () => void;
  mods: { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean };
  onToggleMod: (mod: 'ctrl' | 'shift' | 'alt' | 'meta') => void;
  onDispatchKey: (key: string, code: string, explicitMods?: PcKeyboardModifiers) => void;
  onSwitchToTextInput: () => void;
  onClose: () => void;
  swipeRef: RefObject<{ startX: number; startY: number; handled: boolean } | null>;
  swipeConsumedAtRef: RefObject<number>;
}

const VIEW_TABS: readonly [PcKeyboardView, string][] = [
  ['shortcuts', '快捷键'],
  ['main', '主键盘'],
  ['fn', '功能与导航'],
];

const ROW_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'stretch',
  width: '100%',
  gap: 4,
  minWidth: 0,
};

function keyButtonStyle(weight = 1): CSSProperties {
  return {
    flexGrow: weight,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    height: 40,
    borderRadius: 7,
    fontSize: 13,
    fontWeight: 500,
    padding: '0 2px',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    userSelect: 'none',
    touchAction: 'manipulation',
    whiteSpace: 'nowrap',
  };
}

export function RemoteWindowPcKeyboard({
  panelRef,
  view,
  onViewChange,
  isMacHost,
  comboMode,
  onToggleComboMode,
  mods,
  onToggleMod,
  onDispatchKey,
  onSwitchToTextInput,
  onClose,
  swipeRef,
  swipeConsumedAtRef,
}: RemoteWindowPcKeyboardProps) {
  const shortcutCards = buildPcShortcutCards(isMacHost);
  const {
    mainTopRow,
    mainQRow,
    mainARow,
    mainZRow,
    mainBottomRow,
    fnRows,
    fnUtilityQuad,
    fnArrowCluster,
  } = PC_KEYBOARD_LAYOUT_TABLE;

  const beginSwipe = (clientX: number, clientY: number) => {
    swipeRef.current = { startX: clientX, startY: clientY, handled: false };
  };

  const moveSwipe = (clientX: number, clientY: number) => {
    const swipe = swipeRef.current;
    if (!swipe || swipe.handled) return;
    const dx = clientX - swipe.startX;
    const dy = clientY - swipe.startY;
    if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.15) {
      swipe.handled = true;
      swipeConsumedAtRef.current = Date.now();
      onViewChange((cur) => stepPcKeyboardView(cur, dx < 0 ? 1 : -1));
    }
  };

  const clearSwipe = () => {
    swipeRef.current = null;
  };

  const renderKey = (spec: PcKeyboardKeySpec, extraStyle?: CSSProperties) => {
    const shifted = Boolean(mods.shift);
    const displayText =
      shifted && spec.shiftLabel
        ? spec.shiftLabel
        : spec.label;
    const dispatchKey = spec.isLetter
      ? (shifted ? spec.key.toUpperCase() : spec.key.toLowerCase())
      : (shifted && spec.shiftLabel ? spec.shiftLabel : spec.key);
    const hasIcon = Boolean(spec.iconName);
    const showText = !hasIcon || Boolean(spec.showLabelWithIcon);

    return (
      <button
        key={`${spec.code}-${spec.label}`}
        type="button"
        aria-label={spec.ariaLabel ?? displayText}
        onClick={() => onDispatchKey(dispatchKey, spec.code)}
        style={{
          ...keyButtonStyle(spec.weight ?? 1),
          ...(extraStyle ?? {}),
        }}
      >
        {spec.iconName ? <RemoteWindowIcon name={spec.iconName} size={15} /> : null}
        {showText ? <span style={{ fontSize: displayText.length >= 5 ? 11 : 13 }}>{displayText}</span> : null}
      </button>
    );
  };

  const renderModifierStrip = () => (
    <div style={ROW_STYLE} data-testid="remote-window-pc-keyboard-modifiers">
      <button
        type="button"
        onClick={onToggleComboMode}
        aria-pressed={comboMode}
        style={keyButtonStyle(1.6)}
      >
        <RemoteWindowIcon name={comboMode ? 'kbd-combo-active' : 'kbd-combo'} size={14} />
        <span style={{ fontSize: 12 }}>组合键</span>
      </button>
      <button
        type="button"
        aria-label="Esc"
        onClick={() => onDispatchKey('Escape', 'Escape')}
        style={keyButtonStyle(1.0)}
      >
        <span style={{ fontSize: 12 }}>Esc</span>
      </button>
      <button
        type="button"
        aria-label="Tab"
        onClick={() => onDispatchKey('Tab', 'Tab')}
        style={keyButtonStyle(1.0)}
      >
        <RemoteWindowIcon name="kbd-tab" size={14} />
      </button>
      {(['ctrl', 'shift', 'alt', 'meta'] as const).map((mod) => {
        const iconName =
          mod === 'shift' ? 'kbd-shift'
            : mod === 'meta' ? (isMacHost ? 'kbd-cmd' : 'kbd-win')
              : mod === 'alt' ? 'kbd-alt'
                : undefined;
        const label = resolvePcModifierLabel(mod, isMacHost);
        return (
          <button
            key={mod}
            type="button"
            aria-label={mod === 'meta' ? (isMacHost ? 'Command' : 'Win') : label}
            onClick={() => onToggleMod(mod)}
            aria-pressed={mods[mod]}
            style={keyButtonStyle(mod === 'shift' ? 1.15 : 1.0)}
          >
            {iconName ? <RemoteWindowIcon name={iconName} size={14} /> : null}
            {!iconName || mod === 'shift' ? <span style={{ fontSize: 12 }}>{label}</span> : null}
          </button>
        );
      })}
    </div>
  );

  return (
    <div
      ref={panelRef}
      className="stream-keyboard"
      data-no-drag="true"
      data-testid="remote-window-pc-keyboard-panel"
      data-pc-keyboard-view={view}
      onPointerDown={(e) => {
        e.stopPropagation();
        beginSwipe(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => moveSwipe(e.clientX, e.clientY)}
      onPointerUp={clearSwipe}
      onPointerCancel={clearSwipe}
      onTouchStart={(e) => {
        e.stopPropagation();
        if (e.touches.length === 1) beginSwipe(e.touches[0]!.clientX, e.touches[0]!.clientY);
      }}
      onTouchMove={(e) => {
        if (e.touches.length === 1) moveSwipe(e.touches[0]!.clientX, e.touches[0]!.clientY);
      }}
      onTouchEnd={clearSwipe}
      onTouchCancel={clearSwipe}
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        width: '100%',
        boxSizing: 'border-box',
        zIndex: 120,
        background: 'var(--zterm-panel-bg)',
        borderTop: '1px solid color-mix(in srgb, var(--zterm-panel-border) 50%, transparent)',
        padding: '8px 6px calc(8px + env(safe-area-inset-bottom, 0px))',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        color: 'var(--zterm-panel-text)',
        touchAction: 'pan-y',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          width: '100%',
          paddingBottom: 4,
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingLeft: 4, minWidth: 0 }}>
          {VIEW_TABS.map(([viewKey, label]) => {
            const active = view === viewKey;
            return (
              <button
                key={viewKey}
                aria-pressed={active}
                type="button"
                onClick={() => onViewChange(viewKey)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  borderBottom: active ? '2px solid currentColor' : '2px solid transparent',
                  color: active ? 'var(--zterm-panel-text)' : 'var(--zterm-panel-muted)',
                  fontSize: 13,
                  fontWeight: active ? 650 : 500,
                  padding: '4px 2px',
                  borderRadius: 0,
                  whiteSpace: 'nowrap',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            data-testid="remote-window-pc-keyboard-to-input"
            aria-label="切换文本输入"
            onClick={onSwitchToTextInput}
            style={{
              height: 30,
              padding: '0 8px',
              borderRadius: 8,
              border: 'none',
              fontSize: 12,
              fontWeight: 500,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <RemoteWindowIcon name="input-compose" size={14} />
            <span>文本输入</span>
          </button>
          <button
            type="button"
            aria-label="关闭电脑键盘"
            onClick={onClose}
            style={{
              width: 32,
              height: 30,
              borderRadius: 8,
              border: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <RemoteWindowIcon name="close" size={16} />
          </button>
        </div>
      </div>

      {view === 'shortcuts' ? (
        <div
          data-testid="remote-window-pc-keyboard-shortcuts"
          style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, width: '100%' }}
        >
          {shortcutCards.map((card) => (
            <button
              key={`${card.top}-${card.bottom}`}
              type="button"
              onClick={() => onDispatchKey(card.key, card.code, card.mods)}
              style={{
                height: 52,
                borderRadius: 8,
                padding: '4px 4px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 2,
                minWidth: 0,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}>
                <RemoteWindowIcon name={card.iconName} size={13} />
                <span>{card.bottom}</span>
              </span>
              <span style={{ fontSize: 10, color: 'var(--zterm-panel-muted)', whiteSpace: 'nowrap' }}>{card.top}</span>
            </button>
          ))}
        </div>
      ) : view === 'main' ? (
        <>
          {renderModifierStrip()}
          <div style={ROW_STYLE} data-testid="remote-window-pc-keyboard-row-symbols">
            {mainTopRow.map((k) => renderKey(k))}
          </div>
          <div style={ROW_STYLE} data-testid="remote-window-pc-keyboard-row-q">
            {mainQRow.map((k) => renderKey(k))}
          </div>
          <div style={ROW_STYLE} data-testid="remote-window-pc-keyboard-row-a">
            {mainARow.map((k) => renderKey(k))}
          </div>
          <div style={ROW_STYLE} data-testid="remote-window-pc-keyboard-row-z">
            {mainZRow.map((k) => renderKey(k))}
          </div>
          <div style={ROW_STYLE} data-testid="remote-window-pc-keyboard-row-bottom">
            {mainBottomRow.map((k) => renderKey(k))}
          </div>
        </>
      ) : (
        <>
          {renderModifierStrip()}
          {fnRows.map((row, idx) => (
            <div key={idx} style={ROW_STYLE} data-testid={`remote-window-pc-keyboard-fn-row-${idx}`}>
              {row.map((k) => renderKey(k))}
            </div>
          ))}
          <div
            data-testid="remote-window-pc-keyboard-fn-nav"
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)',
              gap: 8,
              width: '100%',
              alignItems: 'stretch',
            }}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4 }}>
              {fnUtilityQuad.map((k) => renderKey(k, { flex: 'none', width: '100%' }))}
            </div>
            <div
              data-testid="remote-window-pc-keyboard-arrow-cluster"
              style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }}
            >
              <span aria-hidden="true" />
              {renderKey(fnArrowCluster[0]!, { flex: 'none', width: '100%' })}
              <span aria-hidden="true" />
              {renderKey(fnArrowCluster[1]!, { flex: 'none', width: '100%' })}
              {renderKey(fnArrowCluster[2]!, { flex: 'none', width: '100%' })}
              {renderKey(fnArrowCluster[3]!, { flex: 'none', width: '100%' })}
            </div>
          </div>
        </>
      )}

      <div style={{ display: 'flex', justifyContent: 'center', gap: 6, paddingTop: 2 }}>
        {PC_VIEWS.map((viewKey) => (
          <span
            key={viewKey}
            style={{
              width: view === viewKey ? 20 : 8,
              height: 3,
              borderRadius: 999,
              background: view === viewKey ? 'var(--zterm-panel-text)' : 'color-mix(in srgb, var(--zterm-panel-muted) 45%, transparent)',
              transition: 'width 160ms ease',
            }}
          />
        ))}
      </div>
    </div>
  );
}
