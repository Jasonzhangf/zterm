// @policy-table
import type { SettingsUpdateUiProps } from '../../lib/plugin-settings-update/settings-update-contract';
export type {
  AppUpdateManifestCandidate,
  SettingsUpdateUiProps as AppUpdateSectionProps,
} from '../../lib/plugin-settings-update/settings-update-contract';
import { SettingsSectionTitle, settingsInputStyle, settingsSectionStyle } from './SettingsSection';
import { AmbientButton, AmbientInput } from '../ambient';

function formatManifestCandidateButtonLabel(label: string) {
  return label === '当前 daemon 地址' ? '使用当前 daemon 地址' : `使用 ${label}`;
}

function formatCompactMachineName(label: string) {
return (label === '当前 daemon 地址') ? (() => { return '当前 daemon'; })() : (() => {
const primary = label.split('|')[0]?.trim() || label.trim();
return primary.replace(/\s*\(Tailscale\)\s*$/i, '').trim() || primary;
})();
}

export function AppUpdateSection({
  currentVersionName,
  currentVersionCode,
  updateDraft,
  latestManifest,
  updateChecking,
  updateInstalling,
  updateError,
  hasNewVersion,
  otaButtonView,
  hasUpdateIgnorePolicy,
  manifestCandidates,
  onUpdateDraftChange,
  onCheckForUpdate,
  onInstallUpdate,
  onResetUpdateIgnorePolicy,
  onExportConfig,
  onImportConfig,
  configExporting = false,
  configImporting = false,
  rollbackBackup,
  isRollingBack = false,
  onRollback,
  rollbackToPreviousEntry,
  onRollbackToPrevious,
}: SettingsUpdateUiProps) {
  // Display order uses stable machine identity, independent of route priority or live status.
  const routeCandidates = [...(manifestCandidates || [])].sort((left, right) => (
    formatCompactMachineName(left.label).localeCompare(formatCompactMachineName(right.label))
    || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  ));
  const installDisabled = otaButtonView
    ? (otaButtonView.action !== 'downloadAndInstall' || otaButtonView.disabled || updateInstalling)
    : (!hasNewVersion || !latestManifest?.apkUrl || updateInstalling);

  return (
    <div data-testid="settings-update-section" style={settingsSectionStyle()}>
      <SettingsSectionTitle>版本与升级</SettingsSectionTitle>

      <div>
        <div style={{ marginBottom: '8px', fontSize: '14px', fontWeight: 700 }}>更新清单地址</div>
        <AmbientInput
          type="url"
          value={updateDraft.manifestUrl}
          onChange={(event) =>
            onUpdateDraftChange((current) => ({
              ...current,
              manifestUrl: event.target.value,
              manifestSource: event.target.value.trim() ? 'user-saved' : 'none',
              explicitlySelected: event.target.value.trim() ? true : undefined,
            }))
          }
          placeholder="https://server.example.com/zterm/android/stable/latest.json"
          aria-label="更新清单地址"
          style={settingsInputStyle()}
        />
        {routeCandidates.length > 0 ? (
          <div
            data-testid="settings-update-machine-grid"
            style={{
              marginTop: '12px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 8rem), 1fr))',
              gap: '8px',
            }}
          >
            {routeCandidates.map((candidate) => {
              const selected = updateDraft.manifestUrl === candidate.manifestUrl;
              return (
                <AmbientButton
                  key={candidate.id}
                  type="button"
                  aria-label={formatManifestCandidateButtonLabel(candidate.label)}
                  aria-pressed={selected}
                  title={candidate.label}
                  onClick={() =>
                    onUpdateDraftChange((current) => ({
                      ...current,
                      manifestUrl: candidate.manifestUrl,
                      manifestSource: candidate.manifestSource,
                      explicitlySelected: true,
                    }))
                  }
                  style={{
                    height: 'auto',
                    minHeight: '44px',
                    padding: '6px 12px',
                    borderRadius: '12px',
                    border: selected
                      ? '1px solid var(--zterm-settings-accent-border)'
                      : '1px solid var(--zterm-skeu-edge-dark)',
                    backgroundColor: selected ? 'var(--zterm-skeu-material-active)' : 'var(--zterm-settings-field)',
                    color: selected ? 'var(--zterm-settings-accent)' : 'var(--zterm-settings-text)',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'flex-start',
                    gap: '7px',
                  }}
                >
                  <span style={{ minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                    {`${selected ? '●' : '○'} ${formatCompactMachineName(candidate.label)}`}
                  </span>
                </AmbientButton>
              );
            })}
          </div>
        ) : null}
      </div>

      <div style={{ display: 'grid', gap: '4px' }}>
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            fontSize: '15px',
            fontWeight: 600,
          }}
        >
          <AmbientInput
            type="checkbox"
            checked={updateDraft.autoCheckOnLaunch}
            onChange={(event) =>
              onUpdateDraftChange((current) => ({
                ...current,
                autoCheckOnLaunch: event.target.checked,
              }))
            }
          />
          启动时自动检查更新
        </label>
        <div style={{ fontSize: '12px', color: 'var(--zterm-settings-muted)', paddingLeft: '28px' }}>
          默认每 30 分钟后台检查并静默下载，下次启动时提示选择是否升级
        </div>
      </div>

      <div
        data-testid="settings-update-version-info"
        style={{
          display: 'grid',
          gap: '4px',
          padding: '10px',
          borderRadius: '10px',
          border: '1px solid var(--zterm-settings-border)',
          backgroundColor: 'var(--zterm-settings-field)',
          color: 'var(--zterm-settings-muted)',
          fontSize: '12px',
          lineHeight: 1.45,
        }}
      >
        <div>当前版本 {currentVersionName}</div>
        <div>内部版本号 versionCode {currentVersionCode}</div>
        {latestManifest ? (
          <>
          <div>最新版本 {latestManifest.versionName}</div>
          <div>最新内部版本号 versionCode {latestManifest.versionCode}</div>
          {latestManifest.publishedAt ? <div>发布时间 {latestManifest.publishedAt}</div> : null}
          </>
        ) : null}
      </div>

      {updateError ? (
        <div
          data-testid="settings-update-error"
          style={{ color: 'var(--zterm-settings-danger)', fontSize: '12px', lineHeight: 1.45 }}
        >
          {updateError}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
        <AmbientButton
          onClick={onCheckForUpdate}
          disabled={updateChecking}
          style={{
            minHeight: '44px',
            padding: '0 16px',
            borderRadius: '14px',
            border: '1px solid var(--zterm-settings-accent-border)',
            backgroundColor: 'var(--zterm-skeu-material)',
            color: 'var(--zterm-settings-accent)',
            fontWeight: 800,
            cursor: updateChecking ? 'wait' : 'pointer',
            opacity: updateChecking ? 0.72 : 1,
          }}
        >
          {updateChecking ? '检查中…' : '检查更新'}
        </AmbientButton>
        <AmbientButton
          onClick={onInstallUpdate}
          disabled={installDisabled}
          style={{
            minHeight: '44px',
            padding: '0 16px',
            borderRadius: '14px',
            border: 'none',
            backgroundColor: 'var(--zterm-settings-field)',
            color: 'var(--zterm-settings-accent)',
            fontWeight: 800,
            cursor: installDisabled ? 'not-allowed' : 'pointer',
            opacity: installDisabled ? 0.55 : 1,
          }}
       >
         {updateInstalling ? '准备安装…' : '下载并安装'}
       </AmbientButton>
        <AmbientButton
          onClick={onExportConfig}
          disabled={configExporting || configImporting}
          style={{
            minHeight: '44px',
            padding: '0 16px',
            borderRadius: '14px',
            border: 'none',
            backgroundColor: 'var(--zterm-settings-field)',
            color: 'var(--zterm-settings-text)',
            fontWeight: 800,
            cursor: configExporting || configImporting ? 'wait' : 'pointer',
            opacity: configExporting || configImporting ? 0.55 : 1,
          }}
        >
          {configExporting ? '导出中…' : '导出配置'}
        </AmbientButton>
        <AmbientButton
          onClick={onImportConfig}
          disabled={configImporting || configExporting}
          style={{
            minHeight: '44px',
            padding: '0 16px',
            borderRadius: '14px',
            border: 'none',
            backgroundColor: 'var(--zterm-settings-field)',
            color: 'var(--zterm-settings-text)',
            fontWeight: 800,
            cursor: configImporting || configExporting ? 'wait' : 'pointer',
            opacity: configImporting || configExporting ? 0.55 : 1,
          }}
        >
          {configImporting ? '导入中…' : '导入配置'}
        </AmbientButton>
        {rollbackBackup ? (
          <AmbientButton
            onClick={onRollback}
            disabled={isRollingBack}
            style={{
              minHeight: '44px',
              padding: '0 16px',
              borderRadius: '14px',
              border: 'none',
              backgroundColor: 'var(--zterm-settings-field)',
              color: 'var(--zterm-settings-text)',
              fontWeight: 800,
              cursor: isRollingBack ? 'wait' : 'pointer',
              opacity: isRollingBack ? 0.55 : 1,
            }}
          >
            {isRollingBack ? '正在回滚…' : `回退到 ${rollbackBackup.versionName}`}
          </AmbientButton>
        ) : null}
        {rollbackToPreviousEntry ? (
          <AmbientButton
            onClick={onRollbackToPrevious}
            disabled={isRollingBack}
            style={{
              minHeight: '44px',
              padding: '0 16px',
              borderRadius: '14px',
              border: 'none',
              backgroundColor: 'var(--zterm-settings-field)',
              color: 'var(--zterm-settings-text)',
              fontWeight: 800,
              cursor: isRollingBack ? 'wait' : 'pointer',
              opacity: isRollingBack ? 0.55 : 1,
            }}
          >
            {isRollingBack
              ? '正在回退到上一版本…'
              : `回退到上一版本 ${rollbackToPreviousEntry.sourceVersionName}`}
          </AmbientButton>
        ) : null}
        {hasUpdateIgnorePolicy ? (
          <AmbientButton
            onClick={onResetUpdateIgnorePolicy}
            style={{
              minHeight: '44px',
              padding: '0 16px',
              borderRadius: '14px',
              border: 'none',
              backgroundColor: 'var(--zterm-settings-field, #eef2f8)',
              color: 'var(--zterm-settings-text)',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            清除忽略
          </AmbientButton>
        ) : null}
      </div>
    </div>
  );
}
