// @policy-table
/**
 * TerminalConnectionStatusStrip 子组件（client.app_shell，从 TerminalPage.tsx 拆出）。
 * 只消费 Session 投影与回调；不持有 session 生命周期 / 传输真相。
 */
import { memo as ReactMemo, useEffect, useState, type ComponentProps } from 'react';
import { useRef } from 'react';
import { RenameDialog } from '../components/terminal/RenameDialog';
import { AmbientButton } from '../components/ambient';
import { formatDebugRate } from './terminal-page-debug-helpers';
import {
  formatSessionDisplayTitle,
  resolveSessionDisplayBackend,
} from '@zterm/shared/protocol';
import type { Session, SessionDebugOverlayMetrics } from '../lib/types';
import {
  formatConnectionRouteLabel,
  resolveConnectionActivityLabel,
  resolveEffectiveConnectionStatus,
  TERMINAL_PORTRAIT_STATUS_STRIP_TOP_OFFSET_PX,
} from './terminal-page-status-helpers';

const CONNECTION_STATUS_DEBOUNCE_MS = 10_000;
const SESSION_RENAME_LONG_PRESS_MS = 500;

const connectionRouteOptionStyle = {
  minHeight: '34px',
  borderRadius: '10px',
  border: '1px solid var(--zterm-panel-border)',
  background: 'var(--zterm-panel-surface)',
  color: 'var(--zterm-panel-text)',
  fontSize: '12px',
  fontWeight: 850,
  textAlign: 'left',
  padding: '0 10px',
} as const;

