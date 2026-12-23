// @policy-table
import { useSyncExternalStore } from 'react';
import { projectTransportSessionStatusView, resolveActiveTab } from '@zterm/shared';
import type { WindowsConnectionProfile } from './windows-profile-store';
import type { WindowsWorkspaceState } from './windows-workspace';
import type { WindowsTerminalRegistry } from './windows-terminal-registry';

type WindowsStatusSnapshot = {
  sessionName: string;
  state: 'idle' | 'connecting' | 'connected' | 'error';
  error: string;
  geometry: string;
  revision: string;
};

function statusFor(
  registry: WindowsTerminalRegistry,
  workspace: WindowsWorkspaceState,
): WindowsStatusSnapshot {
const activeTab = resolveActiveTab(workspace);
return (!activeTab?.target) ? (() => {
    return { sessionName: 'No session', state: 'idle', error: '', geometry: '', revision: 'rev -' };
  })() : (() => {
const session = registry.get(activeTab.id);
const snapshot = session?.getSnapshot();
return {
    sessionName: activeTab.target.sessionName,
    state: snapshot?.status ?? 'idle',
    error: snapshot?.error ?? '',
    geometry: snapshot ? `${snapshot.buffer.cols} x ${snapshot.buffer.rows}` : '',
    revision: snapshot ? `rev ${snapshot.buffer.revision}` : 'rev -',
  };
})();
}

export function WindowsSessionStatus({
  registry,
  workspace,
  profile,
}: {
  registry: WindowsTerminalRegistry;
  workspace: WindowsWorkspaceState;
  profile: WindowsConnectionProfile | null;
}) {
  const activeTab = resolveActiveTab(workspace);
  const session = activeTab ? registry.get(activeTab.id) : null;
  useSyncExternalStore(
    session?.subscribe ?? (() => () => undefined),
    session?.getSnapshot ?? (() => null),
    session?.getSnapshot ?? (() => null),
  );
  const status = statusFor(registry, workspace);
  const statusView = projectTransportSessionStatusView(status.state);

  return (
    <footer className="windows-statusbar" data-status={status.state} data-tone={statusView.tone} data-testid="windows-statusbar">
      <span className="statusbar-segment">{profile?.name ?? 'No profile'}</span>
      <span className="statusbar-segment">{profile ? `${profile.bridgeHost}:${profile.bridgePort}` : 'No target'}</span>
      <span className="statusbar-segment">{status.sessionName}</span>
      <span className="statusbar-segment">{statusView.label}</span>
      <span className="statusbar-segment">{status.revision}</span>
      {status.geometry ? <span className="statusbar-segment">{status.geometry}</span> : null}
      {status.error ? (
        <span className="statusbar-segment statusbar-error">{status.error}</span>
      ) : null}
    </footer>
  );
}

export function WindowsStatusBar({
  profile,
  registry,
  workspace,
}: {
  profile: WindowsConnectionProfile | null;
  registry: ReturnType<typeof import('./windows-terminal-registry').createWindowsTerminalRegistry>;
  workspace: WindowsWorkspaceState;
}) {
  return <WindowsSessionStatus registry={registry} workspace={workspace} profile={profile} />;
}

export function WindowsConnectionStateIndicator({
  registry,
  workspace,
}: {
  registry: WindowsTerminalRegistry;
  workspace: WindowsWorkspaceState;
}) {
  const activeTab = resolveActiveTab(workspace);
  const session = activeTab ? registry.get(activeTab.id) : null;
  useSyncExternalStore(
    session?.subscribe ?? (() => () => undefined),
    session?.getSnapshot ?? (() => null),
    session?.getSnapshot ?? (() => null),
  );
  const status = statusFor(registry, workspace);
  return (
    <div className={`connection-state connection-state--${status.state}`} data-status={status.state} data-testid="windows-connection-state">
      <span className="state-dot" />
      <span title={status.sessionName}>{status.sessionName}</span>
    </div>
  );
}
