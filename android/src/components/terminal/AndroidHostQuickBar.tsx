import { useCallback, useEffect, useRef, useState, type ReactNode, type WheelEvent } from 'react';
import {
  ANDROID_FULLSCREEN_THREE_BUTTON_ACTIONS,
  ANDROID_HOST_QUICK_ACTIONS,
  buildVirtualPinchPointerEvents,
  isAndroidRemoteTarget,
  readRemoteAudioRouteMode,
  resolveAndroidFullscreenChromeMode,
  subscribeRemoteAudioRouteMode,
  writeRemoteAudioRouteMode,
  type RemoteAudioRouteMode,
  type RemoteWindowAndroidAction,
  type RemoteWindowInputEventPayload,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import { AndroidEmulatorChromeBar } from './AndroidEmulatorChromeBar';

export interface AndroidHostQuickBarProps {
  privacyScreenOffSupported: boolean;
  privacyScreenOffActive?: boolean;
  privacyMode?: 'power-off' | 'dim' | 'none';
  disabled?: boolean;
  onSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  onTogglePrivacyScreenOff: (nextActive: boolean) => void;
  onOpenUnlockCard: () => void;
}

const quickBarButtonStyle = {
  flex: '0 0 auto',
  minHeight: '32px',
  padding: '4px 10px',
  borderRadius: '999px',
  border: '1px solid rgba(148, 163, 184, 0.3)',
  backgroundColor: 'rgba(15, 23, 42, 0.82)',
  color: '#e2e8f0',
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap' as const,
};

export function AndroidHostQuickBar({
  privacyScreenOffSupported,
  privacyScreenOffActive = false,
  privacyMode = 'none',
  disabled = false,
  onSendAndroidAction,
  onTogglePrivacyScreenOff,
  onOpenUnlockCard,
}: AndroidHostQuickBarProps) {
  const privacyDisabled = disabled || !privacyScreenOffSupported;
  const privacyLabel = privacyScreenOffActive
    ? (privacyMode === 'dim' ? '调暗防窥中' : '熄屏防窥中')
    : '熄屏/调暗';

  return (
    <div
      data-testid="android-host-quickbar"
      role="toolbar"
      aria-label="Android 快捷控制栏"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        padding: '6px 10px',
        overflowX: 'auto',
        backgroundColor: 'rgba(2, 6, 23, 0.88)',
        borderTop: '1px solid rgba(148, 163, 184, 0.22)',
        zIndex: 40,
      }}
    >
      {ANDROID_HOST_QUICK_ACTIONS.map((item) => (
        <button
          key={item.action}
          type="button"
          data-testid={`android-action-${item.action}`}
          aria-label={item.label}
          title={item.label}
          disabled={disabled}
          onClick={() => onSendAndroidAction(item.action)}
          style={{
            ...quickBarButtonStyle,
            opacity: disabled ? 0.5 : 1,
            cursor: disabled ? 'not-allowed' : 'pointer',
          }}
        >
          {item.shortLabel}
        </button>
      ))}
      <button
        type="button"
        data-testid="android-privacy-toggle"
        aria-label={privacyScreenOffSupported ? privacyLabel : '当前档位不支持熄屏防窥'}
        title={privacyScreenOffSupported ? privacyLabel : '当前档位不支持熄屏防窥'}
        aria-pressed={privacyScreenOffSupported && privacyScreenOffActive}
        disabled={privacyDisabled}
        onClick={() => {
          if (!privacyDisabled) {
            onTogglePrivacyScreenOff(!privacyScreenOffActive);
          }
        }}
        style={{
          ...quickBarButtonStyle,
          borderColor: privacyScreenOffActive && privacyScreenOffSupported
            ? 'rgba(34, 197, 94, 0.6)'
            : 'rgba(148, 163, 184, 0.3)',
          backgroundColor: privacyScreenOffActive && privacyScreenOffSupported
            ? 'rgba(22, 163, 74, 0.28)'
            : 'rgba(15, 23, 42, 0.82)',
          opacity: privacyDisabled ? 0.45 : 1,
          cursor: privacyDisabled ? 'not-allowed' : 'pointer',
        }}
      >
        {privacyLabel}
      </button>
      <button
        type="button"
        data-testid="android-unlock-btn"
        aria-label="解锁"
        title="解锁"
        disabled={disabled}
        onClick={onOpenUnlockCard}
        style={{
          ...quickBarButtonStyle,
          borderColor: 'rgba(56, 189, 248, 0.45)',
          opacity: disabled ? 0.5 : 1,
          cursor: disabled ? 'not-allowed' : 'pointer',
        }}
      >
        解锁
      </button>
    </div>
  );
}

