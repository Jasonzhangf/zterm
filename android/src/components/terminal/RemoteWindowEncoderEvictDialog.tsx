import {
  encoderBudgetConflictSignalChannel,
  type RemoteWindowActiveEncoderGroup,
} from '@zterm/shared';
import { useEffect, useState } from 'react';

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
  failedStreamId: string;
  maxEncoders: number;
  activeStreams: RemoteWindowActiveEncoderStreamSummary[];
  activeGroups?: ReadonlyArray<RemoteWindowActiveEncoderGroup>;
  message: string;
}

export interface RemoteWindowEncoderEvictDialogProps {
  pendingStreamId?: { readonly current: string | null };
  failedStreamId: string | null;
  onRetryAfterEvict: (failedStreamId: string, evictStreamId: string, joinGroupId?: string) => void;
}

export function RemoteWindowEncoderEvictDialog({
  pendingStreamId,
  failedStreamId,
  onRetryAfterEvict,
}: RemoteWindowEncoderEvictDialogProps) {
  const [conflict, setConflict] = useState<EncoderBudgetConflictDetail | null>(null);
  const [dismissedFailedStreamId, setDismissedFailedStreamId] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = encoderBudgetConflictSignalChannel.subscribe((detail) => {
      if (!detail || (!Array.isArray(detail.activeStreams) && !Array.isArray(detail.activeGroups))) return;
      if (detail.failedStreamId === (pendingStreamId?.current ?? failedStreamId)) {
        setConflict(detail as EncoderBudgetConflictDetail);
      }
    });
    return () => {
      unsubscribe();
    };
  }, [failedStreamId, pendingStreamId]);

  if (!conflict || conflict.failedStreamId !== failedStreamId || conflict.failedStreamId === dismissedFailedStreamId) return null;

  const activeGroups = conflict.activeGroups ?? [];
  const activeStreams = conflict.activeStreams ?? [];
  const heading = activeStreams.length === 0 && activeGroups.length > 0
    ? '可加入正在进行的串流大包'
    : '主机编码资源已满';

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
          maxWidth: 380,
          maxHeight: '85vh',
          overflowY: 'auto',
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
        <div style={{ fontSize: 15, fontWeight: 600 }}>{heading}</div>
        <div style={{ fontSize: 13, opacity: 0.82, lineHeight: 1.45 }}>
          {conflict.message || `当前主机最多支持 ${conflict.maxEncoders} 路独立编码，可加入已有大包共享画面，或下线现有串流以继续：`}
        </div>
        {activeGroups.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, opacity: 0.88 }}>
              加入正在进行的串流大包（共享画面，不断开其他设备）
            </div>
            {activeGroups.map((group) => {
              const memberNames = group.members.map((m) => m.title).filter(Boolean).join(' · ');
              return (
                <button
                  key={group.groupId}
                  type="button"
                  data-testid={`join-group-${group.groupId}`}
                  onClick={() => {
                    const retryStreamId = conflict.failedStreamId;
                    setDismissedFailedStreamId(retryStreamId);
                    onRetryAfterEvict(retryStreamId, '', group.groupId);
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: '1px solid rgba(56, 189, 248, 0.4)',
                    backgroundColor: 'rgba(56, 189, 248, 0.1)',
                    color: 'inherit',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      {group.kind === 'display' ? '全屏桌面' : group.title}
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.78, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {group.width}×{group.height} · {group.subscriberCount} 端观看
                      {memberNames ? ` · ${memberNames}` : ''}
                    </div>
                  </div>
                  <span style={{ fontSize: 12, color: '#38bdf8', fontWeight: 600, flexShrink: 0 }}>加入此大包</span>
                </button>
              );
            })}
          </div>
        ) : null}
        {activeStreams.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {activeGroups.length > 0 ? (
              <div style={{ fontSize: 12, fontWeight: 600, opacity: 0.76 }}>
                或下线现有串流
              </div>
            ) : null}
            {activeStreams.map((stream) => (
              <button
                key={stream.streamId}
                type="button"
                data-testid={`evict-stream-${stream.streamId}`}
                onClick={() => {
                  const retryStreamId = conflict.failedStreamId;
                  setDismissedFailedStreamId(retryStreamId);
                  onRetryAfterEvict(retryStreamId, stream.streamId);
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
        ) : null}
        <button
          type="button"
          onClick={() => setDismissedFailedStreamId(conflict.failedStreamId)}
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
