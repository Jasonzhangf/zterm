import { useEffect, useState } from 'react';
import { setPendingRemoteWindowEvictStreamId } from '../../lib/remote-window-message-runtime';

export interface RemoteWindowActiveEncoderStreamSummary {
  streamId: string;
  targetId: string;
  targetTitle: string;
  width: number;
  height: number;
  subscriberCount: number;
  isDesktop: boolean;
}

export interface EncoderBudgetConflictDetail {
  maxEncoders: number;
  activeStreams: RemoteWindowActiveEncoderStreamSummary[];
  message: string;
}

export interface RemoteWindowEncoderEvictDialogProps {
  onRetryAfterEvict: () => void;
}

export function RemoteWindowEncoderEvictDialog({
  onRetryAfterEvict,
}: RemoteWindowEncoderEvictDialogProps) {
  const [conflict, setConflict] = useState<EncoderBudgetConflictDetail | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onConflict = (event: Event) => {
      const detail = (event as CustomEvent<EncoderBudgetConflictDetail>).detail;
      if (detail && Array.isArray(detail.activeStreams)) {
        setConflict(detail);
      }
    };
    window.addEventListener('zterm-rw-encoder-budget-conflict', onConflict);
    return () => window.removeEventListener('zterm-rw-encoder-budget-conflict', onConflict);
  }, []);

  if (!conflict) return null;

  return (
    <div
      data-testid="remote-window-encoder-evict-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="主机编码资源冲突"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        backgroundColor: 'rgba(0, 0, 0, 0.62)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 360,
          borderRadius: 16,
          padding: 16,
          backgroundColor: 'var(--zterm-panel-bg, #161b22)',
          border: '1px solid var(--zterm-panel-border, rgba(148,163,184,0.22))',
          color: 'var(--zterm-panel-text, #f8fafc)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>主机编码资源已满</div>
        <div style={{ fontSize: 13, opacity: 0.82, lineHeight: 1.45 }}>
          {conflict.message || `当前主机最多支持 ${conflict.maxEncoders} 路独立编码，请选择要下线的串流以继续：`}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {conflict.activeStreams.map((stream) => (
            <button
              key={stream.streamId}
              type="button"
              data-testid={`evict-stream-${stream.streamId}`}
              onClick={() => {
                setPendingRemoteWindowEvictStreamId(stream.streamId);
                setConflict(null);
                onRetryAfterEvict();
              }}
              style={{
                width: '100%',
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 10,
                border: '1px solid var(--zterm-panel-border, rgba(148,163,184,0.24))',
                backgroundColor: 'rgba(255,255,255,0.05)',
                color: 'inherit',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {stream.isDesktop ? '全屏桌面' : stream.targetTitle}
                </div>
                <div style={{ fontSize: 11, opacity: 0.72 }}>
                  {stream.width}×{stream.height} · {stream.subscriberCount} 端观看
                </div>
              </div>
              <span style={{ fontSize: 12, color: '#f87171', fontWeight: 600 }}>下线此路</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setConflict(null)}
          style={{
            width: '100%',
            padding: '8px 12px',
            borderRadius: 10,
            border: '1px solid var(--zterm-panel-border, rgba(148,163,184,0.2))',
            backgroundColor: 'transparent',
            color: 'inherit',
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          取消
        </button>
      </div>
    </div>
  );
}