export interface AndroidThreeButtonNavBarProps {
  privacyScreenOffSupported: boolean;
  privacyScreenOffActive?: boolean;
  privacyMode?: 'power-off' | 'dim' | 'none';
  adaptiveDisplaySupported?: boolean;
  adaptiveDisplayActive?: boolean;
  disabled?: boolean;
  docked?: boolean;
  onSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  onTogglePrivacyScreenOff: (nextActive: boolean) => void;
  onToggleAdaptiveDisplay?: (nextActive: boolean) => void;
  onOpenUnlockCard: () => void;
  onExitFullscreen?: () => void;
}

export function AndroidThreeButtonNavBar({
  privacyScreenOffSupported,
  privacyScreenOffActive = false,
  privacyMode = 'none',
  adaptiveDisplaySupported = false,
  adaptiveDisplayActive = false,
  disabled = false,
  docked = false,
  onSendAndroidAction,
  onTogglePrivacyScreenOff,
  onToggleAdaptiveDisplay,
  onOpenUnlockCard,
  onExitFullscreen,
}: AndroidThreeButtonNavBarProps) {
  const [expanded, setExpanded] = useState(!docked);
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (!docked) {
      setExpanded(true);
    }
  }, [docked]);
  const extraActions = ANDROID_HOST_QUICK_ACTIONS.filter(
    (item) => item.action !== 'back' && item.action !== 'home' && item.action !== 'recents',
  );
  const privacyLabel = privacyScreenOffActive
    ? (privacyMode === 'dim' ? '恢复亮度' : '恢复亮屏')
    : '熄屏/调暗';

  if (docked && !expanded) {
    return (
      <div
        data-testid="android-three-button-nav-bar"
        data-docked="true"
        data-collapsed="true"
        role="navigation"
        aria-label="远程 Android 备用导航"
        style={{
          position: 'absolute',
          right: 12,
          bottom: 'calc(68px + env(safe-area-inset-bottom, 0px))',
          zIndex: 45,
          pointerEvents: 'auto',
        }}
      >
        <button
          type="button"
          data-testid="android-nav-expand-pill"
          aria-label="展开备用导航栏"
          title="展开备用导航栏"
          onClick={() => setExpanded(true)}
          style={{
            height: 32,
            padding: '0 12px',
            borderRadius: 999,
            border: '1px solid rgba(148, 163, 184, 0.36)',
            backgroundColor: 'rgba(15, 23, 42, 0.72)',
            color: '#f1f5f9',
            fontSize: 12,
            fontWeight: 600,
            letterSpacing: '0.06em',
            backdropFilter: 'blur(10px)',
            boxShadow: '0 4px 14px rgba(0, 0, 0, 0.32)',
            cursor: 'pointer',
          }}
        >
          ◁○□
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="android-three-button-nav-bar"
      data-docked={docked ? 'true' : 'false'}
      data-collapsed="false"
      role="navigation"
      aria-label="远程 Android 三大金刚导航栏"
      style={docked ? {
        position: 'absolute',
        left: 12,
        right: 12,
        bottom: 'calc(68px + env(safe-area-inset-bottom, 0px))',
        borderRadius: 16,
        backgroundColor: 'rgba(2, 6, 23, 0.88)',
        border: '1px solid rgba(148, 163, 184, 0.28)',
        backdropFilter: 'blur(12px)',
        boxShadow: '0 10px 26px rgba(0, 0, 0, 0.44)',
        zIndex: 45,
        pointerEvents: 'auto',
      } : {
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        backgroundColor: 'rgba(2, 6, 23, 0.88)',
        borderTop: '1px solid rgba(148, 163, 184, 0.2)',
        backdropFilter: 'blur(12px)',
        zIndex: 10015,
      }}
    >
      {moreOpen ? (
        <div
          data-testid="android-three-button-more-menu"
          role="menu"
          style={{
            position: 'absolute',
            right: 12,
            bottom: 'calc(100% + 8px)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            maxWidth: 'min(320px, calc(100vw - 24px))',
            padding: 10,
            borderRadius: 14,
            border: '1px solid rgba(148, 163, 184, 0.3)',
            backgroundColor: 'rgba(15, 23, 42, 0.96)',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.48)',
          }}
        >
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
              style={{
                ...quickBarButtonStyle,
                opacity: disabled ? 0.5 : 1,
              }}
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
                ...quickBarButtonStyle,
                borderColor: adaptiveDisplayActive ? 'rgba(56, 189, 248, 0.6)' : 'rgba(148, 163, 184, 0.3)',
                backgroundColor: adaptiveDisplayActive ? 'rgba(14, 165, 233, 0.24)' : 'rgba(15, 23, 42, 0.82)',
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
              ...quickBarButtonStyle,
              borderColor: privacyScreenOffActive ? 'rgba(34, 197, 94, 0.6)' : 'rgba(148, 163, 184, 0.3)',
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
            style={{
              ...quickBarButtonStyle,
              borderColor: 'rgba(56, 189, 248, 0.45)',
              opacity: disabled ? 0.5 : 1,
            }}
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
              style={{
                ...quickBarButtonStyle,
                borderColor: 'rgba(248, 113, 113, 0.45)',
                color: '#fecaca',
              }}
            >
              退出全屏
            </button>
          ) : null}
        </div>
      ) : null}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: docked ? 'repeat(5, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))',
          alignItems: 'center',
          height: 44,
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
            onClick={() => onSendAndroidAction(item.action)}
            style={{
              height: '100%',
              border: 'none',
              background: 'transparent',
              color: '#f1f5f9',
              fontSize: 18,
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
          data-testid="android-nav-more"
          aria-label="更多操作"
          title="更多操作"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((prev) => !prev)}
          style={{
            height: '100%',
            border: 'none',
            background: moreOpen ? 'rgba(56, 189, 248, 0.16)' : 'transparent',
            color: '#f1f5f9',
            fontSize: 18,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          ⋯
        </button>
        {docked ? (
          <button
            type="button"
            data-testid="android-nav-collapse"
            aria-label="收起导航栏"
            title="收起导航栏"
            onClick={() => {
              setMoreOpen(false);
              setExpanded(false);
            }}
            style={{
              height: '100%',
              border: 'none',
              background: 'transparent',
              color: '#cbd5e1',
              fontSize: 15,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            ✕
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface UseAndroidHostOverlayControlsOptions {
  target: RemoteWindowStreamTargetManifest | null;
  streamId: string | null;
  sessionId?: string | null;
  stageSurfaceSize?: { width: number; height: number } | null;
  interactionEnabled: boolean;
  inputAuthorized: boolean;
  pipActive: boolean;
  minimalChrome?: boolean;
  safeAreaBottom?: boolean;
  immersiveFullscreen?: boolean;
  remoteTextInputFocusNonce?: number;
  remoteTextInputBlurNonce?: number;
  onToggleAppSwitch?: () => void;
  onToggleNetworkHud?: () => void;
  onToggleMore?: () => void;
  onScreenshot?: () => void;
  onShrink?: () => void;
  onClose?: () => void;
  onExitFullscreen?: () => void;
  dispatchEvents: (events: Array<RemoteWindowInputEventPayload['event']>) => boolean | Promise<unknown> | void;
  sendStageControl?: (
    sessionId: string,
    type: 'remote-window-host-privacy-set' | 'remote-window-stage-relayout-request',
    payload: Record<string, unknown>,
  ) => boolean | void;
  onOpenUnlock: (prompt: {
    supported: boolean;
    hasSavedCredential: boolean;
    autoUnlockEnabled: boolean;
    username: string;
    message: string;
  }) => void;
  onFallbackWheel: (event: WheelEvent<HTMLDivElement>) => void;
}

export interface AndroidHostQuickBarPopover {
  content?: ReactNode;
  title?: string;
  onDismiss?: () => void;
}

export function useAndroidHostOverlayControls({
  target,
  streamId,
  sessionId,
  stageSurfaceSize = null,
  interactionEnabled,
  inputAuthorized,
  pipActive,
  minimalChrome = false,
  safeAreaBottom = true,
  immersiveFullscreen = false,
  remoteTextInputFocusNonce = 0,
  remoteTextInputBlurNonce = 0,
  onToggleAppSwitch,
  onToggleNetworkHud,
  onToggleMore,
  onScreenshot,
  onShrink,
  onClose,
  onExitFullscreen,
  dispatchEvents,
  sendStageControl,
  onOpenUnlock,
  onFallbackWheel,
}: UseAndroidHostOverlayControlsOptions): {
  isAndroidTarget: boolean;
  quickBarNode: ReactNode;
  renderQuickBar: (popover?: AndroidHostQuickBarPopover) => ReactNode;
  handleSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  handleWheel: (event: WheelEvent<HTMLDivElement>) => void;
} {
  const isAndroidTarget = isAndroidRemoteTarget(target);
  const adaptiveDisplaySupported = isAndroidTarget && target?.capture.source === 'AndroidSurfaceControl';
  const [privacyActive, setPrivacyActive] = useState(false);
  const [privacyMode, setPrivacyMode] = useState<'power-off' | 'dim' | 'none'>('none');
  const [adaptiveDisplayActive, setAdaptiveDisplayActive] = useState(true);
  const [audioRouteMode, setAudioRouteMode] = useState<RemoteAudioRouteMode>(() => readRemoteAudioRouteMode());
  useEffect(() => subscribeRemoteAudioRouteMode(setAudioRouteMode), []);
  const handleAudioRouteModeChange = useCallback((mode: RemoteAudioRouteMode) => {
    setAudioRouteMode(mode);
    writeRemoteAudioRouteMode(mode);
  }, []);
  const lastRelayoutAspectRef = useRef<{ streamId: string; aspect: number } | null>(null);
  const privacySupported = isAndroidTarget && (
    target?.capture.source === 'AndroidSurfaceControl'
    || target?.capture.source === 'AndroidMediaProjection'
  );

  useEffect(() => {
    setPrivacyActive(false);
    setPrivacyMode('none');
    setAdaptiveDisplayActive(true);
    lastRelayoutAspectRef.current = null;
  }, [streamId]);

  useEffect(() => {
    if (
      !adaptiveDisplaySupported
      || !adaptiveDisplayActive
      || !interactionEnabled
      || !streamId
      || !sessionId
      || !sendStageControl
      || !stageSurfaceSize
      || stageSurfaceSize.width < 120
      || stageSurfaceSize.height < 120
    ) {
      return;
    }
    const aspect = stageSurfaceSize.width / stageSurfaceSize.height;
    const prev = lastRelayoutAspectRef.current;
    if (prev && prev.streamId === streamId && Math.abs(aspect - prev.aspect) <= 0.04) {
      return;
    }
    const timer = setTimeout(() => {
      lastRelayoutAspectRef.current = { streamId, aspect };
      sendStageControl(sessionId, 'remote-window-stage-relayout-request', {
        requestId: `android-adapt-display-${Date.now()}`,
        streamId,
        viewportWidth: Math.round(stageSurfaceSize.width),
        viewportHeight: Math.round(stageSurfaceSize.height),
        reset: false,
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [adaptiveDisplayActive, adaptiveDisplaySupported, interactionEnabled, sendStageControl, sessionId, stageSurfaceSize, streamId]);

  const handleToggleAdaptiveDisplay = useCallback((nextActive: boolean) => {
    setAdaptiveDisplayActive(nextActive);
    if (!adaptiveDisplaySupported || !streamId || !sessionId || !sendStageControl) {
      return;
    }
    if (!nextActive) {
      lastRelayoutAspectRef.current = null;
      sendStageControl(sessionId, 'remote-window-stage-relayout-request', {
        requestId: `android-adapt-reset-${Date.now()}`,
        streamId,
        reset: true,
      });
      return;
    }
    if (stageSurfaceSize && stageSurfaceSize.width >= 120 && stageSurfaceSize.height >= 120) {
      lastRelayoutAspectRef.current = {
        streamId,
        aspect: stageSurfaceSize.width / stageSurfaceSize.height,
      };
      sendStageControl(sessionId, 'remote-window-stage-relayout-request', {
        requestId: `android-adapt-display-${Date.now()}`,
        streamId,
        viewportWidth: Math.round(stageSurfaceSize.width),
        viewportHeight: Math.round(stageSurfaceSize.height),
        reset: false,
      });
    }
  }, [adaptiveDisplaySupported, sendStageControl, sessionId, stageSurfaceSize, streamId]);

  const handleSendAndroidAction = useCallback((action: RemoteWindowAndroidAction) => {
    if (!isAndroidTarget || !interactionEnabled || !inputAuthorized) {
      return;
    }
    void dispatchEvents([{ kind: 'android-action', action }]);
  }, [dispatchEvents, inputAuthorized, interactionEnabled, isAndroidTarget]);

  const handleTogglePrivacy = useCallback((nextActive: boolean) => {
    if (!isAndroidTarget || !sessionId || !sendStageControl || !privacySupported) {
      return;
    }
    setPrivacyActive(nextActive);
    setPrivacyMode(nextActive ? (target?.capture.source === 'AndroidSurfaceControl' ? 'power-off' : 'dim') : 'none');
    sendStageControl(sessionId, 'remote-window-host-privacy-set', {
      requestId: `android-privacy-${Date.now()}`,
      privacyScreen: nextActive,
      enabled: nextActive,
      active: nextActive,
    });
  }, [isAndroidTarget, privacySupported, sendStageControl, sessionId, target?.capture.source]);

  const handleOpenUnlock = useCallback(() => {
    if (!isAndroidTarget) {
      return;
    }
    onOpenUnlock({
      supported: true,
      hasSavedCredential: false,
      autoUnlockEnabled: false,
      username: '',
      message: 'Android 设备解锁',
    });
  }, [isAndroidTarget, onOpenUnlock]);

  const handleWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    if (isAndroidTarget && (event.ctrlKey || event.altKey) && interactionEnabled && inputAuthorized) {
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      const centerNormX = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
      const centerNormY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
      const pinchEvents = buildVirtualPinchPointerEvents({
        centerNormX,
        centerNormY,
        startSpread: 0.25,
        endSpread: event.deltaY < 0 ? 0.45 : 0.1,
        steps: 4,
        viewportWidth: rect.width || 1,
        viewportHeight: rect.height || 1,
      });
      void dispatchEvents(pinchEvents);
      return;
    }
    onFallbackWheel(event);
  }, [dispatchEvents, inputAuthorized, interactionEnabled, isAndroidTarget, onFallbackWheel]);

  const chromeMode = resolveAndroidFullscreenChromeMode({
    isAndroidTarget,
    immersiveFullscreen,
    pipActive,
  });

  const renderQuickBar = (popover?: AndroidHostQuickBarPopover): ReactNode => minimalChrome && isAndroidTarget && !pipActive ? (
    <AndroidEmulatorChromeBar
      privacyScreenOffSupported={privacySupported}
      privacyScreenOffActive={privacyActive}
      privacyMode={privacyMode}
      adaptiveDisplaySupported={adaptiveDisplaySupported}
      adaptiveDisplayActive={adaptiveDisplayActive}
      disabled={!interactionEnabled || !inputAuthorized}
      safeAreaBottom={safeAreaBottom}
      audioRouteMode={audioRouteMode}
      onAudioRouteModeChange={handleAudioRouteModeChange}
      remoteTextInputFocusNonce={remoteTextInputFocusNonce}
      remoteTextInputBlurNonce={remoteTextInputBlurNonce}
      onSendAndroidAction={handleSendAndroidAction}
      onDispatchInputEvents={(events) => { void dispatchEvents(events); }}
      onTogglePrivacyScreenOff={handleTogglePrivacy}
      onToggleAdaptiveDisplay={handleToggleAdaptiveDisplay}
      onOpenUnlockCard={handleOpenUnlock}
      onToggleAppSwitch={onToggleAppSwitch}
      onToggleNetworkHud={onToggleNetworkHud}
      onToggleMore={onToggleMore}
      onScreenshot={onScreenshot}
      onShrink={onShrink}
      onClose={onClose}
      onExitFullscreen={immersiveFullscreen ? onExitFullscreen : undefined}
      activePopoverContent={popover?.content}
      activePopoverTitle={popover?.title}
      onDismissPopover={popover?.onDismiss}
    />
  ) : chromeMode === 'immersive-three-button' || chromeMode === 'standard-quickbar' ? (
    <AndroidThreeButtonNavBar
      docked={chromeMode === 'standard-quickbar'}
      privacyScreenOffSupported={privacySupported}
      privacyScreenOffActive={privacyActive}
      privacyMode={privacyMode}
      adaptiveDisplaySupported={adaptiveDisplaySupported}
      adaptiveDisplayActive={adaptiveDisplayActive}
      disabled={!interactionEnabled || !inputAuthorized}
      onSendAndroidAction={handleSendAndroidAction}
      onTogglePrivacyScreenOff={handleTogglePrivacy}
      onToggleAdaptiveDisplay={handleToggleAdaptiveDisplay}
      onOpenUnlockCard={handleOpenUnlock}
      onExitFullscreen={chromeMode === 'immersive-three-button' ? onExitFullscreen : undefined}
    />
  ) : null;
  const quickBarNode = renderQuickBar();

  return { isAndroidTarget, quickBarNode, renderQuickBar, handleSendAndroidAction, handleWheel };
}
