import { useEffect, useRef, useState } from 'react';
import { sessionSemanticOwnersMatch } from '@zterm/shared';
import type { RemoteWindowOverlayProps } from '../lib/plugin-remote-window/remote-window-contract';
import type { WorkspaceContent } from '../lib/types';
import type { TerminalPageProps } from './terminal-page-types';
import { resolveWorkspaceStreamTarget } from './workspace-stream-target';

type Launch = NonNullable<TerminalPageProps['pendingStreamLaunchIntent']>;
type Props = Pick<TerminalPageProps, 'workspaceControls' | 'workspaceHosts' | 'onPrepareStreamHost' |
  'renderRemoteWindow' | 'onRequestRemoteWindowStreamStart' | 'onStreamLaunchIntentConsumed'> & {
  slot: string;
  content: Exclude<WorkspaceContent, { kind: 'tui' }>;
  overlay: RemoteWindowOverlayProps;
  select: () => void;
};

export function WorkspaceStreamPane({ slot, content, overlay, workspaceControls = [], workspaceHosts = [],
  onPrepareStreamHost, renderRemoteWindow, onRequestRemoteWindowStreamStart, onStreamLaunchIntentConsumed, select }: Props) {
  const host = workspaceHosts.find(item => item.id === content.connectionRef);
  const controls = workspaceControls.filter(item => host && sessionSemanticOwnersMatch(host, item));
  const incoming = overlay.pendingStreamLaunchIntent;
  const [launch, setLaunch] = useState<Launch | null>(() => incoming && incoming.target.streamTargetId === content.targetRef
    && controls.some(item => item.id === incoming.sessionId) ? incoming : null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [registrationExpired, setRegistrationExpired] = useState(false);
  const [error, setError] = useState('');
  const session = controls.find(item => item.id === (launch?.sessionId ?? pendingId))
    ?? (!pendingId && !launch ? controls.find(item => item.state === 'connected') : undefined);
  const connectedId = session?.state === 'connected' ? session.id : null;
  // Transport state owns the connection deadline. Do not latch a transient
  // failure in the pane: a successful reconnect can arrive without remounting.
  const pendingError = !launch && (session?.state === 'error' || session?.state === 'disconnected' || session?.state === 'closed')
    && (session.lastError?.trim() || '主机连接已中断');
  const requested = useRef<string | null>(null);
  const requestTargets = overlay.requestTargets;
  useEffect(() => {
    if (launch || connectedId || !host || error) return;
    try {
      const id = requested.current ?? onPrepareStreamHost?.(host);
      if (!id) throw new Error('无法建立主机连接');
      requested.current = id;
      setPendingId(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法连接主机');
    }
  }, [host, connectedId, launch, error, onPrepareStreamHost]);
  // Bound only the wait for the requested control ID to appear in the
  // session store. A registered control may still be racing network paths.
  const awaitingRegistration = Boolean(pendingId && !launch && !session);
  useEffect(() => {
    if (!awaitingRegistration) return;
    setRegistrationExpired(false);
    const timer = window.setTimeout(() => setRegistrationExpired(true), 12000);
    return () => window.clearTimeout(timer);
  }, [awaitingRegistration, pendingId]);
  useEffect(() => {
    if (launch || !connectedId || error || !requestTargets) return;
    let current = true;
    void requestTargets(connectedId).then(({ targets }) => {
      if (!current) return;
      const target = resolveWorkspaceStreamTarget(targets, content.targetRef, content.kind);
      if (!target) { setError('上次的窗口已关闭或无法唯一识别'); return; }
      setLaunch({ nonce: Date.now(), sessionId: connectedId, target });
    }, cause => {
      if (current) setError(cause instanceof Error ? cause.message : '无法读取主机窗口');
    });
    return () => { current = false; };
  }, [connectedId, content.kind, content.targetRef, error, launch, requestTargets]);
  const message = !host ? '找不到上次连接的主机' : !requestTargets || !renderRemoteWindow || !onRequestRemoteWindowStreamStart
    ? '当前版本不支持串流' : pendingError || error || (awaitingRegistration && registrationExpired && '连接主机超时');
  if (message || !launch || !renderRemoteWindow || !onRequestRemoteWindowStreamStart) {
    return <div className="workspace-empty">
      {overlay.workspaceTabs}
      <span role={message ? 'alert' : 'status'}>{message || '正在恢复串流…'}</span>
      <button type="button" onClick={select}>重新选择</button>
    </div>;
  }
  return renderRemoteWindow({
    ...overlay, workspacePane: true, activeSessionId: launch.sessionId,
    resolveLaunchTarget: (selected, targets) => resolveWorkspaceStreamTarget(targets, selected.streamTargetId, content.kind),
    hostId: host?.daemonHostId || content.connectionRef, browserOnly: content.kind === 'host-browser',
    pendingStreamLaunchIntent: launch, onStreamLaunchIntentConsumed,
    sessionTransportReady: Boolean(connectedId),
    startStream: (id, target, streamId, options) =>
      onRequestRemoteWindowStreamStart(id, target, streamId, { ...options, workspaceSlotId: slot }),
  });
}
