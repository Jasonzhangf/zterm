import { useState } from 'react';
import { AmbientButton } from '../ambient';
import { formatServerDisplayLabel } from '../../lib/server-identity';
import type { TerminalSessionDrawerHost } from '../../lib/plugin-session-drawer/session-drawer-contract';
import { DRAWER_TOUCH_TARGET_PX } from './terminal-session-drawer-helpers';
import { DrawerChevronIcon, DrawerRestoreIcon } from './TerminalSessionDrawerIcons';

export interface TerminalSessionDrawerHiddenTrayProps {
  hosts: TerminalSessionDrawerHost[];
  hiddenSessionCount: number;
  hiddenSessionNames: string[];
  hiddenHostKeys: string[];
  resolveHiddenRestoreTestId: (sessionName: string) => string;
  onRestoreHiddenSession?: (sessionName: string) => void;
  onRestoreAllHiddenSessions?: () => void;
  onRestoreHiddenHost?: (hostKey: string) => void;
  onRestoreAllHiddenHosts?: () => void;
}

export function TerminalSessionDrawerHiddenTray({
  hosts,
  hiddenSessionCount,
  hiddenSessionNames,
  hiddenHostKeys,
  resolveHiddenRestoreTestId,
  onRestoreHiddenSession,
  onRestoreAllHiddenSessions,
  onRestoreHiddenHost,
  onRestoreAllHiddenHosts,
}: TerminalSessionDrawerHiddenTrayProps) {
  const [hiddenTrayExpanded, setHiddenTrayExpanded] = useState(false);

  if (hiddenSessionCount <= 0 && hiddenHostKeys.length === 0) {
    return null;
  }

  return (
    <div
      data-testid="terminal-session-drawer-hidden-tray"
      style={{
        flexShrink: 0,
        borderTop: '1px solid var(--zterm-panel-border)',
        background: 'var(--zterm-panel-surface)',
        display: 'flex',
        flexDirection: 'column',
        maxHeight: '40vh',
        minHeight: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 8px' }}>
        <AmbientButton
          type="button"
          data-amb-flat="true"
          aria-expanded={hiddenTrayExpanded}
          aria-label={`${hiddenTrayExpanded ? '收起' : '展开'}已隐藏会话`}
          data-testid="terminal-session-drawer-hidden-tray-toggle"
          onClick={() => setHiddenTrayExpanded((current) => !current)}
          style={{
            flex: '1 1 0',
            minWidth: 0,
            minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
            padding: '0 4px',
            border: 'none',
            background: 'transparent',
            color: 'var(--zterm-panel-muted)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            textAlign: 'left',
            fontSize: '12px',
            fontWeight: 800,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              display: 'inline-flex',
              transform: hiddenTrayExpanded ? 'rotate(90deg)' : 'none',
              transition: 'transform 160ms cubic-bezier(0.2, 0, 0, 1)',
            }}
          >
            <DrawerChevronIcon size={14} />
          </span>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            已隐藏 {hiddenSessionCount + hiddenHostKeys.length}
          </span>
        </AmbientButton>
        <AmbientButton
          type="button"
          data-amb-flat="true"
          aria-label="恢复全部隐藏"
          data-testid="terminal-session-drawer-restore-hidden"
          onClick={() => {
            if (onRestoreAllHiddenSessions) {
              onRestoreAllHiddenSessions();
            } else {
              onRestoreAllHiddenHosts?.();
            }
          }}
          style={{
            flexShrink: 0,
            minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
            padding: '0 12px',
            borderRadius: '10px',
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            fontSize: '12px',
            fontWeight: 700,
            whiteSpace: 'nowrap',
          }}
        >
          恢复全部
        </AmbientButton>
      </div>
      {hiddenTrayExpanded ? (
        <div
          style={{
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            padding: '0 8px 8px',
          }}
        >
          {hiddenHostKeys.map((hiddenHostKey) => {
            const matchedHost = hosts.find((h) => h.hostKey.trim() === hiddenHostKey);
            const displayHostLabel = formatServerDisplayLabel(matchedHost?.hostLabel?.trim() || hiddenHostKey) || hiddenHostKey;
            return (
              <div
                key={`host:${hiddenHostKey}`}
                style={{ display: 'flex', alignItems: 'center', gap: '8px', minHeight: `${DRAWER_TOUCH_TARGET_PX}px` }}
              >
                <span
                  title={displayHostLabel}
                  style={{
                    flex: '1 1 0',
                    minWidth: 0,
                    fontSize: '12px',
                    color: 'var(--zterm-panel-text)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  机器 · {displayHostLabel}
                </span>
                <AmbientButton
                  type="button"
                  data-amb-flat="true"
                  aria-label={`恢复 ${displayHostLabel}`}
                  data-testid={`terminal-session-drawer-restore-host-${hiddenHostKey}`}
                  onClick={() => onRestoreHiddenHost?.(hiddenHostKey)}
                  style={{
                    flexShrink: 0,
                    minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                    minWidth: `${DRAWER_TOUCH_TARGET_PX}px`,
                    padding: '0 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--zterm-panel-border)',
                    background: 'var(--zterm-panel-bg)',
                    color: 'var(--zterm-panel-text)',
                    fontSize: '12px',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                  }}
                >
                  <DrawerRestoreIcon size={14} />
                  <span>恢复</span>
                </AmbientButton>
              </div>
            );
          })}
          {hiddenSessionNames.map((hiddenName) => (
            <div
              key={hiddenName}
              style={{ display: 'flex', alignItems: 'center', gap: '8px', minHeight: `${DRAWER_TOUCH_TARGET_PX}px` }}
            >
              <span
                title={hiddenName}
                style={{
                  flex: '1 1 0',
                  minWidth: 0,
                  fontSize: '12px',
                  color: 'var(--zterm-panel-text)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {hiddenName}
              </span>
              <AmbientButton
                type="button"
                data-amb-flat="true"
                aria-label={`恢复 ${hiddenName}`}
                data-testid={resolveHiddenRestoreTestId(hiddenName)}
                onClick={() => onRestoreHiddenSession?.(hiddenName)}
                style={{
                  flexShrink: 0,
                  minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                  minWidth: `${DRAWER_TOUCH_TARGET_PX}px`,
                  padding: '0 12px',
                  borderRadius: '10px',
                  border: '1px solid var(--zterm-panel-border)',
                  background: 'var(--zterm-panel-bg)',
                  color: 'var(--zterm-panel-text)',
                  fontSize: '12px',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                }}
              >
                <DrawerRestoreIcon size={14} />
                <span>恢复</span>
              </AmbientButton>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
