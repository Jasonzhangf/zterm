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
        borderRadius: 8,
        border: '1px solid #252a30',
        background: '#1b1f24',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 12, color: '#eceef0', fontWeight: 500 }}>{heading}</span>
        {onCancel ? (
          <button
            type="button"
            data-testid={`${testIdPrefix}-cancel`}
            className="mac-secondary-button"
            style={{ fontSize: 11, padding: '2px 8px', minHeight: 24 }}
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
                minHeight: 32,
                padding: '0 12px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: isLast ? 600 : 500,
                cursor: busy ? 'wait' : 'pointer',
                border: isLast ? '1px solid #eceef0' : '1px solid #3b434c',
                background: isLast ? '#2c3034' : '#14171a',
                color: '#eceef0',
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
