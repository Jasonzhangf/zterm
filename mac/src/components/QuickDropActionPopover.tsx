import { useEffect, useState } from 'react';
import type { Host } from '@zterm/shared';
import { TargetDeviceCapsuleBar } from './TargetDeviceCapsuleBar';

export type QuickDropActionId = 'open-remote' | 'paste-path-remote' | 'send-hub';

export interface QuickDropActionPopoverProps {
  readonly open: boolean;
  readonly mode: 'panel' | 'hub-only';
  readonly targetTitle?: string;
  readonly files: readonly File[];
  readonly hosts: readonly Host[];
  readonly busy?: boolean;
  readonly onChooseAction: (action: 'open-remote' | 'paste-path-remote') => void;
  readonly onSendToHub: (targetDeviceId: string) => void;
  readonly onCancel: () => void;
}

interface QuickDropActionDef {
  readonly id: 'open-remote' | 'paste-path-remote';
  readonly title: string;
  readonly subtitle: string;
}

const PANEL_DIRECT_ACTIONS: readonly QuickDropActionDef[] = Object.freeze([
  {
    id: 'open-remote',
    title: '发过去直接打开',
    subtitle: '上传到远端 inbox 后直接调用默认应用打开（可执行文件自动改为目录定位）',
  },
  {
    id: 'paste-path-remote',
    title: '发过去并贴路径',
    subtitle: '上传到远端 inbox 后把远端绝对路径贴入当前输入框 / 终端',
  },
]);

function summarizeDroppedFiles(files: readonly File[]): string {
  const count = files.length;
  const first = files[0]?.name || '文件';
  return count <= 1 ? first : `${first} 等 ${count} 个文件`;
}

export function QuickDropActionPopover({
  open,
  mode,
  targetTitle,
  files,
  hosts,
  busy = false,
  onChooseAction,
  onSendToHub,
  onCancel,
}: QuickDropActionPopoverProps) {
  const [pickingHubTarget, setPickingHubTarget] = useState(mode === 'hub-only');

  useEffect(() => {
    setPickingHubTarget(mode === 'hub-only');
  }, [open, mode, files]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, onCancel]);

  return (!open || files.length === 0) ? null : (
    <div
      data-testid="quick-drop-action-popover"
      role="dialog"
      aria-modal="true"
      aria-label="选择文件投递方式"
      onClick={onCancel}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1550,
        background: 'rgba(2, 6, 23, 0.56)',
        display: 'grid',
        placeItems: 'center',
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 420,
          maxWidth: '94vw',
          maxHeight: '85vh',
          overflow: 'hidden',
          boxSizing: 'border-box',
          borderRadius: 10,
          border: '1px solid var(--design-outline-strong, color-mix(in srgb, var(--shell-panelMuted) 36%, transparent))',
          background: 'var(--design-surface, var(--shell-panelSurface))',
          color: 'var(--design-text, var(--shell-panelText))',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 600 }}>
              {mode === 'hub-only' ? '传到中转站' : `投递到 ${targetTitle || '当前面板'}`}
            </div>
            <div
              data-testid="quick-drop-file-summary"
              style={{
                fontSize: 12,
                color: 'var(--design-text-muted, var(--shell-panelMuted))',
                marginTop: 3,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {summarizeDroppedFiles(files)}
            </div>
          </div>
          <button
            type="button"
            data-testid="quick-drop-cancel-btn"
            className="mac-secondary-button"
            style={{ fontSize: 12, padding: '3px 9px', minHeight: 26, flexShrink: 0 }}
            onClick={onCancel}
            disabled={busy}
          >
            取消
          </button>
        </div>

        {pickingHubTarget ? (
          <TargetDeviceCapsuleBar
            hosts={hosts}
            busy={busy}
            heading="选择接收设备（点击立即上传）"
            testIdPrefix="quick-drop-hub-target"
            onSelectTarget={onSendToHub}
            onCancel={mode === 'panel' ? () => setPickingHubTarget(false) : undefined}
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {PANEL_DIRECT_ACTIONS.map((action) => (
              <button
                key={action.id}
                type="button"
                data-testid={`quick-drop-action-${action.id}`}
                disabled={busy}
                onClick={() => onChooseAction(action.id)}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: action.id === 'open-remote'
                    ? '1px solid var(--design-outline-strong, var(--shell-panelMuted))'
                    : '1px solid var(--design-outline, color-mix(in srgb, var(--shell-panelMuted) 28%, transparent))',
                  background: action.id === 'open-remote'
                    ? 'var(--design-selected-strong, var(--shell-panelActive))'
                    : 'var(--design-surface-raised, var(--shell-panelBg))',
                  color: 'var(--design-text, var(--shell-panelText))',
                  cursor: busy ? 'wait' : 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 600 }}>{action.title}</span>
                <span style={{ fontSize: 11, color: 'var(--design-text-muted, var(--shell-panelMuted))' }}>{action.subtitle}</span>
              </button>
            ))}
            <button
              type="button"
              data-testid="quick-drop-action-send-hub"
              disabled={busy}
              onClick={() => setPickingHubTarget(true)}
              style={{
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--design-outline, color-mix(in srgb, var(--shell-panelMuted) 28%, transparent))',
                background: 'var(--design-surface-raised, var(--shell-panelBg))',
                color: 'var(--design-text, var(--shell-panelText))',
                cursor: busy ? 'wait' : 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 600 }}>传到中转站</span>
              <span style={{ fontSize: 11, color: 'var(--design-text-muted, var(--shell-panelMuted))' }}>选择全部设备或指定在线主机，一键上传到中转站</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
