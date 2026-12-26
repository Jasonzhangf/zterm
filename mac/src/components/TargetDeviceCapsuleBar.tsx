import { useMemo } from 'react';
import type { Host } from '@zterm/shared';
import {
  buildFileHubTargetOptions,
  readLastFileHubTarget,
  writeLastFileHubTarget,
} from '../app/file-hub/target-device-storage';

export interface TargetDeviceCapsuleBarProps {
  readonly hosts: readonly Host[];
  readonly busy?: boolean;
  readonly heading?: string;
  readonly onSelectTarget: (targetId: string) => void;
  readonly onCancel?: () => void;
  readonly testIdPrefix?: string;
}

export function TargetDeviceCapsuleBar({
  hosts,
  busy = false,
  heading = '选择目标设备（点击立即发送）',
  onSelectTarget,
  onCancel,
  testIdPrefix = 'target-capsule',
}: TargetDeviceCapsuleBarProps) {
  const options = useMemo(() => buildFileHubTargetOptions(hosts), [hosts]);
  const lastTarget = useMemo(() => readLastFileHubTarget(), [hosts]);

  return (
    <div
      data-testid={`${testIdPrefix}-bar`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        borderRadius: 10,
        border: '1px solid rgba(96, 165, 250, 0.35)',
        background: 'rgba(15, 23, 42, 0.96)',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, color: '#cbd5e1', fontWeight: 500 }}>{heading}</span>
        {onCancel ? (
          <button
            type="button"
            data-testid={`${testIdPrefix}-cancel`}
            className="mac-secondary-button"
            style={{ fontSize: 11, padding: '2px 8px', minHeight: 22 }}
            onClick={onCancel}
            disabled={busy}
          >
            取消
          </button>
        ) : null}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {options.map((opt) => {
          const isLast = opt.id.toLowerCase() === lastTarget.toLowerCase();
          return (
            <button
              key={opt.id}
              type="button"
              data-testid={`${testIdPrefix}-option-${opt.id}`}
              data-last-used={isLast ? 'true' : 'false'}
              disabled={busy}
              onClick={() => {
                writeLastFileHubTarget(opt.id);
                onSelectTarget(opt.id);
              }}
              style={{
                padding: '5px 12px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: isLast ? 600 : 500,
                cursor: busy ? 'wait' : 'pointer',
                border: isLast
                  ? '1px solid #60a5fa'
                  : '1px solid rgba(148, 163, 184, 0.32)',
                background: isLast
                  ? 'rgba(59, 130, 246, 0.28)'
                  : 'rgba(255, 255, 255, 0.06)',
                color: isLast ? '#eff6ff' : '#e2e8f0',
                whiteSpace: 'nowrap',
              }}
            >
              {opt.label}{isLast ? ' · 上次' : ''}
            </button>
          );
        })}
      </div>
    </div>
  );
}
