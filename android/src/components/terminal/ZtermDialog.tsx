// @policy-table
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AmbientButton, MinimalIcon } from '../ambient';

export type ZtermDialogTone = 'info' | 'success' | 'warning' | 'error';

export interface ZtermDialogProps {
  open: boolean;
  tone?: ZtermDialogTone;
  title: string;
  message?: ReactNode;
  detail?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  busy?: boolean;
  showCancel?: boolean;
  autoDismissMs?: number;
  onCancel?: () => void;
  onConfirm?: () => void;
}

const toneAccent: Record<ZtermDialogTone, string> = {
  info: 'var(--zterm-dialog-info, var(--zterm-panel-accent, #38d47d))',
  success: 'var(--zterm-dialog-success, var(--zterm-panel-accent, #38d47d))',
  warning: 'var(--zterm-dialog-warning, #ffb454)',
  error: 'var(--zterm-dialog-error, var(--zterm-panel-danger, #ff7a86))',
};

const toneSoftBackground: Record<ZtermDialogTone, string> = {
  info: 'var(--zterm-dialog-info-soft, rgba(56,212,125,0.14))',
  success: 'var(--zterm-dialog-success-soft, rgba(56,212,125,0.14))',
  warning: 'var(--zterm-dialog-warning-soft, rgba(255,180,84,0.13))',
  error: 'var(--zterm-dialog-error-soft, rgba(255,122,134,0.14))',
};

const toneBorder: Record<ZtermDialogTone, string> = {
  info: 'var(--zterm-dialog-info-border, rgba(56,212,125,0.38))',
  success: 'var(--zterm-dialog-success-border, rgba(56,212,125,0.38))',
  warning: 'var(--zterm-dialog-warning-border, rgba(255,180,84,0.34))',
  error: 'var(--zterm-dialog-error-border, rgba(255,122,134,0.38))',
};

function ToneGlyph({ tone }: { tone: ZtermDialogTone }) {
  const iconName = tone === 'info' ? 'info' : tone === 'success' ? 'check' : tone === 'warning' ? 'warning' : 'danger';
  return <MinimalIcon name={iconName} size={20} />;
}

