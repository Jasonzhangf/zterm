import { useCallback, useEffect, useState, type ReactNode, type WheelEvent } from 'react';
import {
  ANDROID_HOST_QUICK_ACTIONS,
  buildVirtualPinchPointerEvents,
  isAndroidRemoteTarget,
  type RemoteWindowAndroidAction,
  type RemoteWindowInputEventPayload,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';

export interface AndroidHostQuickBarProps {
  privacyScreenOffSupported: boolean;
  privacyScreenOffActive?: boolean;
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
  disabled = false,
  onSendAndroidAction,
  onTogglePrivacyScreenOff,
  onOpenUnlockCard,
}: AndroidHostQuickBarProps) {
  const privacyDisabled = disabled || !privacyScreenOffSupported;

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
        aria-label={privacyScreenOffSupported ? '熄屏防窥' : '当前档位不支持熄屏防窥'}
        title={privacyScreenOffSupported ? '熄屏防窥' : '当前档位不支持熄屏防窥'}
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
        熄屏防窥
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

export interface UseAndroidHostOverlayControlsOptions {
  target: RemoteWindowStreamTargetManifest | null;
  streamId: string | null;
  sessionId?: string | null;
  interactionEnabled: boolean;
  inputAuthorized: boolean;
  pipActive: boolean;
  dispatchEvents: (events: Array<RemoteWindowInputEventPayload['event']>) => boolean | Promise<unknown> | void;
  sendStageControl?: (
    sessionId: string,
    type: 'remote-window-host-privacy-set',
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

export function useAndroidHostOverlayControls({
  target,
  streamId,
  sessionId,
  interactionEnabled,
  inputAuthorized,
  pipActive,
  dispatchEvents,
  sendStageControl,
  onOpenUnlock,
  onFallbackWheel,
}: UseAndroidHostOverlayControlsOptions): {
  quickBarNode: ReactNode;
  handleWheel: (event: WheelEvent<HTMLDivElement>) => void;
} {
  const isAndroidTarget = isAndroidRemoteTarget(target);
  const [privacyActive, setPrivacyActive] = useState(false);
  const privacySupported = isAndroidTarget && target?.capture.source === 'AndroidSurfaceControl';

  useEffect(() => {
    setPrivacyActive(false);
  }, [streamId]);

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
    sendStageControl(sessionId, 'remote-window-host-privacy-set', {
      requestId: `android-privacy-${Date.now()}`,
      privacyScreen: nextActive,
      enabled: nextActive,
      active: nextActive,
    });
  }, [isAndroidTarget, privacySupported, sendStageControl, sessionId]);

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

  const quickBarNode = isAndroidTarget && !pipActive ? (
    <AndroidHostQuickBar
      privacyScreenOffSupported={privacySupported}
      privacyScreenOffActive={privacyActive}
      disabled={!interactionEnabled || !inputAuthorized}
      onSendAndroidAction={handleSendAndroidAction}
      onTogglePrivacyScreenOff={handleTogglePrivacy}
      onOpenUnlockCard={handleOpenUnlock}
    />
  ) : null;

  return { quickBarNode, handleWheel };
}
