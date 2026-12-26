import { useEffect } from 'react';
import { AmbientButton } from '../ambient';

type ZTermSystemBarsBridge = {
  setImmersive?: (v: boolean) => void;
  setRemoteAndroidGestureCapture?: (v: boolean) => void;
};

function getSystemBarsBridge(): ZTermSystemBarsBridge | undefined {
  try {
    return (window as unknown as { ZTermSystemBars?: ZTermSystemBarsBridge }).ZTermSystemBars;
  } catch {
    return undefined;
  }
}

function setNativeImmersiveBars(active: boolean) {
  try {
    getSystemBarsBridge()?.setImmersive?.(active);
  } catch {
    // Ignore unsupported WebView bridge environments.
  }
}

const activeRemoteAndroidGestureTokens = new Set<symbol>();

export function setNativeRemoteAndroidGestureCapture(active: boolean) {
  try {
    getSystemBarsBridge()?.setRemoteAndroidGestureCapture?.(active);
  } catch {
    // Ignore unsupported WebView bridge environments.
  }
}

export interface RemoteWindowImmersiveFullscreenOptions {
  isAndroidRemoteTarget?: boolean;
  androidGestureCaptureActive?: boolean;
  onRemoteAndroidBack?: () => void;
}

export function useRemoteWindowImmersiveFullscreen(
  active: boolean,
  onExit: () => void,
  options?: RemoteWindowImmersiveFullscreenOptions,
) {
  const isAndroidRemoteTarget = Boolean(options?.isAndroidRemoteTarget);
  const gestureCaptureEnabled = options?.androidGestureCaptureActive ?? (active && isAndroidRemoteTarget);
  const onRemoteAndroidBack = options?.onRemoteAndroidBack;

  useEffect(() => {
    setNativeImmersiveBars(active);
    if (!active) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return undefined;
      event.preventDefault();
      event.stopImmediatePropagation();
      onExit();
      return undefined;
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      setNativeImmersiveBars(false);
    };
  }, [active, onExit]);

  useEffect(() => {
    if (!gestureCaptureEnabled) return undefined;
    const token = Symbol('remote-android-gesture');
    activeRemoteAndroidGestureTokens.add(token);
    setNativeRemoteAndroidGestureCapture(true);
    const handleRemoteBack = () => {
      onRemoteAndroidBack?.();
    };
    window.addEventListener('zterm-remote-android-back', handleRemoteBack);
    return () => {
      window.removeEventListener('zterm-remote-android-back', handleRemoteBack);
      activeRemoteAndroidGestureTokens.delete(token);
      if (activeRemoteAndroidGestureTokens.size === 0) {
        setNativeRemoteAndroidGestureCapture(false);
      }
    };
  }, [gestureCaptureEnabled, onRemoteAndroidBack]);
}

export function RemoteWindowImmersiveExitPill({ onExit }: { onExit: () => void }) {
  return (
    <AmbientButton
      type="button"
      data-testid="remote-window-immersive-exit-pill"
      aria-label="退出全屏"
      onClick={onExit}
      style={{
        position: 'fixed',
        top: 'max(8px, env(safe-area-inset-top))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 10020,
        background: 'rgba(15, 20, 28, 0.42)',
        backdropFilter: 'blur(6px)',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        borderRadius: 999,
        color: 'rgba(255, 255, 255, 0.86)',
        fontSize: 12,
        lineHeight: 1.2,
        padding: '4px 12px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      退出全屏 · Esc
    </AmbientButton>
  );
}
