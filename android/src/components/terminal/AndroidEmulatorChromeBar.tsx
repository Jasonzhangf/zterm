import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ANDROID_FULLSCREEN_THREE_BUTTON_ACTIONS,
  ANDROID_HOST_QUICK_ACTIONS,
  type RemoteAudioRouteMode,
  type RemoteWindowAndroidAction,
  type RemoteWindowInputEventPayload,
} from '@zterm/shared';

const AUDIO_ROUTE_OPTIONS: readonly { readonly mode: RemoteAudioRouteMode; readonly label: string; readonly shortLabel: string }[] = [
  { mode: 'remote-mute-host', label: '远端播放（静音宿主）', shortLabel: '远端' },
  { mode: 'both', label: '双端同时播放', shortLabel: '双端' },
  { mode: 'host-only', label: '仅宿主播放', shortLabel: '宿主' },
];

const sheetButtonStyle = {
  flex: '0 0 auto',
  minHeight: '34px',
  padding: '5px 11px',
  borderRadius: '10px',
  border: '1px solid rgba(148, 163, 184, 0.28)',
  backgroundColor: 'rgba(15, 23, 42, 0.9)',
  color: '#e2e8f0',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap' as const,
};

export interface AndroidEmulatorChromeBarProps {
  privacyScreenOffSupported: boolean;
  privacyScreenOffActive?: boolean;
  privacyMode?: 'power-off' | 'dim' | 'none';
  adaptiveDisplaySupported?: boolean;
  adaptiveDisplayActive?: boolean;
  disabled?: boolean;
  safeAreaBottom?: boolean;
  audioRouteMode: RemoteAudioRouteMode;
  onAudioRouteModeChange: (mode: RemoteAudioRouteMode) => void;
  remoteTextInputFocusNonce?: number;
  remoteTextInputBlurNonce?: number;
  onSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  onDispatchInputEvents: (events: Array<RemoteWindowInputEventPayload['event']>) => void;
  onTogglePrivacyScreenOff: (nextActive: boolean) => void;
  onToggleAdaptiveDisplay?: (nextActive: boolean) => void;
  onOpenUnlockCard: () => void;
  onToggleAppSwitch?: () => void;
  onToggleNetworkHud?: () => void;
  onToggleMore?: () => void;
  onScreenshot?: () => void;
  onShrink?: () => void;
  onClose?: () => void;
  onExitFullscreen?: () => void;
  activePopoverContent?: ReactNode;
  activePopoverTitle?: string;
  onDismissPopover?: () => void;
}

