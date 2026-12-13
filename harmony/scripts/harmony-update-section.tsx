import type { SettingsUpdateUiProps } from '../../android/src/lib/plugin-settings-update/settings-update-contract';
import { APP_PACKAGE_NAME } from '../../android/src/lib/app-version';
import { SettingsSectionTitle, settingsSectionStyle } from '../../android/src/components/settings/SettingsSection';
import { AmbientButton } from '../../android/src/components/ambient';
import { HARMONY_UPDATE_UNAVAILABLE } from './harmony-update';

export function AppUpdateSection(props: SettingsUpdateUiProps) {
  const busy = props.configExporting || props.configImporting;
  return (
    <div data-testid="settings-update-section" style={settingsSectionStyle()}>
      <SettingsSectionTitle>版本与升级</SettingsSectionTitle>
      <div>HarmonyOS 版本 {props.currentVersionName}</div>
      <div>内部版本号 versionCode {props.currentVersionCode}</div>
      <div>应用标识 {APP_PACKAGE_NAME}</div>
      <div role="status">{HARMONY_UPDATE_UNAVAILABLE}</div>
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
