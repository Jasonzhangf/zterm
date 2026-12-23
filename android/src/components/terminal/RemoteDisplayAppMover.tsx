// @policy-table
import { useEffect, useState } from 'react';
import {
  formatRemoteWindowAppName,
  listMovableHostApps,
  resolveDisplayAppMoverMode,
} from '@zterm/shared';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

export interface MoveAppToDisplayResultPayload {
  requestId?: string;
  ok?: boolean;
  fullscreen?: boolean;
  error?: string;
}

const moveAppResultListeners = new Set<(payload: MoveAppToDisplayResultPayload) => void>();

export function publishMoveAppToDisplayResult(payload: MoveAppToDisplayResultPayload) {
  for (const listener of moveAppResultListeners) {
    listener(payload);
  }
}

export interface RemoteDisplayAppMoverProps {
  activeTarget: RemoteWindowStreamTargetManifest | null | undefined;
  targets: readonly RemoteWindowStreamTargetManifest[];
  streamId?: string | null;
  bottomOffsetPx: number;
  onMoveAppToDisplay?: (target: RemoteWindowStreamTargetManifest, fullscreen: boolean) => boolean | void;
  onRefreshTargets?: () => void;
  onRemoteWindowMessage?: (handler: (msg: { type?: string; payload?: unknown }) => void) => () => void;
}

