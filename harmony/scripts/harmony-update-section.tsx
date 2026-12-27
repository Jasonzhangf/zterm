import type { SettingsUpdateUiProps } from '../../android/src/lib/plugin-settings-update/settings-update-contract';
import { APP_PACKAGE_NAME } from '../../android/src/lib/app-version';
import { SettingsSectionTitle, settingsSectionStyle } from '../../android/src/components/settings/SettingsSection';
import { AmbientButton } from '../../android/src/components/ambient';
import { HARMONY_UPDATE_UNAVAILABLE } from './harmony-update';
import { projectHarmonyOtaUi } from '../src/operators/harmony-ota-ui-policy';

interface HarmonyWindow extends Window {
  ZTermHarmonyOta?: {
    getStatusJson(): string;
  };
}

interface HarmonyOtaSnapshot {
  label: string;
  versionName: string;
  versionCode: number;
  percent: number;
  readyVersionName: string;
  canRollback: boolean;
  lastCheckedAt: number;
  hasBridge: boolean;
}

function readHarmonySourceTag(): HarmonyOtaSnapshot | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as HarmonyWindow).ZTermHarmonyOta;
  if (!bridge) return null;
  try {
    const parsed = JSON.parse(bridge.getStatusJson()) as {
      source?: string;
      effectiveVersionName?: string;
      effectiveVersionCode?: number;
      percent?: number;
      readyVersionName?: string;
      canRollback?: boolean;
      lastCheckedAt?: number;
    };
    return {
      label: parsed.source === 'ota' ? '热更新 OTA' : '内置包',
      versionName: parsed.effectiveVersionName || '',
      versionCode: Number(parsed.effectiveVersionCode) || 0,
      percent: Number(parsed.percent) || 0,
      readyVersionName: parsed.readyVersionName || '',
      canRollback: Boolean(parsed.canRollback),
      lastCheckedAt: Number(parsed.lastCheckedAt) || 0,
      hasBridge: true,
    };
  } catch {
    return null;
  }
}

function formatCheckedTime(ts: number): string {
  try {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  } catch {
    return '';
  }
}

export function AppUpdateSection(props: SettingsUpdateUiProps) {
  const busy = props.configExporting || props.configImporting;
  const ota = readHarmonySourceTag();
  const displayVersion = ota?.versionName || props.currentVersionName;
  const displayCode = ota?.versionCode || props.currentVersionCode;
  const actionKind = props.otaButtonView?.action ?? 'none';
  const showInstallCta = actionKind === 'downloadAndInstall';
  const isUpToDate = projectHarmonyOtaUi({
    hasBridge: Boolean(ota),
    checking: Boolean(props.updateChecking),
    downloading: Boolean(props.updateInstalling),
    downloadedBytes: 0,
    totalBytes: 0,
    percent: ota?.percent ?? 0,
    readyVersionCode: ota?.readyVersionName ? 1 : 0,
    readyVersionName: ota?.readyVersionName ?? '',
    hasNewVersion: Boolean(props.hasNewVersion),
    availableVersionName: props.latestManifest?.versionName ?? '',
    lastCheckedAt: ota?.lastCheckedAt ?? 0,
    hasError: Boolean(props.updateError),
  }).isUpToDate;
  const checkedTime = ota && ota.lastCheckedAt > 0 ? formatCheckedTime(ota.lastCheckedAt) : '';

  return (
    <div data-testid="settings-update-section" style={settingsSectionStyle()}>
      <SettingsSectionTitle>版本与升级</SettingsSectionTitle>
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
        <div>
          HarmonyOS 版本 {displayVersion}{' '}
          {ota ? <span style={{ opacity: 0.82 }}>({ota.label})</span> : null}
        </div>
        <div>内部版本号 versionCode {displayCode}</div>
        <div>应用标识 {APP_PACKAGE_NAME}</div>
        {ota && props.latestManifest ? (
          <>
            <div>最新版本 {props.latestManifest.versionName}</div>
            {props.latestManifest.publishedAt ? <div>发布时间 {props.latestManifest.publishedAt}</div> : null}
          </>
        ) : null}
      </div>
      {ota ? (
        <>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={props.updateDraft.autoCheckOnLaunch}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                props.onUpdateDraftChange((current) => ({ ...current, autoCheckOnLaunch: checked }));
              }}
            />
            <span>自动检查并下载热更新</span>
          </label>
          {props.updateInstalling ? (
            <div style={{ display: 'grid', gap: 4 }}>
              <div role="status">正在下载热更新包… {ota.percent}%</div>
              <div style={{ height: 6, borderRadius: 999, background: 'rgba(148,163,184,0.28)', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${Math.min(100, Math.max(0, ota.percent))}%`,
                    background: 'var(--zterm-settings-accent, #3b82f6)',
                  }}
                />
              </div>
            </div>
          ) : null}
          {ota.readyVersionName ? (
            <div role="status">新版本 {ota.readyVersionName} 已校验就绪，点击应用立即重载。</div>
          ) : null}
          {isUpToDate ? (
            <div role="status" data-testid="harmony-ota-up-to-date" style={{ fontSize: 12, opacity: 0.82 }}>
              {checkedTime ? `当前已是最新版本（上次检查 ${checkedTime}）` : '当前已是最新版本'}
            </div>
          ) : null}
          {props.updateError ? <div role="alert">{props.updateError}</div> : null}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <AmbientButton
              data-testid="harmony-ota-check-button"
              onClick={props.onCheckForUpdate}
              disabled={props.updateChecking || props.updateInstalling}
            >
              {props.updateChecking ? '检查中…' : '检查更新'}
            </AmbientButton>
            {showInstallCta ? (
              <AmbientButton
                data-testid="harmony-ota-install-button"
                onClick={props.onInstallUpdate}
                disabled={props.updateInstalling || Boolean(props.otaButtonView?.disabled)}
              >
                {props.otaButtonView?.label || '下载更新'}
              </AmbientButton>
            ) : null}
            {ota.canRollback && props.onRollbackToPrevious ? (
              <AmbientButton onClick={props.onRollbackToPrevious} disabled={props.updateInstalling}>
                回滚上一版本
              </AmbientButton>
            ) : null}
          </div>
        </>
      ) : (
        <div role="status">{HARMONY_UPDATE_UNAVAILABLE}</div>
      )}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
        <AmbientButton onClick={props.onExportConfig} disabled={busy}>
          {props.configExporting ? '导出中…' : '导出配置'}
        </AmbientButton>
        <AmbientButton onClick={props.onImportConfig} disabled={busy}>
          {props.configImporting ? '导入中…' : '导入配置'}
        </AmbientButton>
      </div>
    </div>
  );
}
