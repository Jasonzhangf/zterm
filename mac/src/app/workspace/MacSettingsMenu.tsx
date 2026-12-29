import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  FILE_HUB_SHARE_DIR_NAME,
  TERMINAL_THEME_OPTIONS,
  createStorageSchemaTable,
  normalizeTerminalThemeId,
  parseAccountFileHubConfig,
  resolveFileHubShareDir,
  type AccountFileHubConfig,
  type FileHubStorageDeviceOption,
  type FileHubStorageKind,
  type Host,
  type TerminalThemeId,
  readAutoRemoteAudioEnabled,
  readAutoVirtualMicEnabled,
  subscribeAutoRemoteAudioEnabled,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
} from '@zterm/shared';

const MAC_TERMINAL_FONT_SIZE_KEY = 'zterm:mac-terminal-font-size:v1';
const TERMINAL_FONT_SIZE_OPTIONS = [12, 13, 14, 15, 16, 18] as const;

const MAC_TERMINAL_FONT_SIZE_STORAGE = createStorageSchemaTable({
  fontSize: {
    kind: 'custom',
    key: MAC_TERMINAL_FONT_SIZE_KEY,
    fallback: 14,
    parse: (raw: string | null): number => {
      const parsed = raw ? Number.parseInt(raw, 10) : 14;
      return Number.isFinite(parsed) && parsed >= 12 && parsed <= 18 ? parsed : 14;
    },
    serialize: (value: number): string => String(value),
  },
});

function readTerminalFontSize(): number {
  return MAC_TERMINAL_FONT_SIZE_STORAGE.fontSize.read();
}

function applyTerminalFontSize(size: number): void {
  try {
    document.documentElement.style.setProperty('--mac-terminal-font-size', `${size}px`);
  } catch {
    // ignore DOM style errors
  }
  MAC_TERMINAL_FONT_SIZE_STORAGE.fontSize.write(size);
}

type SettingsTabId = 'account' | 'appearance' | 'streaming' | 'hub' | 'about';

const SETTINGS_TABS: ReadonlyArray<{ readonly id: SettingsTabId; readonly label: string }> = Object.freeze([
  { id: 'account', label: '基础与账号' },
  { id: 'appearance', label: '外观与终端' },
  { id: 'streaming', label: '串流' },
  { id: 'hub', label: '中转站' },
  { id: 'about', label: '关于' },
]);
import type {
  DesktopPresentationArrangement,
  SyncedWindowGroup,
} from '@zterm/shared/workspace/synced-layout';
import { MinimalIcon } from '../../components/MinimalIcon';
import {
  readClipboardSyncEnabled,
  writeClipboardSyncEnabled,
} from '../remote-window/mac-remote-window-stage-helpers';
import type {
  MacAppPreferences,
  MacLayoutProfile,
  MacStartupRestoreMode,
} from './layout-profile-operator';
import { getMacProfileSyncStatus } from './layout-sync-operator';
import {
  MAC_SETTINGS_FILE_HUB_VIEW_CHIPS,
  MAC_SETTINGS_FILE_HUB_VIEW_TABLE,
  MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS,
  MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE,
  MAC_SETTINGS_RESTORE_MODE_OPTIONS,
  MAC_SETTINGS_THEME_OPTIONS,
  resolveSyncStatusLabel,
} from '../../operators/mac-settings-menu-chips';

export interface MacLayoutSyncConflictPrompt {
  readonly kind: 'upload' | 'download';
  readonly targetName: string;
  readonly actionLabel: string;
  readonly message: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const SECTION_STYLE = {
  display: 'flex' as const,
  flexDirection: 'column' as const,
  gap: 8,
  paddingTop: 8,
  borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)',
};

const RENAME_INPUT_STYLE = {
  flex: 1,
  minWidth: 0,
  background: 'var(--shell-panelBg)',
  color: 'var(--shell-panelText)',
  border: '1px solid var(--shell-panelMuted)',
  borderRadius: 6,
  padding: '2px 6px',
  fontSize: 11,
};

interface InlineRenameEditorProps {
  inputTestId: string;
  saveTestId: string;
  value: string;
  onChange: (next: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}

function InlineRenameEditor({
  inputTestId,
  saveTestId,
  value,
  onChange,
  onCommit,
  onCancel,
}: InlineRenameEditorProps) {
  return (
    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
      <input
        type="text"
        data-testid={inputTestId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
                    if ((e.key === 'Enter' && value.trim())) onCommit();
        }}
        style={RENAME_INPUT_STYLE}
      />
      <button
        type="button"
        className="mac-primary-button"
        data-testid={saveTestId}
        onClick={() => {
if ((!value.trim())) return undefined;
onCommit();
return undefined;
}}
        style={{ minHeight: 24, padding: '0 6px', fontSize: 11 }}
      >
        确定
      </button>
      <button
        type="button"
        className="mac-secondary-button"
        onClick={onCancel}
        style={{ minHeight: 24, padding: '0 6px', fontSize: 11 }}
      >
        取消
      </button>
    </div>
  );
}

