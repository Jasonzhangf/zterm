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