const TerminalConnectionStatusStrip = ReactMemo(function TerminalConnectionStatusStrip({
  session,
  getSessionDebugMetrics,
  topInsetPx,
  onForceRelaySession,
  onUseAutoSession,
  onUseWebSocketSession,
  onRenameRemoteSession,
}: {
  session: Session | null;
  getSessionDebugMetrics?: (sessionId: string) => SessionDebugOverlayMetrics | null;
  topInsetPx: number;
  onForceRelaySession?: (id: string) => void;
  onUseAutoSession?: (id: string) => void;
  onUseWebSocketSession?: (id: string) => void;
  onRenameRemoteSession?: (sessionId: string, nextSessionName: string) => void | Promise<void>;
}) {
const [tick, setTick] = useState(0);
const [routeMenuOpen, setRouteMenuOpen] = useState(false);
const [renameDialogOpen, setRenameDialogOpen] = useState(false);
const [renameErrorMessage, setRenameErrorMessage] = useState<string | null>(null);
const renameLongPressTimerRef = useRef<number | null>(null);
const keyboardFocusIntentRef = useRef(false);
const stableStatusRef = useRef<'connected' | 'unstable' | 'error'>('unstable');
const unstableSinceRef = useRef<number>(0);
const debouncedStatusRef = useRef<string>('waiting');
useEffect(() => {
return (!session) ? (() => {
      return;
    })() : (() => {
const timer = window.setInterval(() => {
      setTick((value) => value + 1);
    }, 500);
return () => window.clearInterval(timer);
})();
}, [session]);
useEffect(() => () => {
    ((renameLongPressTimerRef.current !== null) ? (() => {
      window.clearTimeout(renameLongPressTimerRef.current);
    })() : undefined);
  }, []);
useEffect(() => {
    const markKeyboardFocusIntent = (event: KeyboardEvent) => {
      ((event.key === 'Tab') ? (() => {
        keyboardFocusIntentRef.current = true;
      })() : undefined);
    };
    const clearKeyboardFocusIntent = () => {
      keyboardFocusIntentRef.current = false;
    };
    document.addEventListener('keydown', markKeyboardFocusIntent, true);
    document.addEventListener('pointerdown', clearKeyboardFocusIntent, true);
    return () => {
      document.removeEventListener('keydown', markKeyboardFocusIntent, true);
      document.removeEventListener('pointerdown', clearKeyboardFocusIntent, true);
    };
  }, []);
void tick;
return (!session) ? (() => {
    return null;
  })() : (() => {
const metrics = getSessionDebugMetrics ? getSessionDebugMetrics(session.id) : null;
const uplinkBps = metrics?.uplinkBps || 0;
const downlinkBps = metrics?.downlinkBps || 0;
const routeLabel = formatConnectionRouteLabel(session);
const rawStatus = resolveEffectiveConnectionStatus(session, metrics);
const now = Date.now();
const isTerminalState = rawStatus === 'error' || rawStatus === 'closed';
const isStableConnected = !isTerminalState
    && rawStatus !== 'connecting'
    && rawStatus !== 'reconnecting'
    && (!session.lastError || session.state === 'connected');
((isStableConnected) ? (() => {
    stableStatusRef.current = 'connected';
    unstableSinceRef.current = 0;
    debouncedStatusRef.current = rawStatus;
  })() : (() => { ((isTerminalState && stableStatusRef.current !== 'connected') ? (() => {
    stableStatusRef.current = 'error';
    unstableSinceRef.current = 0;
    debouncedStatusRef.current = rawStatus;
  })() : (() => {
    // Transitional state (connecting/reconnecting/brief drop)
    ((stableStatusRef.current === 'connected' && unstableSinceRef.current === 0) ? (() => {
      unstableSinceRef.current = now;
    })() : undefined);
    const elapsedMs = now - unstableSinceRef.current;
    ((elapsedMs < CONNECTION_STATUS_DEBOUNCE_MS && stableStatusRef.current === 'connected') ? (() => {
      // Still within 10s freeze grace window: keep status muted without flashing red
      debouncedStatusRef.current = 'waiting';
    })() : (() => {
      debouncedStatusRef.current = rawStatus;
      ((stableStatusRef.current === 'connected') ? (() => {
        stableStatusRef.current = isTerminalState ? 'error' : 'unstable';
      })() : undefined);
    })());
  })()); })());
const status = debouncedStatusRef.current as typeof rawStatus;
const activityLabel = resolveConnectionActivityLabel(session, status);
const statusTone = status === 'error' || status === 'closed'
    ? 'var(--zterm-panel-danger)'
    : 'var(--zterm-panel-muted)';
const visibleRouteLabel = activityLabel || routeLabel;
const terminalBackend = resolveSessionDisplayBackend(session);
const displaySessionTitle = formatSessionDisplayTitle({
    sessionName: session.sessionName,
    customName: session.customName,
    terminalBackend,
    expectedSessionIdentity: session.expectedSessionIdentity,
  });
return (
    <>
      <div
      data-testid='terminal-connection-status-strip'
      className='zterm-connection-status-strip'
      aria-label={`连接状态 ${visibleRouteLabel} session ${session.sessionName} 后端 ${terminalBackend} 上行 ${formatDebugRate(uplinkBps)} 下行 ${formatDebugRate(downlinkBps)}`}
      role='button'
      tabIndex={0}
      onPointerDown={() => {
        keyboardFocusIntentRef.current = false;
      }}
      onFocus={(event) => {
return (keyboardFocusIntentRef.current) ? (() => {
          event.currentTarget.setAttribute('data-keyboard-focus', 'true');
          return;
        })() : (() => {
event.currentTarget.removeAttribute('data-keyboard-focus');
})();
}}
      onBlur={(event) => {
        event.currentTarget.removeAttribute('data-keyboard-focus');
      }}
      onKeyDown={(event) => {
return (event.key !== 'Enter' && event.key !== ' ') ? (() => {
          return;
        })() : (() => {
event.preventDefault();
keyboardFocusIntentRef.current = true;
event.currentTarget.setAttribute('data-keyboard-focus', 'true');
setRouteMenuOpen((current) => !current);
})();
}}
      onClick={() => setRouteMenuOpen((current) => !current)}
      style={{
        position: 'absolute',
        top: `${Math.max(TERMINAL_PORTRAIT_STATUS_STRIP_TOP_OFFSET_PX, topInsetPx + TERMINAL_PORTRAIT_STATUS_STRIP_TOP_OFFSET_PX)}px`,
        left: '92px',
        right: '84px',
        zIndex: 15,
        height: '34px',
        minWidth: 0,
        borderRadius: '12px',
        border: '1px solid transparent',
        background: 'transparent',
        color: 'var(--zterm-panel-text)',
        boxShadow: 'none',
        display: 'flex',
        alignItems: 'center',
        gap: '7px',
        padding: '0 9px',
        overflow: 'visible',
        pointerEvents: 'auto',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        cursor: 'pointer',
      }}
    >
      <span
        data-testid='terminal-connection-status-route'
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          minWidth: 0,
          flex: '0 1 auto',
          color: statusTone,
          fontSize: '11px',
          fontWeight: 900,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: '6px',
            height: '6px',
            borderRadius: '999px',
            background: statusTone,
            boxShadow: 'none',
            flex: '0 0 auto',
          }}
        />
        <span
          data-testid={activityLabel ? 'terminal-connection-status-activity' : undefined}
          style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
        >
          {visibleRouteLabel}
        </span>
      </span>
      <span
        data-testid='terminal-connection-status-session'
        aria-label={`重命名 session ${session.sessionName}`}
        onPointerDown={(event) => {
return (!onRenameRemoteSession || event.button !== 0) ? (() => {
            return;
          })() : (() => {
((renameLongPressTimerRef.current !== null) ? (() => {
            window.clearTimeout(renameLongPressTimerRef.current);
          })() : undefined);
renameLongPressTimerRef.current = window.setTimeout(() => {
            setRouteMenuOpen(false);
            setRenameErrorMessage(null);
            setRenameDialogOpen(true);
            renameLongPressTimerRef.current = null;
          }, SESSION_RENAME_LONG_PRESS_MS);
})();
}}
        onPointerUp={() => {
          ((renameLongPressTimerRef.current !== null) ? (() => {
            window.clearTimeout(renameLongPressTimerRef.current);
            renameLongPressTimerRef.current = null;
          })() : undefined);
        }}
        onPointerCancel={() => {
          ((renameLongPressTimerRef.current !== null) ? (() => {
            window.clearTimeout(renameLongPressTimerRef.current);
            renameLongPressTimerRef.current = null;
          })() : undefined);
        }}
        onPointerLeave={() => {
          ((renameLongPressTimerRef.current !== null) ? (() => {
            window.clearTimeout(renameLongPressTimerRef.current);
            renameLongPressTimerRef.current = null;
          })() : undefined);
        }}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
        }}
        style={{
          flex: '1 1 auto',
          minWidth: 0,
          padding: 0,
          border: 0,
          background: 'transparent',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          color: 'var(--zterm-panel-text)',
          fontSize: '11px',
          fontWeight: 800,
          textAlign: 'left',
          whiteSpace: 'nowrap',
          cursor: onRenameRemoteSession ? 'pointer' : 'default',
          userSelect: 'none',
        }}
      >
        {displaySessionTitle}
      </span>
      <span
        data-testid='terminal-connection-status-backend'
        aria-label={`当前终端后端 ${terminalBackend}`}
        style={{
          flex: '0 0 auto',
          minWidth: '28px',
          padding: '2px 4px',
          borderRadius: '5px',
          border: '1px solid var(--zterm-panel-border)',
          color: 'var(--zterm-panel-muted)',
          fontSize: '8px',
          fontWeight: 850,
          lineHeight: 1,
          textAlign: 'center',
        }}
      >
        {terminalBackend}
      </span>
      <span
        data-testid='terminal-connection-status-rates'
        style={{
          flex: '0 0 auto',
          display: 'grid',
          gridTemplateRows: 'repeat(2, minmax(0, 1fr))',
          alignItems: 'center',
          color: 'var(--zterm-panel-muted)',
          fontSize: '9px',
          fontWeight: 750,
          lineHeight: 1.05,
        }}
      >
        <span data-testid='terminal-connection-status-uplink'>↑ {formatDebugRate(uplinkBps)}</span>
        <span data-testid='terminal-connection-status-downlink'>↓ {formatDebugRate(downlinkBps)}</span>
      </span>
      {routeMenuOpen ? (
        <div
          data-testid='terminal-connection-route-menu'
          className='zterm-connection-route-menu'
          style={{
            position: 'absolute',
            left: 0,
            top: '40px',
            width: '210px',
            zIndex: 30,
            display: 'grid',
            gap: '6px',
            padding: '8px',
            borderRadius: '12px',
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-bg)',
            boxShadow: '0 18px 42px var(--zterm-panel-shadow)',
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <AmbientButton
            type="button"
            data-testid='terminal-route-option-auto'
            onClick={() => {
              setRouteMenuOpen(false);
              onUseAutoSession?.(session.id);
            }}
            style={connectionRouteOptionStyle}
          >
            自动选择
          </AmbientButton>
          <AmbientButton
            type="button"
            data-testid='terminal-route-option-websocket'
            onClick={() => {
              setRouteMenuOpen(false);
              onUseWebSocketSession?.(session.id);
            }}
            style={connectionRouteOptionStyle}
          >
            直连 / Tailscale
          </AmbientButton>
          <AmbientButton
            type="button"
            data-testid='terminal-route-option-webrtc'
            onClick={() => {
              setRouteMenuOpen(false);
              onForceRelaySession?.(session.id);
            }}
            style={connectionRouteOptionStyle}
          >
            WebRTC / Relay
          </AmbientButton>
        </div>
      ) : null}
      </div>
      <RenameDialog
        open={renameDialogOpen}
        title="重命名 session"
        inputLabel="新的 session 名称"
        initialValue={session.sessionName}
        errorMessage={renameErrorMessage}
        onCancel={() => {
          setRenameDialogOpen(false);
          setRenameErrorMessage(null);
        }}
        onSubmit={(nextSessionName) => {
return (!onRenameRemoteSession) ? (() => {
            setRenameErrorMessage('当前会话不支持远程重命名');
            return;
          })() : (() => {
setRenameErrorMessage(null);
void Promise.resolve(onRenameRemoteSession(session.id, nextSessionName))
            .then(() => {
              setRenameDialogOpen(false);
              setRenameErrorMessage(null);
            })
            .catch((error) => {
              setRenameErrorMessage(error instanceof Error ? error.message : String(error));
            });
})();
}}
      />
    </>
  );
})();
});

export type TerminalConnectionStatusStripProps = ComponentProps<typeof TerminalConnectionStatusStrip>;
export { TerminalConnectionStatusStrip };
