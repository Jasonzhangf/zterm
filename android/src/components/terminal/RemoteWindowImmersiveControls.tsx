// @policy-table
import { useEffect } from 'react';
import { AmbientButton } from '../ambient';

function setNativeImmersiveBars(active: boolean) {
  try {
    (window as unknown as { ZTermSystemBars?: { setImmersive?: (v: boolean) => void } })
      .ZTermSystemBars?.setImmersive?.(active);
  } catch {
    // Ignore unsupported WebView bridge environments.
  }
}

export function useRemoteWindowImmersiveFullscreen(active: boolean, onExit: () => void) {
  useEffect(() => {
setNativeImmersiveBars(active);
return (!active) ? (() => { return undefined; })() : (() => {
const handleKeyDown = (event: KeyboardEvent) => {
return (event.key !== 'Escape') ? (() => { return; })() : (() => {
event.preventDefault();
event.stopImmediatePropagation();
onExit();
})();
};
window.addEventListener('keydown', handleKeyDown, true);
return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      setNativeImmersiveBars(false);
    };
})();
}, [active, onExit]);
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