interface MacSettingsMenuProps {
  open: boolean;
  children?: ReactNode;
  onClose: () => void;
  profiles: MacLayoutProfile[];
  hosts?: Host[];
  preferences: MacAppPreferences;
  relayUsername: string | null;
  cloudLayouts?: SyncedWindowGroup[];
  syncBusy?: boolean;
  syncMessage?: string | null;
  pendingSyncConflict?: MacLayoutSyncConflictPrompt | null;
  onSaveProfile: (name: string) => void;
  onRenameProfile?: (profileId: string, nextName: string) => void;
  onChangeProfilePresentation?: (profileId: string, presentation: DesktopPresentationArrangement) => void;
  onSharedWorkspace?: (action: 'save' | 'restore') => void;
  sharedWorkspaceStatus?: string;
  restoringSharedWorkspace?: boolean;
  onRestoreProfile: (profileId: string) => void;
  onSetDefaultProfile: (profileId: string) => void;
  onDeleteProfile: (profileId: string) => void;
  onRefreshCloudLayouts?: () => void;
  onUploadProfile?: (profileId: string) => void;
  onDownloadCloudLayout?: (cloudId: string) => void;
  onRenameCloudLayout?: (cloudId: string, nextName: string) => void;
  onDeleteCloudLayout?: (cloudId: string) => void;
  onUpdatePreferences: (next: MacAppPreferences) => void;
  onOpenRelayLogin: () => void;
  onOpenFiles: () => void;
  onNewWindow: () => void;
  onOpenConnectionLauncher: () => void;
  terminalThemeId?: string;
  onChangeTerminalThemeId?: (themeId: TerminalThemeId) => void;
}

export function MacSettingsMenu({
  open,
  children,
  onClose,
  profiles,
  hosts = [],
  preferences,
  relayUsername,
  cloudLayouts = [],
  syncBusy = false,
  syncMessage = null,
  pendingSyncConflict = null,
  onSaveProfile,
  onRenameProfile,
  onChangeProfilePresentation,
  onSharedWorkspace,
  sharedWorkspaceStatus,
  restoringSharedWorkspace,
  onRestoreProfile,
  onSetDefaultProfile,
  onDeleteProfile,
  onRefreshCloudLayouts,
  onUploadProfile,
  onDownloadCloudLayout,
  onRenameCloudLayout,
  onDeleteCloudLayout,
  onUpdatePreferences,
  onOpenRelayLogin,
  onOpenFiles,
  onNewWindow,
  onOpenConnectionLauncher,
  terminalThemeId,
  onChangeTerminalThemeId,
}: MacSettingsMenuProps) {
const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTabId>('account');
const [terminalFontSize, setTerminalFontSize] = useState<number>(() => readTerminalFontSize());
const [profileNameDraft, setProfileNameDraft] = useState('');
const [renamingProfileId, setRenamingProfileId] = useState<string | null>(null);
const [renamingProfileDraft, setRenamingProfileDraft] = useState('');
const [renamingCloudId, setRenamingCloudId] = useState<string | null>(null);
const [renamingCloudDraft, setRenamingCloudDraft] = useState('');
const [autoMic, setAutoMic] = useState<boolean>(() => readAutoVirtualMicEnabled());
const [autoAudio, setAutoAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
const [clipboardSync, setClipboardSync] = useState<boolean>(readClipboardSyncEnabled);
const [hubStorageDevices, setHubStorageDevices] = useState<FileHubStorageDeviceOption[]>([]);
const [hubSelectedDeviceId, setHubSelectedDeviceId] = useState('');
const [hubRootDraft, setHubRootDraft] = useState('');
const [hubShareDirDraft, setHubShareDirDraft] = useState(FILE_HUB_SHARE_DIR_NAME);
const [hubMountDraft, setHubMountDraft] = useState('');
const [hubSaving, setHubSaving] = useState(false);
const [hubRegisterOpen, setHubRegisterOpen] = useState(false);
const [hubRegisterHostId, setHubRegisterHostId] = useState('');
const [hubRegisterKind, setHubRegisterKind] = useState<FileHubStorageKind>('nas');
const [hubStatusMsg, setHubStatusMsg] = useState<string | null>(null);
const [hubErrorMsg, setHubErrorMsg] = useState<string | null>(null);
useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoAudio), []);
useEffect(() => {
  applyTerminalFontSize(terminalFontSize);
}, [terminalFontSize]);
const applyHubSnapshot = useCallback(
    (parsedConfig: AccountFileHubConfig, remoteDevices: readonly FileHubStorageDeviceOption[]) => {
      const byId = new Map<string, FileHubStorageDeviceOption>();
      for (const host of hosts) if ((host.isStorageDevice && host.storageProfile)) {
          const deviceId = host.relayDeviceId ?? host.id;
          byId.set(deviceId, {
            deviceId,
            daemonHostId: host.id,
            displayName: host.storageProfile.label ?? host.name,
            storageKind: host.storageProfile.storageKind,
            defaultRootPath: host.storageProfile.defaultRootPath,
            shareDirName: host.storageProfile.shareDirName || FILE_HUB_SHARE_DIR_NAME,
            ...(host.storageProfile.localMountPath ? { localMountPath: host.storageProfile.localMountPath } : {}),
            source: 'daemon-registered',
          });
        }
      for (const dev of parsedConfig.registeredStorageDevices) byId.set(dev.deviceId, dev);
      for (const dev of remoteDevices) byId.set(dev.deviceId, dev);
      const list = Array.from(byId.values());
      setHubStorageDevices(list);
      const preferred =
        (parsedConfig.defaultStorageDeviceId && list.find((d) => d.deviceId === parsedConfig.defaultStorageDeviceId)?.deviceId)
        ?? list[0]?.deviceId
        ?? '';
      setHubSelectedDeviceId((prev) => (prev && list.some((d) => d.deviceId === prev) ? prev : preferred));
      const chosen = list.find((d) => d.deviceId === preferred) ?? list[0];
            if ((parsedConfig.defaultStorageRoot || chosen?.defaultRootPath)) setHubRootDraft(parsedConfig.defaultStorageRoot || chosen?.defaultRootPath || '');
            if ((parsedConfig.shareDirName || chosen?.shareDirName)) setHubShareDirDraft(parsedConfig.shareDirName || chosen?.shareDirName || FILE_HUB_SHARE_DIR_NAME);
            if ((parsedConfig.localMountRoot !== undefined)) setHubMountDraft(parsedConfig.localMountRoot);
      else if ((chosen?.localMountPath)) setHubMountDraft(chosen.localMountPath);
    },
    [hosts],
  );
