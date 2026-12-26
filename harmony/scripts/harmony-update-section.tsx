import type { SettingsUpdateUiProps } from '../../android/src/lib/plugin-settings-update/settings-update-contract';
import { APP_PACKAGE_NAME } from '../../android/src/lib/app-version';
import { SettingsSectionTitle, settingsSectionStyle } from '../../android/src/components/settings/SettingsSection';
import { AmbientButton } from '../../android/src/components/ambient';
import { HARMONY_UPDATE_UNAVAILABLE } from './harmony-update';

interface HarmonyWindow extends Window {
  ZTermHarmonyOta?: {
    getStatusJson(): string;
  };
}

function readHarmonySourceTag(): { label: string; versionName: string; versionCode: number; percent: number; readyVersionName: string; canRollback: boolean; hasBridge: boolean } | null {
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
    };
    return {
      label: parsed.source === 'ota' ? '热更新 OTA' : '内置包',
      versionName: parsed.effectiveVersionName || '',
      versionCode: Number(parsed.effectiveVersionCode) || 0,
      percent: Number(parsed.percent) || 0,
      readyVersionName: parsed.readyVersionName || '',
      canRollback: Boolean(parsed.canRollback),
      hasBridge: true,
    };
  } catch {
    return null;
  }
}

export function AppUpdateSection(props: SettingsUpdateUiProps) {
  const busy = props.configExporting || props.configImporting;
  const ota = readHarmonySourceTag();
  const displayVersion = ota?.versionName || props.currentVersionName;
  const displayCode = ota?.versionCode || props.currentVersionCode;
  const actionKind: string = props.otaButtonView?.action ?? 'none';

  return (
    <div data-testid="settings-update-section" style={settingsSectionStyle()}>
      <SettingsSectionTitle>版本与升级</SettingsSectionTitle>
      <div>
        HarmonyOS 版本 {displayVersion}{' '}
        {ota ? <span style={{ opacity: 0.78, fontSize: 12 }}>({ota.label})</span> : null}
      </div>
      <div>内部版本号 versionCode {displayCode}</div>
      <div>应用标识 {APP_PACKAGE_NAME}</div>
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
          {props.updateError ? <div role="alert">{props.updateError}</div> : null}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <AmbientButton
              onClick={() => {
                if (actionKind === 'download' || actionKind === 'install') {
                  props.onInstallUpdate();
                } else {
                  props.onCheckForUpdate();
                }
              }}
              disabled={props.updateChecking || props.updateInstalling}
            >
              {props.otaButtonView?.label || '检查更新'}
            </AmbientButton>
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
