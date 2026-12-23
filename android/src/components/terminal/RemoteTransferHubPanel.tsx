// @policy-table
import { useState } from 'react';
import { DeviceClipboardPlugin } from '../../plugins/DeviceClipboardPlugin';
import { RemoteWindowIcon } from './remote-window-icons';

export interface StagedTransferHubItem {
  readonly id: string;
  readonly kind: 'text' | 'image' | 'file';
  readonly label: string;
  readonly text?: string;
  readonly file?: File;
  readonly previewUrl?: string;
  readonly status: 'staged' | 'sending' | 'done' | 'error';
  readonly error?: string;
}

export interface RemoteTransferHubPanelProps {
  items: readonly StagedTransferHubItem[];
  onPickImage?: () => void;
  onPickFile?: () => void;
  onOpenFileHub?: () => void;
  onPushItemToFileHub?: (item: StagedTransferHubItem) => void;
  onAddTextItem: (text: string) => void;
  onSendItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
  onClearItems: () => void;
  onClose: () => void;
}

export function RemoteTransferHubPanel({
  items,
  onPickImage,
  onPickFile,
  onOpenFileHub,
  onPushItemToFileHub,
  onAddTextItem,
  onSendItem,
  onRemoveItem,
  onClearItems,
  onClose,
}: RemoteTransferHubPanelProps) {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const handleReadClipboard = async () => {
    setStatusMessage(null);
    try {
      let text = '';
      try {
        const res = await DeviceClipboardPlugin.readText();
        text = res.value;
      } catch {
        for (let __policyOnce1 = (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') ? 1 : 0; __policyOnce1-- > 0;) {
          text = await navigator.clipboard!.readText!();
        }
      }
      for (let __policyOnce2 = (!text.trim()) ? 1 : 0; __policyOnce2-- > 0;) {
        setStatusMessage('系统剪贴板暂无文字，可从系统超级中转站直接拖入图片/文件/文本');
        return;
      }
      onAddTextItem(text);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : '读取剪贴板失败');
    }
  };

  return (
    <div
      data-testid="remote-transfer-hub-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: 8,
        borderRadius: 12,
        border: '1px solid var(--zterm-panel-border)',
        background: 'color-mix(in srgb, var(--zterm-panel-surface) 92%, transparent)',
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <strong style={{ fontSize: 12 }}>中转站（支持系统拖入 / 暂存重发）</strong>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {items.length > 0 ? (
            <button
              type="button"
              data-testid="remote-transfer-hub-clear"
              onClick={onClearItems}
              style={{
                border: '1px solid var(--zterm-panel-border)',
                borderRadius: 8,
                background: 'transparent',
                color: 'var(--zterm-panel-muted)',
                fontSize: 11,
                padding: '2px 7px',
                cursor: 'pointer',
              }}
            >
              清空
            </button>
          ) : null}
          <button
            type="button"
            aria-label="关闭中转站"
            onClick={onClose}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--zterm-panel-muted)',
              fontSize: 14,
              padding: '0 6px',
              cursor: 'pointer',
            }}
          >
            ×
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        <button
          type="button"
          data-testid="remote-transfer-hub-paste-text"
          onClick={() => { void handleReadClipboard(); }}
          style={{
            border: '1px solid var(--zterm-panel-border)',
            borderRadius: 8,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            fontSize: 11,
            fontWeight: 600,
            padding: '4px 9px',
            cursor: 'pointer',
          }}
        >
          读剪贴板文本
        </button>
        {onPickImage ? (
          <button
            type="button"
            data-testid="remote-transfer-hub-pick-image"
            onClick={onPickImage}
            style={{
              border: '1px solid var(--zterm-panel-border)',
              borderRadius: 8,
              background: 'var(--zterm-panel-bg)',
              color: 'var(--zterm-panel-text)',
              fontSize: 11,
              fontWeight: 600,
              padding: '4px 9px',
              cursor: 'pointer',
            }}
          >
            + 图片
          </button>
        ) : null}
        {onPickFile ? (
          <button
            type="button"
            data-testid="remote-transfer-hub-pick-file"
            onClick={onPickFile}
            style={{
              border: '1px solid var(--zterm-panel-border)',
              borderRadius: 8,
              background: 'var(--zterm-panel-bg)',
              color: 'var(--zterm-panel-text)',
              fontSize: 11,
              fontWeight: 600,
              padding: '4px 9px',
              cursor: 'pointer',
            }}
          >
            + 文件
          </button>
        ) : null}
        {onOpenFileHub ? (
          <button
            type="button"
            data-testid="remote-transfer-hub-open-file-hub"
            onClick={onOpenFileHub}
            style={{
              border: '1px solid var(--zterm-panel-border)',
              borderRadius: 8,
              background: 'var(--zterm-panel-bg)',
              color: 'var(--zterm-panel-text)',
              fontSize: 11,
              fontWeight: 600,
              padding: '4px 9px',
              cursor: 'pointer',
            }}
          >
            跨端 File Hub
          </button>
        ) : null}
      </div>

      {statusMessage ? (
        <span style={{ fontSize: 11, color: 'var(--zterm-panel-muted)' }}>{statusMessage}</span>
      ) : null}

      {items.length === 0 ? (
        <span style={{ fontSize: 11, color: 'var(--zterm-panel-muted)' }}>
          可直接从系统超级中转站拖入文本、图片或文件到此窗口自动传输。
        </span>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 140, overflowY: 'auto' }}>
          {items.map((item) => (
            <div
              key={item.id}
              data-testid={`remote-transfer-hub-item-${item.id}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 6px',
                borderRadius: 8,
                border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 75%, transparent)',
                background: 'var(--zterm-panel-bg)',
                minWidth: 0,
              }}
            >
              {item.previewUrl ? (
                <img
                  src={item.previewUrl}
                  alt={item.label}
                  style={{ width: 24, height: 24, borderRadius: 4, objectFit: 'cover', flexShrink: 0 }}
                />
              ) : (
                <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, color: 'var(--zterm-panel-muted)' }}>
                  <RemoteWindowIcon name={item.kind === 'text' ? 'file-text' : 'file'} size={14} />
                </span>
              )}
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: 11,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={item.label}
              >
                {item.label}
              </span>
              <span style={{ fontSize: 10, color: item.status === 'error' ? '#f87171' : 'var(--zterm-panel-muted)', flexShrink: 0 }}>
                {item.status === 'sending' ? '发送中' : item.status === 'done' ? '已发送' : item.status === 'error' ? '失败' : '就绪'}
              </span>
              <button
                type="button"
                disabled={item.status === 'sending'}
                onClick={() => onSendItem(item.id)}
                style={{
                  border: '1px solid var(--zterm-panel-border)',
                  borderRadius: 6,
                  background: 'var(--zterm-panel-surface)',
                  color: 'inherit',
                  fontSize: 11,
                  padding: '2px 7px',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                发送
              </button>
              {onPushItemToFileHub ? (
                <button
                  type="button"
                  data-testid={`remote-transfer-hub-to-file-hub-${item.id}`}
                  onClick={() => onPushItemToFileHub(item)}
                  style={{
                    border: '1px solid var(--zterm-panel-border)',
                    borderRadius: 6,
                    background: 'var(--zterm-panel-surface)',
                    color: 'inherit',
                    fontSize: 11,
                    padding: '2px 7px',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  存到 Hub
                </button>
              ) : null}
              <button
                type="button"
                aria-label={`移除中转项 ${item.label}`}
                onClick={() => onRemoveItem(item.id)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--zterm-panel-muted)',
                  fontSize: 13,
                  padding: '0 4px',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
