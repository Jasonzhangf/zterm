// @policy-pep: React view shell; target options come from quick-hub-client.
import { AmbientButton } from '../ambient';
import type { HubTargetOption } from '../../lib/quick-hub-client';
export type { HubTargetOption };

export interface HubTargetCapsuleBarProps {
  readonly targets: readonly HubTargetOption[];
  readonly lastTargetId: string;
  readonly title?: string;
  readonly busy?: boolean;
  readonly testId?: string;
  readonly onSelectTarget: (targetId: string) => void;
  readonly onCancel?: () => void;
}

export function HubTargetCapsuleBar({
  targets,
  lastTargetId,
  title = '选择发送目标（点一下立即发送）',
  busy = false,
  testId = 'hub-target-capsule-bar',
  onSelectTarget,
  onCancel,
}: HubTargetCapsuleBarProps) {
  return (
    <div
      data-testid={testId}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        borderRadius: 8,
        boxSizing: 'border-box',
        minWidth: 0,
        maxWidth: '100%',
        overflow: 'hidden',
        background: 'var(--design-surface-raised, var(--zterm-panel-surface))',
        border: '1px solid var(--design-outline, var(--zterm-panel-border))',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--design-text, var(--zterm-panel-text))', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {title}
        </span>
        {onCancel ? (
          <AmbientButton
            type="button"
            variant="option"
            data-testid={`${testId}-cancel`}
            disabled={busy}
            onClick={onCancel}
            style={{
              minHeight: 28,
              padding: '0 8px',
              borderRadius: 6,
              fontSize: 12,
              flexShrink: 0,
            }}
          >
            取消
          </AmbientButton>
        ) : null}
      </div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          alignItems: 'center',
          minWidth: 0,
          maxWidth: '100%',
        }}
      >
        {targets.map((target) => {
          const isLast = target.id === lastTargetId;
          const isHub = Boolean(target.isHub) || target.id === 'all';
          const isOnline = target.online !== false;
          const dotColor = isOnline
            ? 'var(--design-success, var(--zterm-settings-success))'
            : 'var(--design-neutral, var(--zterm-panel-muted))';
          const subLabel = isHub ? '对方自拉' : (isOnline ? '' : '离线');
          return (
            <AmbientButton
              key={target.id}
              type="button"
              variant="option"
              selected={isLast}
              data-testid={`hub-target-capsule-${target.id}`}
              data-last-target={isLast ? 'true' : undefined}
              data-online={isOnline ? 'true' : 'false'}
              disabled={busy}
              onClick={() => onSelectTarget(target.id)}
              style={{
                minHeight: 34,
                maxWidth: '100%',
                minWidth: 0,
                padding: '0 12px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                backgroundColor: isLast
                  ? 'var(--design-selected-strong, var(--zterm-panel-active))'
                  : 'var(--design-surface, var(--zterm-panel-surface))',
                color: 'var(--design-text, var(--zterm-panel-text))',
                border: isLast
                  ? '1px solid var(--design-outline-strong, var(--zterm-panel-border))'
                  : '1px solid var(--design-outline, var(--zterm-panel-border))',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
              }}
            >
              {isHub ? null : (
                <span
                  aria-hidden="true"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    background: dotColor,
                    flexShrink: 0,
                  }}
                />
              )}
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {`${target.label}${isLast ? ' · 上次' : ''}`}
              </span>
              {subLabel ? (
                <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--design-text-muted, var(--zterm-panel-muted))', flexShrink: 0 }}>
                  {subLabel}
                </span>
              ) : null}
            </AmbientButton>
          );
        })}
      </div>
    </div>
  );
}
