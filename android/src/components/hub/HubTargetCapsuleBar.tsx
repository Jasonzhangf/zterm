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
        background: 'rgba(37, 99, 235, 0.14)',
        border: '1px solid rgba(96, 165, 250, 0.38)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--zterm-panel-text, #f8fafc)' }}>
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
              minHeight: 24,
              padding: '0 8px',
              borderRadius: 999,
              fontSize: 11,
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
          return (
            <AmbientButton
              key={target.id}
              type="button"
              variant={isLast ? 'accent' : 'option'}
              data-testid={`hub-target-capsule-${target.id}`}
              data-last-target={isLast ? 'true' : undefined}
              disabled={busy}
              onClick={() => onSelectTarget(target.id)}
              style={{
                minHeight: 32,
                padding: '0 12px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                border: isLast ? '1px solid var(--zterm-panel-active-text)' : undefined,
                whiteSpace: 'nowrap',
              }}
            >
              {`${target.label}${isLast ? ' · 上次' : ''}`}
            </AmbientButton>
          );
        })}
      </div>
    </div>
  );
}
