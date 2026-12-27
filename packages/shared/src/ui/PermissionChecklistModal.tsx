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
        backgroundColor: 'rgba(0, 0, 0, 0.62)',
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
          borderRadius: '10px',
          padding: '20px',
          backgroundColor: 'var(--design-surface, #14171a)',
          color: 'var(--design-text, #eceef0)',
          border: '1px solid var(--design-outline, #252a30)',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <div
              style={{
                fontSize: '18px',
                fontWeight: 600,
                lineHeight: 1.3,
                color: hasLostPermissions ? 'var(--design-danger, #ee8178)' : 'var(--design-text, #eceef0)',
              }}
            >
              {hasLostPermissions ? `${platformLabel} 权限丢失 · 请立即维护` : `${platformLabel} 权限检查`}
            </div>
            <div style={{ marginTop: '4px', fontSize: '13px', lineHeight: 1.5, color: 'var(--design-text-muted, #9aa1aa)' }}>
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
              backgroundColor: summary.allGranted
                ? 'color-mix(in srgb, var(--design-success, #63c79b) 16%, transparent)'
                : 'color-mix(in srgb, var(--design-warning, #e0b35e) 16%, transparent)',
              color: summary.allGranted ? 'var(--design-success, #63c79b)' : 'var(--design-warning, #e0b35e)',
              border: `1px solid ${summary.allGranted ? 'var(--design-success, #63c79b)' : 'var(--design-warning, #e0b35e)'}`,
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
              ? 'var(--design-success, #63c79b)'
              : isLost
                ? 'var(--design-danger, #ee8178)'
                : item.status === 'checking'
                  ? 'var(--design-text-muted, #9aa1aa)'
                  : 'var(--design-warning, #e0b35e)';
            const statusBg = satisfied
              ? 'color-mix(in srgb, var(--design-success, #63c79b) 16%, transparent)'
              : isLost
                ? 'color-mix(in srgb, var(--design-danger, #ee8178) 18%, transparent)'
                : item.status === 'checking'
                  ? 'color-mix(in srgb, var(--design-text-muted, #9aa1aa) 16%, transparent)'
                  : 'color-mix(in srgb, var(--design-warning, #e0b35e) 16%, transparent)';
            const itemBorder = satisfied
              ? 'var(--design-success, #63c79b)'
              : isLost
                ? 'var(--design-danger, #ee8178)'
                : 'var(--design-outline-strong, #3b434c)';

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
                  borderRadius: '8px',
                  border: `1px solid ${itemBorder}`,
                  backgroundColor: isLost
                    ? 'color-mix(in srgb, var(--design-danger, #ee8178) 12%, var(--design-surface, #14171a))'
                    : 'var(--design-surface-raised, #1b1f24)',
                  color: 'var(--design-text, #eceef0)',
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
                  <div style={{ marginTop: '4px', fontSize: '12px', lineHeight: 1.45, color: 'var(--design-text-muted, #9aa1aa)' }}>
                    {item.description}
                  </div>
                  {!satisfied && item.detail ? (
                    <div style={{ marginTop: '4px', fontSize: '11px', lineHeight: 1.4, color: 'var(--design-danger, #ee8178)' }}>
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
                    <span style={{ fontSize: '11px', color: 'var(--design-accent, #7fa8cc)', fontWeight: 600 }}>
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
                borderRadius: '8px',
                border: '1px solid var(--design-outline-strong, #3b434c)',
                backgroundColor: 'var(--design-primary, #eceef0)',
                color: 'var(--design-on-primary, #0d0f11)',
                fontSize: '14px',
                fontWeight: 600,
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
                borderRadius: '8px',
                border: '1px solid var(--design-outline-strong, #3b434c)',
                backgroundColor: 'var(--design-primary, #eceef0)',
                color: 'var(--design-on-primary, #0d0f11)',
                fontSize: '14px',
                fontWeight: 600,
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
                borderRadius: '8px',
                border: '1px solid var(--design-outline, #252a30)',
                backgroundColor: 'var(--design-surface-raised, #1b1f24)',
                color: 'var(--design-text, #eceef0)',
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
                  borderRadius: '8px',
                  border: '1px solid var(--design-outline, #252a30)',
                  backgroundColor: 'transparent',
                  color: 'var(--design-text-muted, #9aa1aa)',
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