export function AndroidEmulatorChromeBar({
  privacyScreenOffSupported,
  privacyScreenOffActive = false,
  privacyMode = 'none',
  adaptiveDisplaySupported = false,
  adaptiveDisplayActive = false,
  disabled = false,
  safeAreaBottom = true,
  audioRouteMode,
  onAudioRouteModeChange,
  remoteTextInputFocusNonce = 0,
  remoteTextInputBlurNonce = 0,
  onSendAndroidAction,
  onDispatchInputEvents,
  onTogglePrivacyScreenOff,
  onToggleAdaptiveDisplay,
  onOpenUnlockCard,
  onToggleAppSwitch,
  onToggleNetworkHud,
  onToggleMore,
  onScreenshot,
  onShrink,
  onClose,
  onExitFullscreen,
  activePopoverContent,
  activePopoverTitle,
  onDismissPopover,
}: AndroidEmulatorChromeBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [imeBarOpen, setImeBarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [draft, setDraft] = useState('');
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const manualImeOpenedAtRef = useRef<number>(0);
  const lastFocusNonceRef = useRef<number>(remoteTextInputFocusNonce);
  const lastBlurNonceRef = useRef<number>(remoteTextInputBlurNonce);

  useEffect(() => {
    if (remoteTextInputFocusNonce > lastFocusNonceRef.current) {
      lastFocusNonceRef.current = remoteTextInputFocusNonce;
      setImeBarOpen(true);
      setMoreOpen(false);
      setAudioMenuOpen(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [remoteTextInputFocusNonce]);

  useEffect(() => {
    if (remoteTextInputBlurNonce > lastBlurNonceRef.current) {
      lastBlurNonceRef.current = remoteTextInputBlurNonce;
      if (Date.now() - manualImeOpenedAtRef.current > 1500) {
        setImeBarOpen(false);
        inputRef.current?.blur();
      }
    }
  }, [remoteTextInputBlurNonce]);

  useEffect(() => {
    if (imeBarOpen) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [imeBarOpen]);

  const sendText = (value: string) => {
    const trimmed = value;
    if (!trimmed || disabled) {
      return;
    }
    onDispatchInputEvents([{ kind: 'key', phase: 'down', key: 'Unidentified', code: 'Unidentified', text: trimmed }]);
    setDraft('');
  };

  const sendNamedKey = (key: string) => {
    if (disabled) {
      return;
    }
    onDispatchInputEvents([{ kind: 'key', phase: 'down', key, code: key }]);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (composing || event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (draft.length > 0) {
        sendText(draft);
      } else {
        sendNamedKey('Enter');
      }
    } else if (event.key === 'Backspace' && draft.length === 0) {
      event.preventDefault();
      sendNamedKey('Backspace');
    }
  };

  const extraActions = ANDROID_HOST_QUICK_ACTIONS.filter(
    (item) => item.action !== 'back' && item.action !== 'home' && item.action !== 'recents',
  );
  const privacyLabel = privacyScreenOffActive
    ? (privacyMode === 'dim' ? '恢复亮度' : '恢复亮屏')
    : '熄屏/调暗';
  const audioGlyph = audioRouteMode === 'host-only' ? '🔇' : audioRouteMode === 'both' ? '🔈' : '🔊';

  return (
    <div
      data-testid="android-three-button-nav-bar"
      data-emulator-bar="true"
      data-collapsed={collapsed ? 'true' : 'false'}
      role="navigation"
      aria-label="远程 Android 模拟器底部控制栏"
      style={{
        position: 'relative',
        flex: '0 0 auto',
        width: '100%',
        paddingBottom: safeAreaBottom ? 'env(safe-area-inset-bottom, 0px)' : 0,
        backgroundColor: '#070c16',
        borderTop: '1px solid rgba(148, 163, 184, 0.2)',
        zIndex: 60,
        pointerEvents: 'auto',
      }}
    >
      {activePopoverContent ? (
        <div
          data-testid="android-emulator-active-popover"
          role="dialog"
          aria-label={activePopoverTitle ?? '远程控制面板'}
          style={{
            position: 'fixed',
            left: 10,
            right: 10,
            bottom: 'calc(58px + env(safe-area-inset-bottom, 0px))',
            maxHeight: '72vh',
            overflowY: 'auto',
            borderRadius: 14,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            backgroundColor: 'rgba(15, 23, 42, 0.98)',
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.6)',
            zIndex: 10025,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', borderBottom: '1px solid rgba(148, 163, 184, 0.16)' }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#f1f5f9' }}>{activePopoverTitle ?? '菜单'}</span>
            {onDismissPopover ? (
              <button
                type="button"
                aria-label="关闭面板"
                onClick={onDismissPopover}
                style={{ border: 'none', background: 'transparent', color: '#cbd5e1', fontSize: 16, cursor: 'pointer', padding: '2px 8px' }}
              >
                ×
              </button>
            ) : null}
          </div>
          <div style={{ padding: 8 }}>{activePopoverContent}</div>
        </div>
      ) : null}

      {collapsed ? (
        <button
          type="button"
          data-testid="android-nav-expand"
          aria-label="展开三大金刚栏"
          title="展开三大金刚栏"
          onClick={() => setCollapsed(false)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: 24,
            border: 'none',
            background: 'transparent',
            color: '#cbd5e1',
            fontSize: 12,
            letterSpacing: '0.18em',
            cursor: 'pointer',
          }}
        >
          ⌃  ◁  ○  □
        </button>
      ) : (
        <>
          {audioMenuOpen ? (
        <div
          data-testid="android-audio-route-menu"
          role="menu"
          style={{
            position: 'absolute',
            right: 52,
            bottom: 'calc(100% + 6px)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            minWidth: 190,
            padding: 10,
            borderRadius: 12,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            backgroundColor: 'rgba(15, 23, 42, 0.97)',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.5)',
          }}
        >
          <div style={{ fontSize: 11, color: '#94a3b8', padding: '0 4px' }}>声音路由</div>
          {AUDIO_ROUTE_OPTIONS.map((opt) => {
            const active = audioRouteMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-testid={`android-audio-route-${opt.mode}`}
                onClick={() => {
                  onAudioRouteModeChange(opt.mode);
                  setAudioMenuOpen(false);
                }}
                style={{
                  ...sheetButtonStyle,
                  textAlign: 'left',
                  borderColor: active ? 'rgba(56, 189, 248, 0.7)' : 'rgba(148, 163, 184, 0.25)',
                  backgroundColor: active ? 'rgba(14, 165, 233, 0.25)' : 'rgba(15, 23, 42, 0.9)',
                  color: active ? '#e0f2fe' : '#e2e8f0',
                }}
              >
                {active ? '✓ ' : ''}{opt.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {moreOpen ? (
        <div
          data-testid="android-three-button-more-menu"
          role="menu"
          style={{
            position: 'absolute',
            right: 8,
            left: 8,
            bottom: 'calc(100% + 6px)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: 12,
            borderRadius: 14,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            backgroundColor: 'rgba(15, 23, 42, 0.97)',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.5)',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {onToggleAppSwitch ? (
              <button type="button" role="menuitem" data-testid="android-nav-more-switch" style={sheetButtonStyle} onClick={() => { setMoreOpen(false); onToggleAppSwitch(); }}>
                切换标签
              </button>
            ) : null}
            {onShrink ? (
              <button type="button" role="menuitem" data-testid="android-nav-more-float" style={sheetButtonStyle} onClick={() => { setMoreOpen(false); onShrink(); }}>
                浮窗
              </button>
            ) : null}
            {onToggleNetworkHud ? (
              <button type="button" role="menuitem" data-testid="android-nav-more-network" style={sheetButtonStyle} onClick={() => { setMoreOpen(false); onToggleNetworkHud(); }}>
                网络监控
              </button>
            ) : null}
            {onToggleMore ? (
              <button type="button" role="menuitem" data-testid="android-nav-more-settings" style={sheetButtonStyle} onClick={() => { setMoreOpen(false); onToggleMore(); }}>
                画质设置
              </button>
            ) : null}
            {onScreenshot ? (
              <button type="button" role="menuitem" data-testid="android-nav-more-screenshot" style={sheetButtonStyle} onClick={() => { setMoreOpen(false); onScreenshot(); }}>
                截图
              </button>
            ) : null}
            {onClose ? (
              <button type="button" role="menuitem" data-testid="android-nav-more-close" style={{ ...sheetButtonStyle, borderColor: 'rgba(248, 113, 113, 0.5)', color: '#fecaca' }} onClick={() => { setMoreOpen(false); onClose(); }}>
                关闭串流
              </button>
            ) : null}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 8, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
            {extraActions.map((item) => (
              <button
                key={item.action}
                type="button"
                role="menuitem"
                data-testid={`android-nav-more-${item.action}`}
                disabled={disabled}
                onClick={() => {
                  setMoreOpen(false);
                  onSendAndroidAction(item.action);
                }}
                style={{ ...sheetButtonStyle, opacity: disabled ? 0.5 : 1 }}
              >
                {item.shortLabel}
              </button>
            ))}
            {adaptiveDisplaySupported && onToggleAdaptiveDisplay ? (
              <button
                type="button"
                role="menuitem"
                data-testid="android-nav-more-adapt-display"
                disabled={disabled}
                onClick={() => {
                  setMoreOpen(false);
                  onToggleAdaptiveDisplay(!adaptiveDisplayActive);
                }}
                style={{
                  ...sheetButtonStyle,
                  borderColor: adaptiveDisplayActive ? 'rgba(56, 189, 248, 0.6)' : 'rgba(148, 163, 184, 0.28)',
                  backgroundColor: adaptiveDisplayActive ? 'rgba(14, 165, 233, 0.24)' : 'rgba(15, 23, 42, 0.9)',
                  opacity: disabled ? 0.5 : 1,
                }}
              >
                {adaptiveDisplayActive ? '原生比例' : '适配屏幕'}
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              data-testid="android-nav-more-privacy"
              disabled={disabled || !privacyScreenOffSupported}
              onClick={() => {
                setMoreOpen(false);
                onTogglePrivacyScreenOff(!privacyScreenOffActive);
              }}
              style={{
                ...sheetButtonStyle,
                borderColor: privacyScreenOffActive ? 'rgba(34, 197, 94, 0.6)' : 'rgba(148, 163, 184, 0.28)',
                opacity: disabled || !privacyScreenOffSupported ? 0.45 : 1,
              }}
            >
              {privacyLabel}
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="android-nav-more-unlock"
              disabled={disabled}
              onClick={() => {
                setMoreOpen(false);
                onOpenUnlockCard();
              }}
              style={{ ...sheetButtonStyle, borderColor: 'rgba(56, 189, 248, 0.45)', opacity: disabled ? 0.5 : 1 }}
            >
              解锁
            </button>
            {onExitFullscreen ? (
              <button
                type="button"
                role="menuitem"
                data-testid="android-nav-more-exit-fullscreen"
                onClick={() => {
                  setMoreOpen(false);
                  onExitFullscreen();
                }}
                style={{ ...sheetButtonStyle, borderColor: 'rgba(248, 113, 113, 0.45)', color: '#fecaca' }}
              >
                退出全屏
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {imeBarOpen ? (
        <div
          data-testid="android-ime-input-bar"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 8px',
            borderBottom: '1px solid rgba(148, 163, 184, 0.16)',
            backgroundColor: '#0f172a',
          }}
        >
          <input
            ref={inputRef}
            data-testid="android-ime-input-field"
            type="text"
            value={draft}
            placeholder="输入文字发送至远端..."
            onChange={(event) => setDraft(event.currentTarget.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={handleKeyDown}
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              height: 34,
              padding: '0 10px',
              borderRadius: 8,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backgroundColor: '#020617',
              color: '#f8fafc',
              fontSize: 14,
              outline: 'none',
            }}
          />
          <button type="button" data-testid="android-ime-backspace" aria-label="退格" onClick={() => sendNamedKey('Backspace')} style={{ ...sheetButtonStyle, minHeight: 34, padding: '0 10px' }}>⌫</button>
          <button type="button" data-testid="android-ime-enter" aria-label="回车" onClick={() => sendNamedKey('Enter')} style={{ ...sheetButtonStyle, minHeight: 34, padding: '0 10px' }}>↵</button>
          <button type="button" data-testid="android-ime-send" disabled={!draft.length || disabled} onClick={() => sendText(draft)} style={{ ...sheetButtonStyle, minHeight: 34, padding: '0 12px', borderColor: 'rgba(56, 189, 248, 0.55)', backgroundColor: 'rgba(14, 165, 233, 0.28)', opacity: !draft.length || disabled ? 0.5 : 1 }}>发送</button>
          <button type="button" data-testid="android-ime-close" aria-label="收起输入" onClick={() => { setImeBarOpen(false); inputRef.current?.blur(); }} style={{ ...sheetButtonStyle, minHeight: 34, padding: '0 9px' }}>×</button>
        </div>
      ) : null}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
          alignItems: 'center',
          height: 46,
        }}
      >
        {ANDROID_FULLSCREEN_THREE_BUTTON_ACTIONS.map((item) => (
          <button
            key={item.action}
            type="button"
            data-testid={`android-nav-${item.action}`}
            aria-label={item.label}
            title={item.label}
            disabled={disabled}
            onClick={() => {
              setMoreOpen(false);
              setAudioMenuOpen(false);
              onSendAndroidAction(item.action);
            }}
            style={{
              height: '100%',
              border: 'none',
              background: 'transparent',
              color: '#f1f5f9',
              fontSize: 19,
              fontWeight: 500,
              cursor: disabled ? 'not-allowed' : 'pointer',
              opacity: disabled ? 0.45 : 1,
            }}
          >
            {item.symbol}
          </button>
        ))}
        <button
          type="button"
          data-testid="android-nav-ime"
          aria-label="远程输入"
          title="远程输入"
          aria-pressed={imeBarOpen}
          disabled={disabled}
          onClick={() => {
            setMoreOpen(false);
            setAudioMenuOpen(false);
            setImeBarOpen((prev) => {
              const next = !prev;
              if (next) {
                manualImeOpenedAtRef.current = Date.now();
              }
              return next;
            });
          }}
          style={{
            height: '100%',
            border: 'none',
            background: imeBarOpen ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
            color: imeBarOpen ? '#7dd3fc' : '#f1f5f9',
            fontSize: 16,
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.45 : 1,
          }}
        >
          ⌨
        </button>
        <button
          type="button"
          data-testid="android-nav-audio"
          aria-label="声音路由"
          title="声音路由"
          aria-expanded={audioMenuOpen}
          onClick={() => {
            setMoreOpen(false);
            setAudioMenuOpen((prev) => !prev);
          }}
          style={{
            height: '100%',
            border: 'none',
            background: audioMenuOpen ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
            color: audioRouteMode === 'host-only' ? '#94a3b8' : '#f1f5f9',
            fontSize: 16,
            cursor: 'pointer',
          }}
        >
          {audioGlyph}
        </button>
        <button
          type="button"
          data-testid="android-nav-more"
          aria-label="更多操作"
          title="更多操作"
          aria-expanded={moreOpen}
          onClick={() => {
            setAudioMenuOpen(false);
            setMoreOpen((prev) => !prev);
          }}
          style={{
            height: '100%',
            border: 'none',
            background: moreOpen ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
            color: '#f1f5f9',
            fontSize: 19,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          ⋯
        </button>
        <button
          type="button"
          data-testid="android-nav-collapse"
          aria-label="收起三大金刚栏"
          title="收起三大金刚栏"
          onClick={() => {
            setMoreOpen(false);
            setAudioMenuOpen(false);
            setImeBarOpen(false);
            setCollapsed(true);
          }}
          style={{
            height: '100%',
            border: 'none',
            background: 'transparent',
            color: '#94a3b8',
            fontSize: 18,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          ⌄
        </button>
      </div>
        </>
      )}
    </div>
  );
}