export function RemoteDisplayAppMover({
  activeTarget,
  targets,
  streamId,
  bottomOffsetPx,
  onMoveAppToDisplay,
  onRefreshTargets,
  onRemoteWindowMessage,
}: RemoteDisplayAppMoverProps) {
const [open, setOpen] = useState(false);
const [feedback, setFeedback] = useState('');
const [pendingLabel, setPendingLabel] = useState<{ label: string; fullscreen: boolean } | null>(null);
const mode = resolveDisplayAppMoverMode(activeTarget);
useEffect(() => {
    setOpen(false);
    setPendingLabel(null);
  }, [activeTarget?.streamTargetId, streamId]);
useEffect(() => {
    const applyResult = (payload: MoveAppToDisplayResultPayload | undefined) => {
      setPendingLabel((current) => {
        ((payload?.ok) ? (() => {
          const full = payload.fullscreen ?? current?.fullscreen ?? false;
          const label = current?.label || '应用';
          setFeedback(full ? `已移入并全屏：${label}` : `已移到此屏：${label}`);
        })() : (() => {
          setFeedback(payload?.error?.trim() || '移入失败');
        })());
        return null;
      });
    };
    moveAppResultListeners.add(applyResult);
    const unsub = onRemoteWindowMessage?.((msg) => {
      ((msg.type === 'remote-window-move-app-to-display-result') ? (() => {
        applyResult(msg.payload as MoveAppToDisplayResultPayload | undefined);
      })() : undefined);
    });
    return () => {
      moveAppResultListeners.delete(applyResult);
      unsub?.();
    };
  }, [onRemoteWindowMessage]);
useEffect(() => {
return (!feedback) ? (() => { return; })() : (() => {
const timer = window.setTimeout(() => {
      setFeedback('');
      setPendingLabel(null);
    }, pendingLabel ? 5000 : 2500);
return () => window.clearTimeout(timer);
})();
}, [feedback, pendingLabel]);
return (!mode.visible || !streamId || !onMoveAppToDisplay) ? (() => {
    return null;
  })() : (() => {
const apps = listMovableHostApps(targets);
const triggerMove = (target: RemoteWindowStreamTargetManifest, fullscreen: boolean) => {
const label = formatRemoteWindowAppName(target);
const sent = onMoveAppToDisplay(target, fullscreen);
return (sent === false) ? (() => {
      setPendingLabel(null);
      setFeedback('移入失败：控制通道未就绪');
      setOpen(false);
      return;
    })() : (() => {
setPendingLabel({ label, fullscreen });
setFeedback(`正在移入：${label}...`);
setOpen(false);
})();
};
return (
    <>
      {feedback ? (
        <div
          role="status"
          data-testid="remote-display-app-mover-feedback"
          style={{
            position: 'absolute',
            right: 12,
            bottom: bottomOffsetPx + 42,
            zIndex: 115,
            padding: '5px 10px',
            borderRadius: 999,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            border: '1px solid var(--zterm-panel-border)',
            fontSize: 12,
            fontWeight: 600,
            pointerEvents: 'none',
          }}
        >
          {feedback}
        </div>
      ) : null}
      {open ? (
        <div
          data-no-drag="true"
          data-testid="remote-display-app-mover-panel"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          style={{
            position: 'absolute',
            right: 12,
            bottom: bottomOffsetPx + 44,
            width: 'min(320px, calc(100vw - 24px))',
            maxHeight: 'min(52dvh, 360px)',
            zIndex: 115,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 10,
            borderRadius: 14,
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            border: '1px solid var(--zterm-panel-border)',
            boxShadow: 'var(--zterm-settings-shadow)',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 700 }}>{mode.panelTitle}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {onRefreshTargets ? (
                <button
                  type="button"
                  data-testid="remote-display-app-mover-refresh"
                  onClick={() => onRefreshTargets()}
                  style={{
                    minHeight: 28,
                    padding: '2px 8px',
                    borderRadius: 8,
                    border: '1px solid var(--zterm-panel-border)',
                    background: 'var(--zterm-panel-surface)',
                    color: 'var(--zterm-panel-text)',
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  刷新
                </button>
              ) : null}
              <button
                type="button"
                aria-label="关闭应用移入面板"
                onClick={() => setOpen(false)}
                style={{
                  minHeight: 28,
                  padding: '2px 8px',
                  borderRadius: 8,
                  border: '1px solid var(--zterm-panel-border)',
                  background: 'transparent',
                  color: 'var(--zterm-panel-muted)',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                收起
              </button>
            </div>
          </div>
          <div style={{ display: 'grid', gap: 6, overflowY: 'auto', minHeight: 0 }}>
            {apps.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--zterm-panel-muted)', padding: '8px 2px' }}>
                当前主机没有可移入的应用窗口
              </div>
            ) : (
              apps.map((target) => {
                const appName = formatRemoteWindowAppName(target);
                const title = target.videoTarget.title?.trim() || '';
                const subtitle = title && title !== appName ? title : `窗口 #${target.videoTarget.windowId}`;
                return (
                  <div
                    key={target.streamTargetId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: 6,
                      borderRadius: 10,
                      background: 'var(--zterm-panel-surface)',
                      border: '1px solid var(--zterm-panel-border)',
                    }}
                  >
                    <button
                      type="button"
                      data-testid="remote-display-app-mover-item"
                      onClick={() => triggerMove(target, mode.defaultFullscreen)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: 0,
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ minWidth: 0, display: 'grid', gap: 2 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {appName}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--zterm-panel-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {subtitle}
                        </span>
                      </span>
                      <span
                        style={{
                          flexShrink: 0,
                          padding: '3px 8px',
                          borderRadius: 999,
                          background: 'var(--zterm-settings-accent)',
                          color: 'var(--zterm-settings-accent-text, #fff)',
                          fontSize: 11,
                          fontWeight: 700,
                        }}
                      >
                        {mode.itemActionLabel}
                      </span>
                    </button>
                    {mode.mode === 'virtual-display' ? (
                      <button
                        type="button"
                        data-testid="remote-display-app-mover-item-keep"
                        onClick={() => triggerMove(target, false)}
                        style={{
                          flexShrink: 0,
                          padding: '3px 7px',
                          borderRadius: 999,
                          border: '1px solid var(--zterm-panel-border)',
                          background: 'transparent',
                          color: 'var(--zterm-panel-muted)',
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        仅移入
                      </button>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : null}
      <button
        type="button"
        data-no-drag="true"
        data-testid="remote-display-app-mover-btn"
        aria-expanded={open}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => {
            const next = !prev;
            ((next) ? (() => { onRefreshTargets?.(); })() : undefined);
            return next;
          });
        }}
        style={{
          position: 'absolute',
          right: 12,
          bottom: bottomOffsetPx,
          zIndex: 114,
          minHeight: 34,
          padding: '6px 12px',
          borderRadius: 999,
          border: '1px solid var(--zterm-panel-border)',
          background: 'var(--zterm-panel-bg)',
          color: 'var(--zterm-panel-text)',
          boxShadow: 'var(--zterm-settings-shadow)',
          fontSize: 12,
          fontWeight: 700,
          cursor: 'pointer',
        }}
      >
        {mode.buttonLabel}
      </button>
    </>
  );
})();
}
