import { Component, type ErrorInfo, type ReactNode } from 'react';
import {
  useBridgeSettingsStorage,
  useHostStorage,
} from '@zterm/shared';
import { MacAppShell } from './MacAppShell';
import { resolveMacRendererWindowId } from './window/window-id';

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
    if (this.state.error) {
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
    }
    return this.props.children;
  }
}

export function MacDesktopApp() {
  const { hosts, isLoaded, addHost, updateHost } = useHostStorage();
  const { settings, setSettings } = useBridgeSettingsStorage();
  const windowId = resolveMacRendererWindowId(globalThis.window.location);

  return (
    <MacErrorBoundary>
      <MacAppShell
        windowId={windowId}
        hosts={hosts}
        isLoaded={isLoaded}
        bridgeSettings={settings}
        setBridgeSettings={setSettings}
        addHost={addHost}
        updateHost={updateHost}
      />
    </MacErrorBoundary>
  );
}
