import { AmbientButton } from '../components/ambient';
import type { AppUpdateManifest } from '../lib/app-update';
import type { UpdateDownloadProgressEvent } from '../plugins/AppUpdatePlugin';

export interface AppUpdateModalsProps {
  availableManifest: AppUpdateManifest | null;
  updateError: string | null;
  updateInstalling: boolean;
  backgroundDownload: UpdateDownloadProgressEvent;
  readyUpdatePromptVisible: boolean;
  onStartBackgroundUpdate: (manifest: AppUpdateManifest) => void;
  onSkipCurrentVersion: (manifest: AppUpdateManifest) => void;
  onIgnoreUntilManualCheck: () => void;
  onDismissAvailableManifest: () => void;
  onInstallReadyUpdate: () => void;
  onDismissReadyUpdate: () => void;
}

export function AppUpdateModals({
  availableManifest,
  updateError,
  updateInstalling,
  backgroundDownload,
  readyUpdatePromptVisible,
  onStartBackgroundUpdate,
  onSkipCurrentVersion,
  onIgnoreUntilManualCheck,
  onDismissAvailableManifest,
  onInstallReadyUpdate,
  onDismissReadyUpdate,
}: AppUpdateModalsProps) {
  return (
    <>
      {availableManifest && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 300,
            backgroundColor: 'var(--zterm-sheet-overlay, rgba(8, 12, 18, 0.48))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              width: 'min(420px, calc(100vw - 24px))',
              borderRadius: '24px',
              backgroundColor: 'var(--zterm-settings-surface)',
              color: 'var(--zterm-settings-text)',
              border: '1px solid var(--zterm-settings-border)',
              boxShadow: 'var(--zterm-settings-shadow)',
              padding: '22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div>
              <div style={{ fontSize: '22px', fontWeight: 800 }}>发现新版本</div>
              <div style={{ marginTop: '6px', fontSize: '14px', lineHeight: 1.6, color: 'var(--zterm-settings-muted)' }}>
                支持后台断点续传下载，无需停留在此界面，下载完成后会自动提示安装。
              </div>
            </div>

            <div
              style={{
                borderRadius: '18px',
                backgroundColor: 'var(--zterm-settings-field)',
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
              }}
            >
              <div style={{ fontSize: '14px', fontWeight: 700 }}>Remote: {availableManifest.versionName}</div>
              <div style={{ fontSize: '13px', color: 'var(--zterm-settings-muted)' }}>versionCode {availableManifest.versionCode}</div>
              {availableManifest.notes.map((item, index) => (
                <div key={`${item}-${index}`} style={{ fontSize: '13px', color: 'var(--zterm-settings-text)' }}>
                  - {item}
                </div>
              ))}
            </div>

            {updateError ? (
              <div style={{ fontSize: '13px', lineHeight: 1.5, color: 'var(--zterm-settings-danger)' }}>
                {updateError}
              </div>
            ) : null}

            <div style={{ display: 'grid', gap: '10px' }}>
              <AmbientButton
                onClick={() => onStartBackgroundUpdate(availableManifest)}
                disabled={updateInstalling || backgroundDownload.status === 'downloading'}
                style={{
                  minHeight: '46px',
                  borderRadius: '16px',
                  border: '1px solid var(--zterm-settings-accent-border)',
                  backgroundColor: 'var(--zterm-skeu-material)',
                  color: 'var(--zterm-settings-accent)',
                  fontWeight: 800,
                  cursor: updateInstalling ? 'wait' : 'pointer',
                }}
              >
                {backgroundDownload.status === 'downloading'
                  ? `后台下载中 ${backgroundDownload.percent}%`
                  : '后台下载更新'}
              </AmbientButton>
              <AmbientButton
                onClick={() => onSkipCurrentVersion(availableManifest)}
                style={{
                  minHeight: '42px',
                  borderRadius: '14px',
                  border: 'none',
                  backgroundColor: 'var(--zterm-settings-field)',
                  color: 'var(--zterm-settings-text)',
                  fontWeight: 700,
                }}
              >
                跳过当前版本
              </AmbientButton>
              <AmbientButton
                onClick={onIgnoreUntilManualCheck}
                style={{
                  minHeight: '42px',
                  borderRadius: '14px',
                  border: 'none',
                  backgroundColor: 'var(--zterm-settings-field)',
                  color: 'var(--zterm-settings-text)',
                  fontWeight: 700,
                }}
              >
                一直忽略，直到手动检查
              </AmbientButton>
              <AmbientButton
                onClick={onDismissAvailableManifest}
                style={{
                  minHeight: '40px',
                  borderRadius: '14px',
                  border: '1px solid var(--zterm-settings-border)',
                  backgroundColor: 'var(--zterm-settings-surface)',
                  color: 'var(--zterm-settings-muted)',
                  fontWeight: 700,
                }}
              >
                先不处理
              </AmbientButton>
            </div>
          </div>
        </div>
      )}
      {readyUpdatePromptVisible && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="新版本已下载完成"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 130,
            backgroundColor: 'var(--zterm-settings-overlay)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              width: 'min(420px, calc(100vw - 24px))',
              borderRadius: '24px',
              backgroundColor: 'var(--zterm-settings-surface)',
              color: 'var(--zterm-settings-text)',
              border: '1px solid var(--zterm-settings-border)',
              boxShadow: 'var(--zterm-settings-shadow)',
              padding: '22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div>
              <div style={{ fontSize: '20px', fontWeight: 800 }}>新版本已下载就绪</div>
              <div style={{ marginTop: '6px', fontSize: '14px', lineHeight: 1.6, color: 'var(--zterm-settings-muted)' }}>
                ZTerm {backgroundDownload.versionName || ''} 已在后台静默下载并完成 SHA-256 校验，是否现在升级？
              </div>
            </div>
            <div style={{ display: 'grid', gap: '10px' }}>
              <AmbientButton
                onClick={onInstallReadyUpdate}
                style={{
                  minHeight: '46px',
                  borderRadius: '16px',
                  border: '1px solid var(--zterm-settings-accent-border)',
                  backgroundColor: 'var(--zterm-skeu-material)',
                  color: 'var(--zterm-settings-accent)',
                  fontWeight: 800,
                }}
              >
                立即升级
              </AmbientButton>
              <AmbientButton
                onClick={onDismissReadyUpdate}
                style={{
                  minHeight: '40px',
                  borderRadius: '14px',
                  border: '1px solid var(--zterm-settings-border)',
                  backgroundColor: 'var(--zterm-settings-surface)',
                  color: 'var(--zterm-settings-muted)',
                  fontWeight: 700,
                }}
              >
                稍后升级
              </AmbientButton>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
