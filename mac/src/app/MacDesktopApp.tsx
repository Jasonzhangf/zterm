// @policy-table
import { Component, useMemo, type ErrorInfo, type ReactNode } from 'react';
import {
  PermissionChecklistModal,
  useBridgeSettingsStorage,
  useHostStorage,
  usePermissionChecklist,
} from '@zterm/shared';
import { createMacPermissionChecklistAdapter } from '../lib/mac-permission-checklist';
import { MacAppShell } from './MacAppShell';
import {
  resolveMacRendererWindowDisplayContext,
  resolveMacRendererWindowId,
} from './window/window-id';

interface ErrorBoundaryState {
  error: Error | null;
}

class MacErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[MacDesktopApp] Uncaught render error:', error, info.componentStack);
  }

  render() {
return (this.state.error) ? (() => {
      return (
        <div
          style={{
            padding: 32,
            color: '#e5e7eb',
            background: '#0b0f18',
            height: '100vh',
            fontFamily: 'system-ui, sans-serif',
          }}
        >
          <h2 style={{ margin: '0 0 12px', fontSize: 18 }}>ZTerm 界面渲染异常</h2>
          <pre style={{ whiteSpace: 'pre-wrap', color: '#fca5a5', fontSize: 13 }}>
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              marginTop: 16,
              padding: '8px 16px',
              borderRadius: 8,
              border: '1px solid #334155',
              background: '#1e293b',
              color: '#f8fafc',
              cursor: 'pointer',
            }}
          >
            重新加载
          </button>
        </div>
      );
    })() : (() => {
return this.props.children;
})();
}
}

export function MacDesktopApp() {
  const { hosts, isLoaded, addHost, updateHost } = useHostStorage();
  const { settings, setSettings } = useBridgeSettingsStorage();
  const windowId = resolveMacRendererWindowId(globalThis.window.location);
  const displayContext = resolveMacRendererWindowDisplayContext(globalThis.window.location);
  const permissionAdapter = useMemo(() => createMacPermissionChecklistAdapter(), []);
  const permissionChecklist = usePermissionChecklist(permissionAdapter);

  return (
    <MacErrorBoundary>
      <MacAppShell
        windowId={windowId}
        initialDisplayLayout={displayContext.layoutPreset}
        initialFloating={displayContext.floating}
        initialAspectRatio={displayContext.aspectRatio}
        hosts={hosts}
        isLoaded={isLoaded}
        bridgeSettings={settings}
        setBridgeSettings={setSettings}
        addHost={addHost}
        updateHost={updateHost}
      />
      <PermissionChecklistModal
        open={permissionChecklist.isOpen}
        platformLabel="macOS"
        items={permissionChecklist.items}
        summary={permissionChecklist.summary}
        isChecking={permissionChecklist.isChecking}
        isActivatingAll={permissionChecklist.isActivatingAll}
        onRequestItem={(id) => {
          void permissionChecklist.requestPermission(id);
        }}
        onActivateAll={() => {
          void permissionChecklist.activateAllPending();
        }}
        onRefresh={() => {
          void permissionChecklist.refresh();
        }}
        onDismiss={permissionChecklist.dismiss}
        onComplete={permissionChecklist.close}
      />
    </MacErrorBoundary>
  );
}