useEffect(() => {
if ((!open)) return undefined;
const hubApi = typeof window !== 'undefined' ? window.ztermMac?.fileHub : undefined;
if ((!hubApi)) return undefined;
let cancelled = false;
void Promise.all([
      hubApi.storageList ? hubApi.storageList().catch(() => null) : Promise.resolve(null),
      hubApi.configGet ? hubApi.configGet().catch(() => null) : Promise.resolve(null),
    ]).then(([storageRes, configRes]) => {
if ((cancelled)) return undefined;
const parsedConfig = configRes?.ok && configRes.config
        ? parseAccountFileHubConfig(configRes.config)
        : parseAccountFileHubConfig({
            defaultStorageDeviceId: storageRes?.defaultStorageDeviceId ?? undefined,
            defaultStorageRoot: storageRes?.defaultStorageRoot ?? undefined,
            shareDirName: storageRes?.shareDirName ?? FILE_HUB_SHARE_DIR_NAME,
            registeredStorageDevices: storageRes?.devices ?? [],
          });
const devices = (storageRes?.ok && Array.isArray(storageRes.devices) && storageRes.devices.length > 0)
        ? storageRes.devices
        : (configRes?.ok && Array.isArray(configRes.storageDevices) && configRes.storageDevices.length > 0)
          ? configRes.storageDevices
          : parsedConfig.registeredStorageDevices;
applyHubSnapshot(parsedConfig, devices);
return undefined;
});
return () => {
      cancelled = true;
    };
}, [open, applyHubSnapshot]);
if ((!open)) return null;
const syncView = MAC_SETTINGS_PROFILE_SYNC_VIEW_CHIPS.run(MAC_SETTINGS_PROFILE_SYNC_VIEW_TABLE, {
    relayUsername,
    cloudLayoutCount: cloudLayouts.length,
  });
const handleSave = () => {
    const name = profileNameDraft.trim() || `布局 ${profiles.length + 1}`;
    onSaveProfile(name);
    setProfileNameDraft('');
  };
const setMode = (mode: MacStartupRestoreMode) => {
    onUpdatePreferences({ ...preferences, startupRestoreMode: mode });
  };
