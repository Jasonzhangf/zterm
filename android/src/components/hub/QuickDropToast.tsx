// @policy-table
import { useEffect } from 'react';

export interface QuickDropToastProps {
  readonly toast: { readonly message: string; readonly tone: 'info' | 'success' | 'error'; readonly autoHideMs?: number } | null;
  readonly onDismiss: (message: string) => void;
}

export function QuickDropToast({ toast, onDismiss }: QuickDropToastProps) {
  useEffect(() => {
    const autoHideMs = toast?.autoHideMs ?? 4500;
    return (!toast || autoHideMs <= 0) ? undefined : (() => {
      const msg = toast.message;
      const timer = setTimeout(() => onDismiss(msg), autoHideMs);
      return () => clearTimeout(timer);
    })();
  }, [toast, onDismiss]);

  return (!toast) ? null : (
    <div
      data-testid="quick-drop-status-toast"
      style={{
        position: 'fixed',
        bottom: 84,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 1300,
        maxWidth: 'min(92vw, 420px)',
        padding: '10px 14px',
        borderRadius: 12,
        fontSize: 13,
        fontWeight: 600,
        color: '#f8fafc',
        background: toast.tone === 'error'
          ? 'rgba(185, 28, 28, 0.94)'
          : toast.tone === 'success'
            ? 'rgba(21, 128, 61, 0.94)'
            : 'rgba(30, 41, 59, 0.94)',
        border: '1px solid rgba(255,255,255,0.16)',
        boxShadow: '0 10px 28px rgba(0,0,0,0.42)',
        pointerEvents: 'none',
      }}
    >
      {toast.message}
    </div>
  );
}
