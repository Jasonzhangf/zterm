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
        background: 'var(--zterm-panel-surface, #1b1f24)',
        border: '1px solid var(--zterm-panel-border, #252a30)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--zterm-panel-text, #eceef0)' }}>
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
        }}
      >
        {targets.map((target) => {
          const isLast = target.id === lastTargetId;
          const isHub = Boolean(target.isHub) || target.id === 'all';
          const isOnline = target.online !== false;
          const dotColor = isOnline ? '#63c79b' : '#858d96';
          const subLabel = isHub ? '对方自拉' : (isOnline ? '' : '离线');
          return (
            <AmbientButton
              key={target.id}
              type="button"
              variant={isLast ? 'accent' : 'option'}
              data-testid={`hub-target-capsule-${target.id}`}
              data-last-target={isLast ? 'true' : undefined}
              data-online={isOnline ? 'true' : 'false'}
              disabled={busy}
              onClick={() => onSelectTarget(target.id)}
              style={{
                minHeight: 34,
                padding: '0 12px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                border: isLast ? '1px solid var(--zterm-panel-active-text, #eceef0)' : '1px solid var(--zterm-panel-border, #3b434c)',
                whiteSpace: 'nowrap',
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
              <span>{`${target.label}${isLast ? ' · 上次' : ''}`}</span>
              {subLabel ? (
                <span style={{ fontSize: 11, fontWeight: 500, opacity: 0.72 }}>{subLabel}</span>
              ) : null}
            </AmbientButton>
          );
        })}
      </div>
    </div>
  );
}
