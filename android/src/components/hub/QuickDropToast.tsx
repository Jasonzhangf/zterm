// @policy-pep: React toast view shell.
import { useEffect } from 'react';

export interface QuickDropToastState {
  readonly message: string;
  readonly tone: 'info' | 'success' | 'error';
  readonly autoHideMs?: number;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export interface QuickDropToastProps {
  readonly toast: QuickDropToastState | null;
  readonly onDismiss: (message: string) => void;
}

export function QuickDropToast({ toast, onDismiss }: QuickDropToastProps) {
  useEffect(() => {
    const autoHideMs = toast?.autoHideMs ?? 4500;
    if (!toast || autoHideMs <= 0) return;
    const msg = toast.message;
    const timer = setTimeout(() => onDismiss(msg), autoHideMs);
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);

  const hasAction = Boolean(toast?.actionLabel && toast?.onAction);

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
        borderRadius: 8,
        fontSize: 13,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        color: 'var(--design-text, var(--zterm-panel-text))',
        background: 'var(--design-surface-raised, var(--zterm-panel-surface))',
        border: toast.tone === 'error'
          ? '1px solid var(--design-danger, var(--zterm-settings-danger))'
          : toast.tone === 'success'
            ? '1px solid var(--design-success, var(--zterm-settings-success))'
            : '1px solid var(--design-outline-strong, var(--zterm-panel-border))',
        boxSizing: 'border-box',
        pointerEvents: hasAction ? 'auto' : 'none',
      }}
    >
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{toast.message}</span>
      {hasAction ? (
        <button
          type="button"
          data-testid="quick-drop-toast-action"
          onClick={() => {
            const action = toast.onAction;
            const msg = toast.message;
            onDismiss(msg);
            action?.();
          }}
          style={{
            flexShrink: 0,
            minHeight: 30,
            padding: '0 10px',
            borderRadius: 6,
            border: '1px solid var(--design-outline-strong, var(--zterm-panel-border))',
            background: 'var(--design-selected-strong, var(--zterm-panel-active))',
            color: 'var(--design-text, var(--zterm-panel-text))',
            fontSize: 12,
            fontWeight: 600,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          {toast.actionLabel}
        </button>
      ) : null}
    </div>
  );
}