export function ZtermDialog({
  open,
  tone = 'info',
  title,
  message,
  detail,
  confirmLabel = '好的',
  cancelLabel = '取消',
  busy = false,
  showCancel = false,
  autoDismissMs,
  onCancel,
  onConfirm,
}: ZtermDialogProps) {
const panelRef = useRef<HTMLDivElement | null>(null);
const triggerRef = useRef<Element | null>(null);
const [rendered, setRendered] = useState(open);
const [closing, setClosing] = useState(false);
useEffect(() => {
return (!open || !autoDismissMs || autoDismissMs <= 0) ? (() => {
      return;
    })() : (() => {
const handle = window.setTimeout(() => {
      onConfirm?.();
    }, autoDismissMs);
return () => window.clearTimeout(handle);
})();
}, [autoDismissMs, onConfirm, open]);
useEffect(() => {
return (open) ? (() => {
      triggerRef.current = document.activeElement;
      setClosing(false);
      setRendered(true);
      return;
    })() : (!rendered) ? (() => {
      return;
    })() : (() => {
setClosing(true);
const handle = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 150);
return () => window.clearTimeout(handle);
})();
}, [open, rendered]);
useEffect(() => {
return (!open || !rendered) ? (() => {
      return;
    })() : (() => {
panelRef.current?.focus({ preventScroll: true });
const previousTrigger = triggerRef.current;
return () => {
      ((previousTrigger instanceof HTMLElement) ? (() => {
        previousTrigger.focus({ preventScroll: true });
      })() : undefined);
    };
})();
}, [open, rendered]);
useEffect(() => {
return (!open || !rendered) ? (() => {
      return;
    })() : (() => {
const handleKeyDown = (event: KeyboardEvent) => {
return (event.key === 'Escape') ? (() => {
        event.preventDefault();
        event.stopPropagation();
        ((!busy) ? (() => {
          onCancel?.();
        })() : undefined);
        return;
      })() : (event.key !== 'Tab') ? (() => {
        return;
      })() : (() => {
const panel = panelRef.current;
return (!panel) ? (() => {
        return;
      })() : (() => {
const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href]',
      ));
return (focusable.length === 0) ? (() => {
        event.preventDefault();
        panel.focus();
        return;
      })() : (() => {
const first = focusable[0]!;
const last = focusable[focusable.length - 1]!;
const active = document.activeElement;
return (event.shiftKey && (active === first || active === panel)) ? (() => {
        event.preventDefault();
        last.focus();
        return;
      })() : (!event.shiftKey && (active === panel || active === first)) ? (() => {
        event.preventDefault();
        first.focus();
        return;
      })() : (() => {
((!event.shiftKey && active === last) ? (() => {
        event.preventDefault();
        first.focus();
      })() : undefined);
})();
})();
})();
})();
};
document.addEventListener('keydown', handleKeyDown, true);
return () => document.removeEventListener('keydown', handleKeyDown, true);
})();
}, [busy, onCancel, open, rendered]);
return (!rendered) ? (() => {
    return null;
  })() : (() => {
const accent = toneAccent[tone];
const handleConfirm = () => {
return (busy) ? (() => {
      return;
    })() : (() => {
onConfirm?.();
})();
};
const handleCancel = () => {
return (busy) ? (() => {
      return;
    })() : (() => {
onCancel?.();
})();
};
const dialog = (
    <div
        data-testid="zterm-dialog"
        data-tone={tone}
        data-state={closing ? 'closing' : 'open'}
        role="presentation"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 240,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '18px',
          backgroundColor: 'var(--zterm-sheet-overlay, rgba(8, 12, 20, 0.62))',
          animation: closing
            ? 'ztermDialogExit 150ms ease-in forwards'
            : 'ztermDialogFade 160ms ease-out',
        }}
        onPointerDown={(event) => {
          ((event.target === event.currentTarget) ? (() => {
            handleCancel();
          })() : undefined);
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          data-testid="zterm-dialog-panel"
          ref={panelRef}
          tabIndex={-1}
          style={{
            width: 'min(100%, 360px)',
            borderRadius: '18px',
            padding: '20px',
            boxSizing: 'border-box',
            background: 'var(--zterm-panel-bg, #101622)',
            color: 'var(--zterm-panel-text, #f5f7fb)',
            border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.14))',
            boxShadow: 'var(--zterm-settings-shadow)',
            animation: closing
              ? 'ztermDialogPanelExit 150ms ease-in forwards'
              : 'ztermDialogPop 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <div
              aria-hidden="true"
              data-testid="zterm-dialog-glyph"
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: toneSoftBackground[tone],
                border: `1px solid ${toneBorder[tone]}`,
                color: accent,
                fontSize: '18px',
                fontWeight: 900,
                lineHeight: 1,
                flexShrink: 0,
              }}
            >
              {busy ? (
                <span
                  style={{
                    width: '18px',
                    height: '18px',
                    borderRadius: '50%',
                    border: `2px solid ${toneBorder[tone]}`,
                    borderTopColor: accent,
                    animation: 'ztermDialogSpin 700ms linear infinite',
                  }}
                />
              ) : <ToneGlyph tone={tone} />}
            </div>
          <div
            style={{
              fontSize: '16px',
              fontWeight: 800,
              lineHeight: 1.35,
              color: 'var(--zterm-panel-text, #f5f7fb)',
            }}
          >
            {title}
          </div>
        </div>
        {message ? (
          <div
            data-testid="zterm-dialog-message"
            style={{
              marginTop: '14px',
              fontSize: '14px',
              lineHeight: 1.55,
              color: 'var(--zterm-panel-text, #f5f7fb)',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {message}
          </div>
        ) : null}
        {detail ? (
          <div
            data-testid="zterm-dialog-detail"
            style={{
              marginTop: '10px',
              padding: '10px 12px',
              borderRadius: '10px',
              background: 'var(--zterm-panel-surface, rgba(255,255,255,0.04))',
              border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.10))',
              fontSize: '12px',
              lineHeight: 1.5,
              color: 'var(--zterm-panel-muted, #aab4c8)',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            }}
          >
            {detail}
          </div>
        ) : null}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '10px',
            marginTop: '18px',
          }}
        >
          {showCancel ? (
            <AmbientButton
              type="button"
              aria-label={cancelLabel}
              data-testid="zterm-dialog-cancel"
              onClick={handleCancel}
              disabled={busy}
              style={{
                minHeight: '40px',
                padding: '0 16px',
                border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.16))',
                borderRadius: '12px',
                background: 'transparent',
                color: 'var(--zterm-panel-muted, #aab4c8)',
                fontSize: '14px',
                fontWeight: 800,
                opacity: busy ? 0.55 : 1,
              }}
            >
              {cancelLabel}
            </AmbientButton>
          ) : null}
          <AmbientButton
            type="button"
            aria-label={confirmLabel}
            data-testid="zterm-dialog-confirm"
            onClick={handleConfirm}
            disabled={busy}
            style={{
              minHeight: '40px',
              padding: '0 18px',
              border: `1px solid ${toneBorder[tone]}`,
              borderRadius: '12px',
              background: 'var(--zterm-panel-active, var(--zterm-skeu-material))',
              color: accent,
              fontSize: '14px',
              fontWeight: 900,
              opacity: busy ? 0.55 : 1,
            }}
          >
            {confirmLabel}
          </AmbientButton>
        </div>
      </div>
    </div>
  );
return createPortal(dialog, document.body);
})();
}