return (
    <div
      data-testid="mac-settings-menu-backdrop"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1400,
        background: 'rgba(2, 6, 23, 0.45)',
      }}
    >
      <div
        data-testid="mac-settings-menu"
        className="mac-settings-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          top: 44,
          right: 8,
          left: 'auto',
          width: 460,
          maxWidth: 'calc(100vw - 16px)',
          maxHeight: 'calc(100vh - 60px)',
          overflowY: 'auto',
          background: 'var(--shell-panelSurface)',
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 38%, transparent)',
          borderRadius: 10,
          padding: 16,
          boxSizing: 'border-box',
          color: 'var(--shell-panelText)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 14, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <MinimalIcon name="settings" size={15} /> 设置
          </span>
          <button type="button" className="mac-secondary-button" onClick={onClose} style={{ minHeight: 26, padding: '0 10px' }}>
            关闭
          </button>
        </div>

        <div role="tablist" aria-label="设置分类" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', paddingBottom: 4, borderBottom: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)' }}>
          {SETTINGS_TABS.map((tab) => {
            const active = activeSettingsTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`mac-settings-tab-${tab.id}`}
                className="mac-secondary-button mac-settings-tab"
                onClick={() => setActiveSettingsTab(tab.id)}
                style={{
                  minHeight: 28,
                  padding: '0 10px',
                  fontSize: 12,
                  fontWeight: active ? 600 : 500,
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {activeSettingsTab === 'appearance' ? (
        <>
        {/* Appearance Theme */}
        <section style={{ ...SECTION_STYLE, borderTop: 'none', paddingTop: 0 }}>
          <span style={{ fontWeight: 600 }}>外观主题</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {MAC_SETTINGS_THEME_OPTIONS.map(([mode, label]) => {
              const active = preferences.themeMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-theme-mode-${mode}`}
                  aria-pressed={active}
                  onClick={() => onUpdatePreferences({ ...preferences, themeMode: mode })}
                  style={{
                    flex: '1 1 76px',
                    minHeight: 30,
                    fontSize: 12,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Terminal Font Size & Theme */}
        <section style={SECTION_STYLE}>
          <span style={{ fontWeight: 600 }}>终端字号</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {TERMINAL_FONT_SIZE_OPTIONS.map((size) => (
              <button
                key={size}
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-terminal-font-size-${size}`}
                aria-pressed={terminalFontSize === size}
                onClick={() => setTerminalFontSize(size)}
                style={{ minHeight: 28, minWidth: 44, fontSize: 12, padding: '0 8px' }}
              >
                {size}px
              </button>
            ))}
          </div>
        </section>

        {onChangeTerminalThemeId ? (
          <section style={SECTION_STYLE}>
            <span style={{ fontWeight: 600 }}>终端配色</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {TERMINAL_THEME_OPTIONS.map((preset) => {
                const active = normalizeTerminalThemeId(terminalThemeId) === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-terminal-theme-${preset.id}`}
                    aria-pressed={active}
                    onClick={() => onChangeTerminalThemeId(preset.id)}
                    style={{
                      flex: '1 1 110px',
                      minHeight: 30,
                      fontSize: 11,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      justifyContent: 'center',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 999,
                        background: preset.background,
                        border: '1px solid rgba(148, 163, 184, 0.5)',
                        flexShrink: 0,
                      }}
                    />
                    <span>{preset.name}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}
        </>
        ) : null}

        {activeSettingsTab === 'account' ? (
        <>
        {/* ZTerm Relay Account */}
        <section style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2, overflowWrap: 'anywhere' }}>
            <span style={{ fontWeight: 600 }}>ZTerm 账号同步</span>
            <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
              {syncView.accountSubtitle}
            </span>
          </div>
          <button
            type="button"
            className={syncView.accountButtonClass}
            data-testid="mac-settings-relay-account-btn"
            onClick={() => { onClose(); onOpenRelayLogin(); }}
            style={{ minHeight: 28, padding: '0 10px', fontSize: 12, whiteSpace: 'nowrap' }}
          >
            {syncView.accountButtonLabel}
          </button>
        </section>

        {/* Section 1: Layout Profiles */}
        <section style={SECTION_STYLE}>
          <span style={{ fontWeight: 600 }}>布局 Profile（多版本保存与恢复）</span>
          {onSharedWorkspace && (
            <div>
              <button type="button" className="mac-secondary-button" disabled={restoringSharedWorkspace} onClick={() => onSharedWorkspace('save')}>保存当前标签页为共享工作台</button>
              <button type="button" className="mac-secondary-button" disabled={restoringSharedWorkspace} onClick={() => onSharedWorkspace('restore')}>恢复共享工作台到当前标签页</button>
              {sharedWorkspaceStatus && <p role="status">{sharedWorkspaceStatus}</p>}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              data-testid="mac-profile-name-input"
              placeholder="输入 Profile 名称（如：双屏开发）"
              value={profileNameDraft}
              onChange={(e) => setProfileNameDraft(e.target.value)}
              onKeyDown={(e) => {
                                if ((e.key === 'Enter')) handleSave();
              }}
              style={{
                flex: 1,
                minWidth: 0,
                background: 'var(--shell-panelBg)',
                color: 'var(--shell-panelText)',
                border: '1px solid var(--shell-panelMuted)',
                borderRadius: 8,
                padding: '5px 8px',
                fontSize: 12,
              }}
            />
            <button
              type="button"
              className="mac-primary-button"
              data-testid="mac-profile-save-btn"
              onClick={handleSave}
              style={{ minHeight: 28, padding: '0 10px', fontSize: 12 }}
            >
              另存为 Profile
            </button>
          </div>
          {profiles.length === 0 ? (
            <div style={{ color: 'var(--shell-panelMuted)', fontSize: 12 }}>暂无保存的布局 Profile</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {profiles.map((profile) => {
                const syncMeta = getMacProfileSyncStatus(profile, hosts, cloudLayouts);
                const isRenaming = renamingProfileId === profile.id;
                return (
                  <div
                    key={profile.id}
                    data-testid={`mac-profile-item-${profile.id}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 8,
                      flexWrap: 'wrap',
                      background: profile.isDefault ? 'var(--shell-panelActive)' : 'var(--shell-panelBg)',
                      border: profile.isDefault ? '1px solid currentColor' : '1px solid transparent',
                    }}
                  >
                    <div style={{ flex: '1 1 110px', minWidth: 0 }}>
                      {isRenaming ? (
                        <InlineRenameEditor
                          inputTestId={`mac-profile-rename-input-${profile.id}`}
                          saveTestId={`mac-profile-rename-save-${profile.id}`}
                          value={renamingProfileDraft}
                          onChange={setRenamingProfileDraft}
                          onCommit={() => {
                            onRenameProfile?.(profile.id, renamingProfileDraft);
                            setRenamingProfileId(null);
                          }}
                          onCancel={() => setRenamingProfileId(null)}
                        />
                      ) : (
                        <>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            <span>{profile.name}</span>
                            {profile.isDefault ? <MinimalIcon name="star-filled" size={12} style={{ color: '#fbbf24' }} /> : null}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
                            {profile.appTabs.length} 个标签页 · {resolveSyncStatusLabel(syncMeta.status)}
                          </div>
                        </>
                      )}
                    </div>
                    {onChangeProfilePresentation && (
                      <select
                        aria-label={`${profile.name} 桌面排版`}
                        data-testid={`mac-profile-presentation-${profile.id}`}
                        value={profile.presentation ?? 'auto'}
                        onChange={(e) =>
                          onChangeProfilePresentation(
                            profile.id,
                            e.target.value as DesktopPresentationArrangement,
                          )
                        }
                        style={{
                          minHeight: 26,
                          fontSize: 11,
                          borderRadius: 6,
                          background: 'var(--shell-panelBg)',
                          color: 'var(--shell-panelText)',
                          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 40%, transparent)',
                          padding: '0 4px',
                        }}
                      >
                        <option value="auto">自动</option>
                        <option value="grid">网格</option>
                        <option value="columns">竖排</option>
                        <option value="tabs">标签页</option>
                      </select>
                    )}
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-profile-restore-${profile.id}`}
                      onClick={() => {
                        onRestoreProfile(profile.id);
                        onClose();
                      }}
                      style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                    >
                      恢复
                    </button>
                    {onRenameProfile && !isRenaming && (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-profile-rename-${profile.id}`}
                        onClick={() => {
                          setRenamingProfileId(profile.id);
                          setRenamingProfileDraft(profile.name);
                        }}
                        style={{ minHeight: 26, padding: '0 7px', fontSize: 11 }}
                      >
                        重命名
                      </button>
                    )}
                    {onUploadProfile && (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-profile-upload-${profile.id}`}
                        disabled={!relayUsername || syncBusy}
                        onClick={() => onUploadProfile(profile.id)}
                        style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                      >
                        上传
                      </button>
                    )}
                    {!profile.isDefault ? (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        onClick={() => onSetDefaultProfile(profile.id)}
                        style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                      >
                        设为默认
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="mac-secondary-button"
                      onClick={() => onDeleteProfile(profile.id)}
                      style={{ minHeight: 26, padding: '0 7px', fontSize: 11 }}
                    >
                      删
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {pendingSyncConflict && (
            <div
              role="alert"
              data-testid="mac-layout-sync-conflict"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'color-mix(in srgb, #f59e0b 16%, transparent)',
                border: '1px solid #f59e0b',
                fontSize: 12,
              }}
            >
              <span>{pendingSyncConflict.message}</span>
              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="mac-primary-button"
                  data-testid="mac-layout-sync-conflict-confirm"
                  onClick={pendingSyncConflict.onConfirm}
                  style={{ minHeight: 26, padding: '0 10px', fontSize: 11 }}
                >
                  {pendingSyncConflict.actionLabel}
                </button>
                <button
                  type="button"
                  className="mac-secondary-button"
                  onClick={pendingSyncConflict.onCancel}
                  style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {syncMessage && (
            <div role="status" data-testid="mac-layout-sync-status" style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
              {syncMessage}
            </div>
          )}

          {(onRefreshCloudLayouts || cloudLayouts.length > 0) && (
            <div
              data-testid="mac-cloud-layouts-section"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                paddingTop: 6,
                borderTop: '1px dashed color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>云端同步布局（多机共享）</span>
                {onRefreshCloudLayouts && (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-cloud-layouts-refresh"
                    disabled={!relayUsername || syncBusy}
                    onClick={onRefreshCloudLayouts}
                    style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }}
                  >
                    {syncBusy ? '同步中…' : '刷新云端'}
                  </button>
                )}
              </div>
              {syncView.cloudListState !== 'populated' ? (
                <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>{syncView.cloudEmptyMessage}</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {cloudLayouts.map((cloud) => {
                    const isCloudRenaming = renamingCloudId === cloud.id;
                    return (
                      <div
                        key={cloud.id}
                        data-testid={`mac-cloud-layout-item-${cloud.id}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 8px',
                          borderRadius: 8,
                          flexWrap: 'wrap',
                          background: 'var(--shell-panelBg)',
                        }}
                      >
                        <div style={{ flex: '1 1 110px', minWidth: 0 }}>
                          {isCloudRenaming ? (
                            <InlineRenameEditor
                              inputTestId={`mac-cloud-rename-input-${cloud.id}`}
                              saveTestId={`mac-cloud-rename-save-${cloud.id}`}
                              value={renamingCloudDraft}
                              onChange={setRenamingCloudDraft}
                              onCommit={() => {
                                onRenameCloudLayout?.(cloud.id, renamingCloudDraft);
                                setRenamingCloudId(null);
                              }}
                              onCancel={() => setRenamingCloudId(null)}
                            />
                          ) : (
                            <>
                              <div style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {cloud.name}
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
                                {cloud.items.length} 个窗口 · v{cloud.version}
                              </div>
                            </>
                          )}
                        </div>
                        {onDownloadCloudLayout && (
                          <button
                            type="button"
                            className="mac-secondary-button"
                            data-testid={`mac-cloud-layout-download-${cloud.id}`}
                            disabled={syncBusy}
                            onClick={() => onDownloadCloudLayout(cloud.id)}
                            style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }}
                          >
                            下载
                          </button>
                        )}
                        {onRenameCloudLayout && !isCloudRenaming && (
                          <button
                            type="button"
                            className="mac-secondary-button"
                            data-testid={`mac-cloud-layout-rename-${cloud.id}`}
                            disabled={syncBusy}
                            onClick={() => {
                              setRenamingCloudId(cloud.id);
                              setRenamingCloudDraft(cloud.name);
                            }}
                            style={{ minHeight: 24, padding: '0 7px', fontSize: 11 }}
                          >
                            重命名
                          </button>
                        )}
                        {onDeleteCloudLayout && (
                          <button
                            type="button"
                            className="mac-secondary-button"
                            data-testid={`mac-cloud-layout-delete-${cloud.id}`}
                            disabled={syncBusy}
                            onClick={() => onDeleteCloudLayout(cloud.id)}
                            style={{ minHeight: 24, padding: '0 7px', fontSize: 11 }}
                          >
                            删除
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
        </>
        ) : null}

        {activeSettingsTab === 'streaming' ? (
        <>
        {/* Startup Restore Preferences */}
        <section style={{ ...SECTION_STYLE, borderTop: 'none', paddingTop: 0 }}>
          <span style={{ fontWeight: 600 }}>启动恢复策略</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {MAC_SETTINGS_RESTORE_MODE_OPTIONS.map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-restore-mode-${mode}`}
                onClick={() => setMode(mode)}
                style={{
                  flex: '1 1 76px',
                  minHeight: 28,
                  fontSize: 11,
                }}
                aria-pressed={preferences.startupRestoreMode === mode}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="mac-switch-row">
            <span>启动默认勾选恢复 TUI 终端</span>
            <span className="mac-switch">
              <input
                type="checkbox"
                checked={preferences.autoRestoreTui}
                onChange={(e) => onUpdatePreferences({ ...preferences, autoRestoreTui: e.target.checked })}
              />
              <span className="mac-switch-track"><span className="mac-switch-thumb" /></span>
            </span>
          </label>
          <label className="mac-switch-row">
            <span>启动默认勾选恢复桌面串流</span>
            <span className="mac-switch">
              <input
                type="checkbox"
                checked={preferences.autoRestoreStream}
                onChange={(e) => onUpdatePreferences({ ...preferences, autoRestoreStream: e.target.checked })}
              />
              <span className="mac-switch-track"><span className="mac-switch-thumb" /></span>
            </span>
          </label>
          {preferences.lastConfirmedLayoutSignature ? (
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-reset-restore-memory-btn"
              onClick={() => onUpdatePreferences({ ...preferences, lastConfirmedLayoutSignature: null })}
              style={{ minHeight: 28, fontSize: 11 }}
            >
              取消自动恢复记忆（下次启动重新询问）
            </button>
          ) : null}
        </section>

        {/* Standard Quick Defaults */}
        <section style={SECTION_STYLE}>
          <span style={{ fontWeight: 600 }}>默认快捷配置</span>
          <label className="mac-switch-row">
            <span>串流后自动同步剪贴板</span>
            <span className="mac-switch">
              <input
                type="checkbox"
                checked={clipboardSync}
                onChange={(e) => {
                  const next = e.target.checked;
                  setClipboardSync(next);
                  writeClipboardSyncEnabled(next);
                }}
              />
              <span className="mac-switch-track"><span className="mac-switch-thumb" /></span>
            </span>
          </label>
          <label className="mac-switch-row">
            <span>串流后默认开启麦克风透传</span>
            <span className="mac-switch">
              <input
                type="checkbox"
                checked={autoMic}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoMic(next);
                  writeAutoVirtualMicEnabled(next);
                }}
              />
              <span className="mac-switch-track"><span className="mac-switch-thumb" /></span>
            </span>
          </label>
          <label className="mac-switch-row">
            <span>串流后默认播放远端声音</span>
            <span className="mac-switch">
              <input
                type="checkbox"
                checked={autoAudio}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoAudio(next);
                  writeAutoRemoteAudioEnabled(next);
                }}
              />
              <span className="mac-switch-track"><span className="mac-switch-thumb" /></span>
            </span>
          </label>
        </section>
        </>
        ) : null}

        {activeSettingsTab === 'hub' ? (
        /* File Hub Standard Storage Settings */
        <section
          data-testid="mac-settings-file-hub-section"
          style={{ ...SECTION_STYLE, borderTop: 'none', paddingTop: 0 }}
        >
          {(() => {
            const registeredIds = new Set(hubStorageDevices.map((d) => d.deviceId));
            const registerableHosts = hosts.filter(
              (h) => !registeredIds.has(h.relayDeviceId ?? h.id) && !registeredIds.has(h.id),
            );
            const fileHubView = MAC_SETTINGS_FILE_HUB_VIEW_CHIPS.run(MAC_SETTINGS_FILE_HUB_VIEW_TABLE, {
              storageDeviceCount: hubStorageDevices.length,
              registerableHostCount: registerableHosts.length,
              registerOpen: hubRegisterOpen,
            });
            const activeStorage =
              hubStorageDevices.find((d) => d.deviceId === hubSelectedDeviceId)
              ?? hubStorageDevices[0]
              ?? null;
            const hubApi = typeof window !== 'undefined' ? window.ztermMac?.fileHub : undefined;

            const handleSaveHubDefault = async () => {
if ((!hubApi?.configSet)) {
setHubErrorMsg('当前 Mac 桥接不支持保存默认存储配置');
return;
}
return (async () => {
setHubSaving(true);
setHubErrorMsg(null);
setHubStatusMsg(null);
try {
                const deviceId = (hubSelectedDeviceId || activeStorage?.deviceId || '').trim();
                const rootPath = hubRootDraft.trim();
                if (!rootPath) {
                  setHubErrorMsg('请先填写存储根目录');
                  return;
                }
                const shareDirName = hubShareDirDraft.trim() || FILE_HUB_SHARE_DIR_NAME;
                const res = await hubApi!.configSet!({
                  deviceId: deviceId || undefined,
                  rootPath,
                  shareDirName,
                  localMountRoot: hubMountDraft.trim() || undefined,
                });
                if ((!res.ok)) {
                  setHubErrorMsg(res.error ?? '保存默认存储配置失败');
                  return;
                }
                                if ((res.config)) {
                  const parsed = parseAccountFileHubConfig(res.config);
                  applyHubSnapshot(parsed, parsed.registeredStorageDevices);
                }
                setHubStatusMsg(
                  `已保存默认共享路径：${resolveFileHubShareDir(rootPath, shareDirName)}${res.syncedToRelay === false ? '（仅本地）' : '（已同步账号）'}`,
                );
              } catch (err) {
                setHubErrorMsg(err instanceof Error ? err.message : String(err));
              } finally {
                setHubSaving(false);
              }
})();
};

            const handleRegisterStorage = async () => {
if ((!hubApi?.storageRegister)) {
setHubErrorMsg('当前 Mac 桥接不支持标注存储设备');
return;
}
return (async () => {
const chosenHost = registerableHosts.find((h) => h.id === hubRegisterHostId) ?? registerableHosts[0];
const device = chosenHost ? (chosenHost.relayDeviceId ?? chosenHost.id) : hubSelectedDeviceId.trim();
const rootPath = hubRootDraft.trim();
if ((!rootPath)) {
setHubErrorMsg('请先填写存储根目录');
return;
}
if ((!device)) {
setHubErrorMsg('请选择要标注的存储设备');
return;
}
return (async () => {
setHubSaving(true);
setHubErrorMsg(null);
setHubStatusMsg(null);
try {
                const res = await hubApi!.storageRegister!({
                  device,
                  rootPath,
                  storageKind: hubRegisterKind,
                  shareDirName: hubShareDirDraft.trim() || FILE_HUB_SHARE_DIR_NAME,
                  localMountPath: hubMountDraft.trim() || undefined,
                  label: chosenHost?.name,
                  setDefault: true,
                });
                if ((!res.ok)) {
                  setHubErrorMsg(res.error ?? '标注存储设备失败');
                  return;
                }
                                if ((res.config)) {
                  const parsed = parseAccountFileHubConfig(res.config);
                  applyHubSnapshot(parsed, parsed.registeredStorageDevices);
                  setHubSelectedDeviceId(parsed.defaultStorageDeviceId ?? device);
                }
                setHubRegisterOpen(false);
                setHubStatusMsg(
                  `已标注存储设备并设为默认：${chosenHost?.name || device} (${resolveFileHubShareDir(rootPath, hubShareDirDraft.trim() || FILE_HUB_SHARE_DIR_NAME)})`,
                );
              } catch (err) {
                setHubErrorMsg(err instanceof Error ? err.message : String(err));
              } finally {
                setHubSaving(false);
              }
})();
})();
};

            return (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontWeight: 600 }}>跨端文件中转站 (File Hub)</span>
                  {fileHubView.showRegisterToggle ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid="mac-settings-file-hub-register-toggle"
                      onClick={() => {
                        setHubRegisterOpen((v) => !v);
                                                if ((!hubRegisterHostId && registerableHosts[0])) setHubRegisterHostId(registerableHosts[0].id);
                      }}
                      style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                    >
                      {fileHubView.registerToggleLabel}
                    </button>
                  ) : null}
                </div>
                <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
                  仅列出已标注为存储类的设备；只有 1 台时自动作为默认，上传文件统一写入共享目录 (share/)。
                </span>
                {fileHubView.mode === 'empty' ? (
                  <div
                    data-testid="mac-settings-file-hub-empty"
                    style={{ fontSize: 11, padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(148,163,184,0.22)' }}
                  >
                    暂未发现存储类设备，请先在 NAS 或存储服务器上标注存储角色，或点击右上角“+ 标注存储设备”。
                  </div>
                ) : fileHubView.mode === 'single-default' ? (
                  <div
                    data-testid="mac-settings-file-hub-single-default"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 11,
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: '1px solid rgba(148,163,184,0.25)',
                    }}
                  >
                    <span>
                      [存储 · {hubStorageDevices[0]!.storageKind.toUpperCase()}] {hubStorageDevices[0]!.displayName}
                    </span>
                    <span style={{ color: 'var(--shell-panelMuted)' }}>已自动设为默认</span>
                  </div>
                ) : (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>默认存储设备</span>
                    <select
                      data-testid="mac-settings-file-hub-storage-select"
                      value={activeStorage?.deviceId ?? ''}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setHubSelectedDeviceId(nextId);
                        const matched = hubStorageDevices.find((d) => d.deviceId === nextId);
                                                if ((matched)) {
                          setHubRootDraft(matched.defaultRootPath);
                          setHubShareDirDraft(matched.shareDirName || FILE_HUB_SHARE_DIR_NAME);
                                                    if ((matched.localMountPath !== undefined)) setHubMountDraft(matched.localMountPath);
                        }
                      }}
                      style={{ padding: '4px 6px', borderRadius: 6, border: '1px solid rgba(148,163,184,0.25)', background: 'transparent', color: 'inherit' }}
                    >
                      {hubStorageDevices.map((dev) => (
                        <option key={dev.deviceId} value={dev.deviceId}>
                          [{dev.storageKind.toUpperCase()}] {dev.displayName} ({resolveFileHubShareDir(dev.defaultRootPath, dev.shareDirName)})
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>存储根目录</span>
                    <input
                      type="text"
                      data-testid="mac-settings-file-hub-root-input"
                      value={hubRootDraft}
                      onChange={(e) => setHubRootDraft(e.target.value)}
                      placeholder="/srv/zterm-hub"
                      style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 35%, transparent)', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', fontSize: 12 }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>共享子目录名</span>
                    <input
                      type="text"
                      data-testid="mac-settings-file-hub-share-input"
                      value={hubShareDirDraft}
                      onChange={(e) => setHubShareDirDraft(e.target.value)}
                      placeholder={FILE_HUB_SHARE_DIR_NAME}
                      style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 35%, transparent)', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', fontSize: 12 }}
                    />
                  </label>
                </div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>本机挂载路径（可选）</span>
                  <input
                    type="text"
                    data-testid="mac-settings-file-hub-mount-input"
                    value={hubMountDraft}
                    onChange={(e) => setHubMountDraft(e.target.value)}
                    placeholder="~/zterm-hub"
                    style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 35%, transparent)', background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', fontSize: 12 }}
                  />
                </label>
                {fileHubView.showRegisterForm ? (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <select
                      value={hubRegisterHostId || registerableHosts[0]?.id || ''}
                      onChange={(e) => setHubRegisterHostId(e.target.value)}
                      style={{ flex: 1, padding: '4px 6px', borderRadius: 6, border: '1px solid rgba(148,163,184,0.25)', background: 'transparent', color: 'inherit', fontSize: 11 }}
                    >
                      {registerableHosts.map((h) => (
                        <option key={h.id} value={h.id}>{h.name}</option>
                      ))}
                    </select>
                    <select
                      value={hubRegisterKind}
                      onChange={(e) => setHubRegisterKind(e.target.value as FileHubStorageKind)}
                      style={{ width: 78, padding: '4px 6px', borderRadius: 6, border: '1px solid rgba(148,163,184,0.25)', background: 'transparent', color: 'inherit', fontSize: 11 }}
                    >
                      <option value="nas">NAS</option>
                      <option value="server">服务器</option>
                      <option value="custom">自定义</option>
                    </select>
                    <button
                      type="button"
                      className="mac-primary-button"
                      data-testid="mac-settings-file-hub-register-confirm"
                      disabled={hubSaving}
                      onClick={() => void handleRegisterStorage()}
                      style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                    >
                      确认标注
                    </button>
                  </div>
                ) : null}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span
                    style={{
                      fontSize: 11,
                      color: 'var(--shell-panelMuted)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={hubRootDraft.trim() ? resolveFileHubShareDir(hubRootDraft.trim(), hubShareDirDraft) : '未配置存储根目录'}
                  >
                    {hubRootDraft.trim()
                      ? `共享目录：${resolveFileHubShareDir(hubRootDraft.trim(), hubShareDirDraft)}`
                      : '共享目录：请先填写存储根目录'}
                  </span>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="mac-primary-button"
                      data-testid="mac-settings-file-hub-save"
                      disabled={hubSaving}
                      onClick={() => void handleSaveHubDefault()}
                      style={{ minHeight: 28, fontSize: 12, whiteSpace: 'nowrap' }}
                    >
                      {hubSaving ? '保存中...' : '保存默认配置'}
                    </button>
                  </div>
                </div>
                {hubStatusMsg ? <div style={{ fontSize: 11, color: '#16a34a' }}>{hubStatusMsg}</div> : null}
                {hubErrorMsg ? <div style={{ fontSize: 11, color: '#dc2626' }}>{hubErrorMsg}</div> : null}
              </>
            );
          })()}
        </section>
        ) : null}

        {activeSettingsTab === 'about' ? (
          <section style={{ ...SECTION_STYLE, borderTop: 'none', paddingTop: 0 }}>
            <span style={{ fontWeight: 600 }}>工作区与版本</span>
            <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
              ZTerm macOS 桌面客户端
            </span>
          </section>
        ) : null}

        {children ? (
          <section
            data-testid="mac-settings-pinned-update-bar"
            style={{
              ...SECTION_STYLE,
              gap: 6,
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>系统升级与版本</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{children}</div>
          </section>
        ) : null}

        {/* Standard Project Actions */}
        {activeSettingsTab === 'account' ? (
        <section style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 8, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)' }}>
          <button
            type="button"
            className="mac-secondary-button"
            onClick={() => { onClose(); onOpenConnectionLauncher(); }}
            style={{ minHeight: 28, fontSize: 11 }}
          >
            + 管理/添加机器
          </button>
          <button
            type="button"
            className="mac-secondary-button"
            onClick={() => { onClose(); onOpenFiles(); }}
            style={{ minHeight: 28, fontSize: 11 }}
          >
            文件浏览
          </button>
          <button
            type="button"
            className="mac-secondary-button"
            onClick={() => { onClose(); onNewWindow(); }}
            style={{ minHeight: 28, fontSize: 11 }}
          >
            新建窗口
          </button>
        </section>
        ) : null}
      </div>
    </div>
  );
}
