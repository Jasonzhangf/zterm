import {
  formatPermissionStatusLabel,
  isPermissionSatisfied,
  type PermissionChecklistSummary,
  type PermissionItemState,
} from '../domain/permission-checklist';

export interface PermissionChecklistModalProps {
  open: boolean;
  platformLabel: string;
  items: readonly PermissionItemState[];
  lostPermissionIds?: readonly string[];
  summary: PermissionChecklistSummary;
  isChecking: boolean;
  isActivatingAll: boolean;
  onRequestItem: (id: string) => void;
  onActivateAll: () => void;
  onRefresh: () => void;
  onDismiss: () => void;
  onComplete: () => void;
}

export function PermissionChecklistModal({
  open,
  platformLabel,
  items,
  lostPermissionIds = [],
  summary,
  isChecking,
  isActivatingAll,
  onRequestItem,
  onActivateAll,
  onRefresh,
  onDismiss,
  onComplete,
}: PermissionChecklistModalProps) {
  const lostSet = new Set(lostPermissionIds);
  const hasLostPermissions = lostSet.size > 0;
  return (!open) ? (null) : ((
    <div
      role="dialog"
      aria-modal="true"
      aria-label="启动权限检查"
      data-testid="permission-checklist-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        backgroundColor: 'rgba(8, 12, 20, 0.78)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '460px',
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          borderRadius: '20px',
          padding: '20px',
          backgroundColor: '#111827',
          color: '#f8fafc',
          border: '1px solid rgba(148, 163, 184, 0.24)',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.55)',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div style={{ fontSize: '18px', fontWeight: 700, lineHeight: 1.3, color: hasLostPermissions ? '#fca5a5' : '#f8fafc' }}>
              {hasLostPermissions ? `${platformLabel} 权限丢失 · 请立即维护` : `${platformLabel} 权限检查`}
            </div>
            <div style={{ marginTop: '4px', fontSize: '13px', lineHeight: 1.5, color: '#94a3b8' }}>
              {hasLostPermissions
                ? '检测到之前已授予的权限被系统收回或中断，可能导致后台冻结、视频卡顿或远程控制失效，请重新开启。'
                : '请先一次性激活所需权限，避免使用过程中频繁弹窗中断。'}
            </div>
          </div>
          <span
            data-testid="permission-checklist-progress"
            style={{
              flexShrink: 0,
              padding: '4px 10px',
              borderRadius: '999px',
              fontSize: '12px',
              fontWeight: 600,
              backgroundColor: summary.allGranted ? 'rgba(34, 197, 94, 0.16)' : 'rgba(245, 158, 11, 0.16)',
              color: summary.allGranted ? '#4ade80' : '#fbbf24',
              border: `1px solid ${summary.allGranted ? 'rgba(34, 197, 94, 0.35)' : 'rgba(245, 158, 11, 0.35)'}`,
            }}
          >
            {summary.grantedCount} / {summary.total}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            overflowY: 'auto',
            paddingRight: '2px',
          }}
        >
          {items.map((item) => {
            const satisfied = isPermissionSatisfied(item.status);
            const isLost = !satisfied && lostSet.has(item.id);
            const statusColor = satisfied
              ? '#4ade80'
              : isLost
                ? '#f87171'
                : item.status === 'checking'
                  ? '#94a3b8'
                  : '#fbbf24';
            const statusBg = satisfied
              ? 'rgba(34, 197, 94, 0.14)'
              : isLost
                ? 'rgba(239, 68, 68, 0.18)'
                : item.status === 'checking'
                  ? 'rgba(148, 163, 184, 0.14)'
                  : 'rgba(245, 158, 11, 0.14)';

            return (
              <button
                key={item.id}
                type="button"
                data-testid={`permission-item-${item.id}`}
                data-status={item.status}
                data-lost={isLost ? 'true' : 'false'}
                disabled={satisfied || item.requesting || isActivatingAll}
                onClick={() => onRequestItem(item.id)}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  padding: '12px 14px',
                  borderRadius: '14px',
                  border: `1px solid ${satisfied ? 'rgba(34, 197, 94, 0.28)' : isLost ? 'rgba(239, 68, 68, 0.55)' : 'rgba(245, 158, 11, 0.32)'}`,
                  backgroundColor: satisfied ? 'rgba(15, 23, 42, 0.6)' : isLost ? 'rgba(69, 10, 10, 0.45)' : 'rgba(30, 41, 59, 0.85)',
                  color: '#f8fafc',
                  cursor: satisfied || item.requesting || isActivatingAll ? 'default' : 'pointer',
                  opacity: item.requesting ? 0.78 : 1,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span
                      style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '999px',
                        backgroundColor: statusColor,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ fontSize: '14px', fontWeight: 600 }}>{item.title}</span>
                  </div>
                  <div style={{ marginTop: '4px', fontSize: '12px', lineHeight: 1.45, color: '#94a3b8' }}>
                    {item.description}
                  </div>
                  {!satisfied && item.detail ? (
                    <div style={{ marginTop: '4px', fontSize: '11px', lineHeight: 1.4, color: '#fca5a5' }}>
                      {item.detail}
                    </div>
                  ) : null}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', flexShrink: 0 }}>
                  <span
                    style={{
                      padding: '3px 8px',
                      borderRadius: '999px',
                      fontSize: '11px',
                      fontWeight: 600,
                      color: statusColor,
                      backgroundColor: statusBg,
                    }}
                  >
                    {isLost ? '权限已丢失' : formatPermissionStatusLabel(item.status, item.requesting)}
                  </span>
                  {!satisfied && item.status !== 'checking' ? (
                    <span style={{ fontSize: '11px', color: '#60a5fa', fontWeight: 600 }}>
                      {item.requesting ? '等待审批…' : '点击申请'}
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '2px' }}>
          {summary.allGranted ? (
            <button
              type="button"
              data-testid="permission-checklist-complete"
              onClick={onComplete}
              style={{
                width: '100%',
                minHeight: '44px',
                borderRadius: '12px',
                border: 'none',
                backgroundColor: '#22c55e',
                color: '#052e16',
                fontSize: '14px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              全部权限已就绪，开始使用
            </button>
          ) : (
            <button
              type="button"
              data-testid="permission-checklist-activate-all"
              disabled={isActivatingAll || isChecking}
              onClick={onActivateAll}
              style={{
                width: '100%',
                minHeight: '44px',
                borderRadius: '12px',
                border: 'none',
                backgroundColor: '#3b82f6',
                color: '#ffffff',
                fontSize: '14px',
                fontWeight: 700,
                cursor: isActivatingAll || isChecking ? 'wait' : 'pointer',
                opacity: isActivatingAll || isChecking ? 0.72 : 1,
              }}
            >
              {isActivatingAll
                ? '正在依次申请权限…'
                : `一键依次激活（剩余 ${summary.pendingCount} 项）`}
            </button>
          )}

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              data-testid="permission-checklist-refresh"
              disabled={isChecking || isActivatingAll}
              onClick={onRefresh}
              style={{
                flex: 1,
                minHeight: '38px',
                borderRadius: '10px',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                backgroundColor: 'rgba(30, 41, 59, 0.7)',
                color: '#e2e8f0',
                fontSize: '13px',
                fontWeight: 600,
                cursor: isChecking || isActivatingAll ? 'wait' : 'pointer',
              }}
            >
              {isChecking ? '检测中…' : '重新检测'}
            </button>
            {!summary.allGranted ? (
              <button
                type="button"
                data-testid="permission-checklist-dismiss"
                onClick={onDismiss}
                style={{
                  flex: 1,
                  minHeight: '38px',
                  borderRadius: '10px',
                  border: '1px solid rgba(148, 163, 184, 0.2)',
                  backgroundColor: 'transparent',
                  color: '#94a3b8',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                稍后处理
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  ));
}
