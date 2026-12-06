import { AmbientButton } from '../components/ambient';

export interface RemoteWindowInputNoticeBannerProps {
  notice: {
    tone: 'error' | 'warning' | 'info' | string;
    title: string;
    message: string;
  };
  headerTopInsetPx: number;
  hasRemoteWindowInputContext: boolean;
}

export function RemoteWindowInputNoticeBanner({
  notice,
  headerTopInsetPx,
  hasRemoteWindowInputContext,
}: RemoteWindowInputNoticeBannerProps) {
  return (
    <div
      data-testid="remote-window-input-notice"
      data-tone={notice.tone}
      role="status"
      style={{
        position: 'fixed',
        top: `calc(env(safe-area-inset-top, 0px) + ${headerTopInsetPx + (hasRemoteWindowInputContext ? 50 : 8)}px)`,
        left: 12,
        right: 12,
        zIndex: 141,
        pointerEvents: 'none',
        padding: '9px 12px',
        borderRadius: '12px',
        border: `1px solid ${notice.tone === 'error'
          ? 'var(--zterm-settings-danger-border)'
          : 'var(--zterm-settings-border)'}`,
        background: notice.tone === 'error'
          ? 'var(--zterm-settings-danger-soft)'
          : 'var(--zterm-settings-surface)',
        color: 'var(--zterm-settings-text)',
        boxShadow: 'var(--zterm-settings-shadow)',
      }}
    >
      <div
        style={{
          fontSize: '13px',
          fontWeight: 800,
          color: notice.tone === 'error'
            ? 'var(--zterm-settings-danger)'
            : 'var(--zterm-settings-warning, var(--zterm-settings-text))',
        }}
      >
        {notice.title}
      </div>
      <div
        style={{
          marginTop: '3px',
          fontSize: '12px',
          lineHeight: 1.35,
          color: 'var(--zterm-settings-muted)',
        }}
      >
        {notice.message}
      </div>
    </div>
  );
}

export interface TerminalPortraitTopButtonsProps {
  headerTopInsetPx: number;
  onOpenSessionDrawer: () => void;
  onOpenConnections?: () => void;
  onOpenSettings?: () => void;
}

export function TerminalPortraitTopButtons({
  headerTopInsetPx,
  onOpenSessionDrawer,
  onOpenConnections,
  onOpenSettings,
}: TerminalPortraitTopButtonsProps) {
  return (
    <>
      <AmbientButton
        type="button"
        aria-label="打开会话抽屉"
        data-testid="terminal-portrait-session-drawer-button"
        onClick={onOpenSessionDrawer}
        style={{
          position: 'absolute',
          top: `${Math.max(8, headerTopInsetPx + 8)}px`,
          left: '10px',
          zIndex: 15,
          width: '34px',
          height: '34px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-panel-border)',
          background: 'var(--zterm-panel-surface)',
          color: 'var(--zterm-panel-text)',
          fontSize: '17px',
          lineHeight: 1,
          boxShadow: 'var(--zterm-settings-shadow)',
        }}
      >
        ☰
      </AmbientButton>
      <AmbientButton
        type="button"
        aria-label="返回连接列表"
        data-testid="terminal-portrait-back-button"
        onClick={onOpenConnections}
        style={{
          position: 'absolute',
          top: `${Math.max(8, headerTopInsetPx + 8)}px`,
          left: '52px',
          zIndex: 15,
          width: '34px',
          height: '34px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-panel-border)',
          background: 'var(--zterm-panel-surface)',
          color: 'var(--zterm-panel-text)',
          fontSize: '18px',
          lineHeight: 1,
          boxShadow: 'var(--zterm-settings-shadow)',
          backdropFilter: 'blur(8px)',
        }}
      >
        ←
      </AmbientButton>
      {onOpenSettings ? (
        <AmbientButton
          type="button"
          aria-label="设置和升级"
          data-testid="terminal-portrait-settings-button"
          onClick={onOpenSettings}
          style={{
            position: 'absolute',
            top: `${Math.max(8, headerTopInsetPx + 8)}px`,
            right: '10px',
            zIndex: 15,
            minWidth: '64px',
            height: '34px',
            padding: '0 10px',
            borderRadius: '12px',
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-surface)',
            color: 'var(--zterm-panel-text)',
            fontSize: '13px',
            fontWeight: 850,
            lineHeight: 1,
            boxShadow: 'var(--zterm-settings-shadow)',
            backdropFilter: 'blur(8px)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '5px',
          }}
        >
          <span aria-hidden="true" style={{ fontSize: '15px', lineHeight: 1 }}>⚙</span>
          <span>设置</span>
        </AmbientButton>
      ) : null}
    </>
  );
}
