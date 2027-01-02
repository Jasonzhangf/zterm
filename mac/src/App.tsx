import { MacDesktopApp } from './app/MacDesktopApp';
import { UnifiedTransferHubDrawer } from './components/UnifiedTransferHubDrawer';

function isHubPopoverMode(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mode') === 'hub-popover';
}

export default function App() {
  if (isHubPopoverMode()) {
    return (
      <div
        data-testid="mac-hub-popover-root"
        style={{
          width: '100vw',
          height: '100vh',
          background: 'var(--shell-panelBg)',
          color: 'var(--shell-panelText)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <UnifiedTransferHubDrawer
          open
          popoverMode
          requestedTab={{ tab: 'file', seq: 1 }}
          onClose={() => window.close()}
        />
      </div>
    );
  }
  return <MacDesktopApp />;
}
