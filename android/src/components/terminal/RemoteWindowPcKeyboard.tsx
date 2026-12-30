import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { findShortcutByKeySpec, isShortcutInQuickPanel } from '@zterm/shared';
import type { RemoteWindowShortcutAction } from '../../lib/remote-window-shortcut-actions';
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
  type PcShortcutCard,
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
  wideScreen?: boolean;
  floating?: boolean;
  onToggleFloating?: () => void;
  floatingPosition?: { left: number; top: number };
  onFloatingPositionChange?: (next: { left: number; top: number }) => void;
  viewportWidth?: number;
  viewportHeight?: number;
  storedShortcuts?: RemoteWindowShortcutAction[];
  onTogglePinToPanel?: (card: PcShortcutCard) => void;
  onDispatchCustomShortcut?: (action: RemoteWindowShortcutAction) => void;
  onOpenShortcutManager?: () => void;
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
  wideScreen = false,
  floating = false,
  onToggleFloating,
  floatingPosition,
  onFloatingPositionChange,
  viewportWidth = 1024,
  viewportHeight = 768,
  storedShortcuts = [],
  onTogglePinToPanel,
  onDispatchCustomShortcut,
  onOpenShortcutManager,
}: RemoteWindowPcKeyboardProps) {
  const [pressedKeyId, setPressedKeyId] = useState<string | null>(null);
  const [pickMode, setPickMode] = useState(false);
  const releaseTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    panelWidth: number;
    panelHeight: number;
  } | null>(null);

  useEffect(() => () => {
        if ((releaseTimerRef.current !== null)) {
      window.clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
  }, []);

  const beginKeyPress = (id: string) => {
        if ((releaseTimerRef.current !== null)) {
      window.clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    setPressedKeyId(id);
  };

  const endKeyPress = (id: string, delayMs = 110) => {
        if ((releaseTimerRef.current !== null)) window.clearTimeout(releaseTimerRef.current);
    releaseTimerRef.current = window.setTimeout(() => {
      releaseTimerRef.current = null;
      setPressedKeyId((cur) => (cur === id ? null : cur));
    }, delayMs);
  };

  const keyPressHandlers = (id: string) => ({
    onPointerDown: () => beginKeyPress(id),
    onPointerUp: () => endKeyPress(id, 110),
    onPointerCancel: () => endKeyPress(id, 40),
    onPointerLeave: () => endKeyPress(id, 40),
    onTouchStart: () => beginKeyPress(id),
    onTouchEnd: () => endKeyPress(id, 110),
    onTouchCancel: () => endKeyPress(id, 40),
  });

  const isFloating = Boolean(wideScreen && floating);
  const floatingWidth = Math.min(560, Math.max(320, viewportWidth - 24));
  const resolvedFloatingPos = (() => {
    const measuredRect = panelRef.current?.getBoundingClientRect();
    const w = measuredRect?.width || floatingWidth;
    const h = measuredRect?.height || 340;
    const maxLeft = Math.max(8, viewportWidth - w - 8);
    const maxTop = Math.max(8, viewportHeight - h - 8);
    const rawLeft = floatingPosition?.left ?? Math.round((viewportWidth - w) / 2);
    const rawTop = floatingPosition?.top ?? Math.max(8, viewportHeight - h - 20);
    return {
      left: Math.min(maxLeft, Math.max(8, Math.round(rawLeft))),
      top: Math.min(maxTop, Math.max(8, Math.round(rawTop))),
    };
  })();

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
if ((!swipe || swipe.handled)) return undefined;
const dx = clientX - swipe.startX;
const dy = clientY - swipe.startY;
if ((Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.15)) {
  swipe.handled = true;
  swipeConsumedAtRef.current = Date.now();
  onViewChange((cur) => stepPcKeyboardView(cur, dx < 0 ? 1 : -1));
}
return undefined;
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
    const keyId = `${spec.code}-${spec.label}`;
    const isPressed = pressedKeyId === keyId;

    return (
      <button
        key={keyId}
        type="button"
        aria-label={spec.ariaLabel ?? displayText}
        data-pressed={isPressed ? 'true' : undefined}
        {...keyPressHandlers(keyId)}
        onClick={() => {
          beginKeyPress(keyId);
          endKeyPress(keyId, 110);
          onDispatchKey(dispatchKey, spec.code);
        }}
        style={{
          ...keyButtonStyle(spec.weight ?? 1),
          ...(extraStyle ?? {}),
        }}
      >
        {isPressed ? (
          <span className="stream-key-preview" data-testid="remote-window-pc-key-preview" aria-hidden="true">
            {spec.iconName ? <RemoteWindowIcon name={spec.iconName} size={18} /> : displayText}
          </span>
        ) : null}
        {spec.iconName ? <RemoteWindowIcon name={spec.iconName} size={15} /> : null}
        {showText ? <span style={{ fontSize: displayText.length >= 5 ? 11 : 13 }}>{displayText}</span> : null}
      </button>
    );
  };

  const renderModifierStrip = () => (
    <div style={ROW_STYLE} data-testid="remote-window-pc-keyboard-modifiers">
      <button
        type="button"
        onClick={() => {
          beginKeyPress('mod-combo');
          endKeyPress('mod-combo', 110);
          onToggleComboMode();
        }}
        {...keyPressHandlers('mod-combo')}
        data-pressed={pressedKeyId === 'mod-combo' ? 'true' : undefined}
        aria-pressed={comboMode}
        style={keyButtonStyle(1.6)}
      >
        <RemoteWindowIcon name={comboMode ? 'kbd-combo-active' : 'kbd-combo'} size={14} />
        <span style={{ fontSize: 12 }}>组合键</span>
      </button>
      <button
        type="button"
        aria-label="Esc"
        {...keyPressHandlers('mod-esc')}
        data-pressed={pressedKeyId === 'mod-esc' ? 'true' : undefined}
        onClick={() => {
          beginKeyPress('mod-esc');
          endKeyPress('mod-esc', 110);
          onDispatchKey('Escape', 'Escape');
        }}
        style={keyButtonStyle(1.0)}
      >
        <span style={{ fontSize: 12 }}>Esc</span>
      </button>
      <button
        type="button"
        aria-label="Tab"
        {...keyPressHandlers('mod-tab')}
        data-pressed={pressedKeyId === 'mod-tab' ? 'true' : undefined}
        onClick={() => {
          beginKeyPress('mod-tab');
          endKeyPress('mod-tab', 110);
          onDispatchKey('Tab', 'Tab');
        }}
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
        const modKeyId = `mod-${mod}`;
        return (
          <button
            key={mod}
            type="button"
            aria-label={mod === 'meta' ? (isMacHost ? 'Command' : 'Win') : label}
            {...keyPressHandlers(modKeyId)}
            data-pressed={pressedKeyId === modKeyId ? 'true' : undefined}
            onClick={() => {
              beginKeyPress(modKeyId);
              endKeyPress(modKeyId, 110);
              onToggleMod(mod);
            }}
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

  const beginDrag = (clientX: number, clientY: number) => {
if ((!isFloating)) return undefined;
const rect = panelRef.current?.getBoundingClientRect();
dragRef.current = {
      startX: clientX,
      startY: clientY,
      originLeft: resolvedFloatingPos.left,
      originTop: resolvedFloatingPos.top,
      panelWidth: rect?.width || floatingWidth,
      panelHeight: rect?.height || 340,
    };
return undefined;
};

  const moveDrag = (clientX: number, clientY: number) => {
const drag = dragRef.current;
if ((!drag)) return undefined;
const maxLeft = Math.max(8, viewportWidth - drag.panelWidth - 8);
const maxTop = Math.max(8, viewportHeight - drag.panelHeight - 8);
const nextLeft = Math.min(maxLeft, Math.max(8, Math.round(drag.originLeft + (clientX - drag.startX))));
const nextTop = Math.min(maxTop, Math.max(8, Math.round(drag.originTop + (clientY - drag.startY))));
onFloatingPositionChange?.({ left: nextLeft, top: nextTop });
return undefined;
};

  const endDrag = () => {
    dragRef.current = null;
  };

  return (
    <div
      ref={panelRef}
      className="stream-keyboard"
      data-no-drag="true"
      data-testid="remote-window-pc-keyboard-panel"
      data-pc-keyboard-view={view}
      data-pc-keyboard-floating={isFloating ? 'true' : undefined}
      onPointerDown={(e) => {
        e.stopPropagation();
                if ((!dragRef.current)) beginSwipe(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => {
if ((dragRef.current)) {
moveDrag(e.clientX, e.clientY);
return;
}
moveSwipe(e.clientX, e.clientY);
return undefined;
}}
      onPointerUp={() => {
        endDrag();
        clearSwipe();
      }}
      onPointerCancel={() => {
        endDrag();
        clearSwipe();
      }}
      onTouchStart={(e) => {
        e.stopPropagation();
                if ((!dragRef.current && e.touches.length === 1)) beginSwipe(e.touches[0]!.clientX, e.touches[0]!.clientY);
      }}
      onTouchMove={(e) => {
if ((dragRef.current && e.touches.length === 1)) {
moveDrag(e.touches[0]!.clientX, e.touches[0]!.clientY);
return;
}
if ((e.touches.length === 1)) moveSwipe(e.touches[0]!.clientX, e.touches[0]!.clientY);
return undefined;
}}
      onTouchEnd={() => {
        endDrag();
        clearSwipe();
      }}
      onTouchCancel={() => {
        endDrag();
        clearSwipe();
      }}
      style={{
        position: 'fixed',
        ...(isFloating
          ? {
              left: resolvedFloatingPos.left,
              top: resolvedFloatingPos.top,
              width: floatingWidth,
              borderRadius: 8,
              border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 70%, transparent)',
              padding: '8px 8px 10px',
            }
          : {
              left: 0,
              right: 0,
              bottom: 0,
              width: '100%',
              borderTop: '1px solid color-mix(in srgb, var(--zterm-panel-border) 50%, transparent)',
              padding: '8px 6px calc(8px + env(safe-area-inset-bottom, 0px))',
            }),
        boxSizing: 'border-box',
        zIndex: 120,
        pointerEvents: 'auto',
        background: 'var(--zterm-panel-bg)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        color: 'var(--zterm-panel-text)',
        touchAction: 'pan-y',
      }}
    >
      <div
        data-testid={isFloating ? 'remote-window-pc-keyboard-drag-handle' : undefined}
        onPointerDown={(e) => {
if ((!isFloating)) return undefined;
if (((e.target as HTMLElement)?.closest('button'))) return undefined;
e.stopPropagation();
beginDrag(e.clientX, e.clientY);
return undefined;
}}
        onTouchStart={(e) => {
if ((!isFloating || e.touches.length !== 1)) return undefined;
if (((e.target as HTMLElement)?.closest('button'))) return undefined;
e.stopPropagation();
beginDrag(e.touches[0]!.clientX, e.touches[0]!.clientY);
return undefined;
}}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          width: '100%',
          paddingBottom: 4,
          boxSizing: 'border-box',
          cursor: isFloating ? 'grab' : undefined,
          touchAction: isFloating ? 'none' : undefined,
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
          {wideScreen && onToggleFloating ? (
            <button
              type="button"
              data-testid="remote-window-pc-keyboard-float-toggle"
              aria-label={isFloating ? '停靠到底部' : '切换悬浮键盘'}
              aria-pressed={isFloating}
              onClick={onToggleFloating}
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
              <span>{isFloating ? '停靠' : '悬浮'}</span>
            </button>
          ) : null}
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
          style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--zterm-panel-muted)' }}>系统快捷键</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {onTogglePinToPanel ? (
                <button
                  type="button"
                  data-testid="remote-window-pc-keyboard-pick-mode"
                  aria-pressed={pickMode}
                  onClick={() => setPickMode((prev) => !prev)}
                  style={{
                    height: 30,
                    padding: '0 10px',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 600,
                    border: '1px solid var(--zterm-panel-border)',
                    background: pickMode ? 'var(--zterm-panel-active)' : 'transparent',
                    color: 'var(--zterm-panel-text)',
                  }}
                >
                  {pickMode ? '完成选入' : '选入面板'}
                </button>
              ) : null}
              {onOpenShortcutManager ? (
                <button
                  type="button"
                  data-testid="remote-window-pc-keyboard-manage-shortcuts"
                  onClick={onOpenShortcutManager}
                  style={{
                    height: 30,
                    padding: '0 10px',
                    borderRadius: 6,
                    fontSize: 12,
                    fontWeight: 600,
                    border: '1px solid var(--zterm-panel-border)',
                  }}
                >
                  管理 / + 自定义
                </button>
              ) : null}
            </div>
          </div>
          {pickMode ? (
            <div
              data-testid="remote-window-pc-keyboard-pick-hint"
              style={{
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid var(--zterm-panel-border)',
                background: 'var(--zterm-panel-surface)',
                color: 'var(--zterm-panel-text)',
                fontSize: 12,
                lineHeight: 1.4,
              }}
            >
              点击卡片加入或移出工具面板，不会发送到远端
            </div>
          ) : null}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, width: '100%' }}>
            {shortcutCards.map((card) => {
              const cardId = `shortcut-${card.top}-${card.bottom}`;
              const matched = findShortcutByKeySpec(storedShortcuts, {
                key: card.key,
                code: card.code,
                ctrlKey: card.mods.ctrl,
                shiftKey: card.mods.shift,
                altKey: card.mods.alt,
                metaKey: card.mods.meta,
              });
              const pinned = Boolean(matched && isShortcutInQuickPanel(matched));
              return (
                <div key={`${card.top}-${card.bottom}`} style={{ position: 'relative', minWidth: 0 }}>
                  <button
                    type="button"
                    {...(pickMode ? {} : keyPressHandlers(cardId))}
                    data-pressed={!pickMode && pressedKeyId === cardId ? 'true' : undefined}
                    onClick={() => {
                      if (pickMode && onTogglePinToPanel) {
                        onTogglePinToPanel(card);
                        return;
                      }
                      beginKeyPress(cardId);
                      endKeyPress(cardId, 110);
                      onDispatchKey(card.key, card.code, card.mods);
                    }}
                    style={{
                      width: '100%',
                      height: 58,
                      borderRadius: 8,
                      padding: pickMode ? '4px 4px 16px' : '4px 4px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 2,
                      minWidth: 0,
                      border: '1px solid var(--zterm-panel-border)',
                      background: pickMode && pinned ? 'var(--zterm-panel-active)' : undefined,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}>
                      <RemoteWindowIcon name={card.iconName} size={13} />
                      <span>{card.bottom}</span>
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--zterm-panel-muted)', whiteSpace: 'nowrap' }}>{card.top}</span>
                  </button>
                  {onTogglePinToPanel ? (
                    <button
                      type="button"
                      aria-label={`加入快捷面板 ${card.bottom}`}
                      aria-pressed={pinned}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                      }}
                      onTouchStart={(event) => {
                        event.stopPropagation();
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        onTogglePinToPanel(card);
                      }}
                      style={{
                        position: 'absolute',
                        bottom: 2,
                        right: 2,
                        minWidth: 28,
                        height: 24,
                        padding: '0 6px',
                        borderRadius: 6,
                        border: 'none',
                        background: pinned ? 'var(--zterm-panel-active)' : 'transparent',
                        color: pinned ? 'var(--zterm-panel-text)' : 'var(--zterm-panel-muted)',
                        fontSize: 12,
                        fontWeight: 600,
                        lineHeight: '24px',
                        cursor: 'pointer',
                      }}
                    >
                      {pinned ? '✓' : '+'}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
          {storedShortcuts.some((item) => !item.builtIn) ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--zterm-panel-muted)' }}>自定义快捷键</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {storedShortcuts.filter((item) => !item.builtIn).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`remote-window-pc-keyboard-custom-${item.id}`}
                    onClick={() => onDispatchCustomShortcut?.(item)}
                    style={{
                      height: 32,
                      padding: '0 10px',
                      borderRadius: 6,
                      fontSize: 12,
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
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
