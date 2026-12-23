// @policy-table
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AmbientButton } from '../ambient';

type Corner = 'bottom-left' | 'bottom-right';
type MenuAction = { id: string; label: string; run: () => void };

const CORNER_POSITION: Record<Corner, CSSProperties> = {
  'bottom-left': { bottom: 6, left: 6, alignItems: 'flex-start' },
  'bottom-right': { bottom: 6, right: 6, alignItems: 'flex-end' },
};

export interface TerminalCornerActionsProps {
  bottomOffsetPx?: number;
  onOpenTools: () => void;
  onOpenFileBrowser: () => void;
  onOpenFileHub?: () => void;
  onOpenClipboardHub?: () => void;
  toolsContent?: ReactNode;
  onRequestScreenshot?: () => void;
  onToggleKeyboard: () => void;
}

export function TerminalCornerActions({
  bottomOffsetPx = 0,
  onOpenTools,
  onOpenFileBrowser,
  onOpenFileHub,
  onOpenClipboardHub,
  toolsContent,
  onRequestScreenshot,
  onToggleKeyboard,
}: TerminalCornerActionsProps) {
  const [openCorner, setOpenCorner] = useState<Corner | null>(null);
  const triggerRefs = useRef<Partial<Record<Corner, HTMLButtonElement | null>>>({});

  useEffect(() => {
return (!openCorner) ? (() => { return; })() : (() => {
const dismiss = (event: KeyboardEvent) => {
return (event.key !== 'Escape') ? (() => { return; })() : (() => {
event.preventDefault();
event.stopPropagation();
setOpenCorner(null);
triggerRefs.current[openCorner]?.focus();
})();
};
document.addEventListener('keydown', dismiss, true);
return () => document.removeEventListener('keydown', dismiss, true);
})();
}, [openCorner]);

  useEffect(() => {
return (!openCorner) ? (() => { return; })() : (() => {
const dismissOutside = (event: PointerEvent) => {
const target = event.target as HTMLElement | null;
return (target?.closest('[data-terminal-corner-control="true"]')) ? (() => { return; })() : (() => {
setOpenCorner(null);
})();
};
document.addEventListener('pointerdown', dismissOutside, true);
return () => document.removeEventListener('pointerdown', dismissOutside, true);
})();
}, [openCorner]);

  const actions: Record<Corner, MenuAction[]> = {
    'bottom-left': [
      ...(onOpenFileHub ? [{ id: 'file-hub', label: '文件中转站', run: onOpenFileHub }] : []),
      ...(onOpenClipboardHub ? [{ id: 'clipboard-hub', label: '剪贴板与短语', run: onOpenClipboardHub }] : []),
      { id: 'file-browser', label: '文件浏览器', run: onOpenFileBrowser },
      ...(!toolsContent ? [{ id: 'tools', label: '文件与工具', run: onOpenTools }] : []),
      ...(!toolsContent && onRequestScreenshot
        ? [{ id: 'screenshot', label: '截图', run: onRequestScreenshot }]
        : []),
    ],
    'bottom-right': [{ id: 'keyboard', label: '打开或关闭输入', run: onToggleKeyboard }],
  };

  const labels: Record<Corner, string> = {
    'bottom-left': '工具',
    'bottom-right': '输入',
  };

  return (
    <div
      data-testid="terminal-corner-actions"
      style={{ position: 'absolute', inset: 0, bottom: bottomOffsetPx, zIndex: 30, pointerEvents: 'none' }}
    >
      {(Object.keys(CORNER_POSITION) as Corner[]).map((corner) => (
        <div
          key={corner}
          data-terminal-corner-control="true"
          style={{
            position: 'absolute',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            pointerEvents: 'auto',
            ...CORNER_POSITION[corner],
          }}
        >
          {corner === 'bottom-left' && toolsContent ? (
            <div
              role="region"
              aria-label="工具面板"
              aria-hidden={openCorner !== corner}
              style={{
                display: openCorner === corner ? 'block' : 'none',
                width: 'min(300px, calc(100vw - 24px))',
                maxHeight: 'min(48dvh, 420px)',
                overflow: 'auto',
                borderRadius: 16,
                background: 'var(--zterm-panel-surface)',
                color: 'var(--zterm-panel-text)',
                border: '1px solid var(--zterm-panel-border)',
                boxShadow: 'var(--zterm-settings-shadow)',
                backdropFilter: 'blur(12px)',
              }}
            >
              {toolsContent}
            </div>
          ) : null}
          {openCorner === corner ? (
            <div
              role="menu"
              aria-label={`${labels[corner]}操作`}
              style={{
                display: 'grid',
                gap: 4,
                maxWidth: 'min(220px, calc(100vw - 72px))',
                padding: 6,
                borderRadius: 14,
                background: 'var(--zterm-panel-surface)',
                color: 'var(--zterm-panel-text)',
                border: '1px solid var(--zterm-panel-border)',
                boxShadow: 'var(--zterm-settings-shadow)',
                backdropFilter: 'blur(12px)',
              }}
            >
              {actions[corner].map((action) => (
                <AmbientButton
                  key={action.id}
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setOpenCorner(null);
                    action.run();
                  }}
                  style={{ minHeight: 44, justifyContent: 'flex-start', whiteSpace: 'nowrap' }}
                >
                  {action.label}
                </AmbientButton>
              ))}
            </div>
          ) : null}
          <AmbientButton
            ref={(element) => { triggerRefs.current[corner] = element; }}
            type="button"
            aria-label={labels[corner]}
            aria-expanded={openCorner === corner}
            aria-haspopup={corner === 'bottom-right' ? undefined : 'menu'}
            onClick={() => {
return (corner === 'bottom-right') ? (() => {
                onToggleKeyboard();
                setOpenCorner(null);
                return;
              })() : (() => {
setOpenCorner((current) => current === corner ? null : corner);
})();
}}
            style={{ minWidth: 44, minHeight: 44, padding: '0 11px', borderRadius: 14, fontSize: 12, fontWeight: 850 }}
          >
            {corner === 'bottom-left' ? '工具' : '输入'}
          </AmbientButton>
        </div>
      ))}
    </div>
  );
}
