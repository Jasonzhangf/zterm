import { useEffect, useState, type ReactNode } from 'react';
import {
  type Host,
  readAutoRemoteAudioEnabled,
  readAutoVirtualMicEnabled,
  remoteAutoAudioSignalChannel,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
} from '@zterm/shared';
import type {
  DesktopPresentationArrangement,
  SyncedLayoutSyncStatus,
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

export interface MacLayoutSyncConflictPrompt {
  readonly kind: 'upload' | 'download';
  readonly targetName: string;
  readonly actionLabel: string;
  readonly message: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const SYNC_STATUS_LABELS: Record<SyncedLayoutSyncStatus, string> = {
  'local-only': '仅本地',
  synced: '已同步',
  'ahead-local': '本地较新',
  'behind-cloud': '云端较新',
  diverged: '冲突',
  'cloud-deleted': '云端已删',
};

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
}: MacSettingsMenuProps) {
  const [profileNameDraft, setProfileNameDraft] = useState('');
  const [renamingProfileId, setRenamingProfileId] = useState<string | null>(null);
  const [renamingProfileDraft, setRenamingProfileDraft] = useState('');
  const [renamingCloudId, setRenamingCloudId] = useState<string | null>(null);
  const [renamingCloudDraft, setRenamingCloudDraft] = useState('');
  const [autoMic, setAutoMic] = useState<boolean>(() => readAutoVirtualMicEnabled());
  const [autoAudio, setAutoAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [clipboardSync, setClipboardSync] = useState<boolean>(readClipboardSyncEnabled);

  useEffect(() => remoteAutoAudioSignalChannel.subscribe(setAutoAudio), []);

  if (!open) return null;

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
          left: 8,
          width: 'min(380px, 100cqi - 16px)',
          maxHeight: 'calc(100vh - 60px)',
          overflowY: 'auto',
          background: 'var(--shell-panelSurface)',
          border: '1px solid rgba(148, 163, 184, 0.25)',
          borderRadius: 12,
          padding: 14,
          color: 'var(--shell-panelText)',
          boxShadow: '0 20px 50px rgba(0,0,0,0.65)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 14, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <MinimalIcon name="settings" size={15} /> 项目设置与布局 Profile
          </span>
          <button type="button" className="mac-secondary-button" onClick={onClose} style={{ minHeight: 26, padding: '0 8px' }}>
            关闭
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{children}</div>

        {/* Section 0a: Appearance Theme */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)' }}>
          <span style={{ fontWeight: 600 }}>外观主题</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {([
              ['system', '跟随系统'],
              ['black', '深色'],
              ['light', '浅色'],
            ] as const).map(([mode, label]) => {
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
                    minHeight: 28,
                    fontSize: 11,
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    border: active ? '1px solid currentColor' : undefined,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 0: ZTerm Relay Account */}
        <section style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 8, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)' }}>
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2, overflowWrap: 'anywhere' }}>
            <span style={{ fontWeight: 600 }}>ZTerm 账号同步</span>
            <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
              {relayUsername ? `已登录：${relayUsername}` : '未登录，登录后自动同步全部设备'}
            </span>
          </div>
          <button
            type="button"
            className={relayUsername ? 'mac-secondary-button' : 'mac-primary-button'}
            data-testid="mac-settings-relay-account-btn"
            onClick={() => { onClose(); onOpenRelayLogin(); }}
            style={{ minHeight: 28, padding: '0 10px', fontSize: 12, whiteSpace: 'nowrap' }}
          >
            {relayUsername ? '管理账号' : '登录账号'}
          </button>
        </section>

        {/* Section 1: Layout Profiles */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)' }}>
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
                if (e.key === 'Enter') handleSave();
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
                        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                          <input
                            type="text"
                            data-testid={`mac-profile-rename-input-${profile.id}`}
                            value={renamingProfileDraft}
                            onChange={(e) => setRenamingProfileDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && renamingProfileDraft.trim()) {
                                onRenameProfile?.(profile.id, renamingProfileDraft);
                                setRenamingProfileId(null);
                              }
                            }}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              background: 'var(--shell-panelBg)',
                              color: 'var(--shell-panelText)',
                              border: '1px solid var(--shell-panelMuted)',
                              borderRadius: 6,
                              padding: '2px 6px',
                              fontSize: 11,
                            }}
                          />
                          <button
                            type="button"
                            className="mac-primary-button"
                            data-testid={`mac-profile-rename-save-${profile.id}`}
                            onClick={() => {
                              if (!renamingProfileDraft.trim()) return;
                              onRenameProfile?.(profile.id, renamingProfileDraft);
                              setRenamingProfileId(null);
                            }}
                            style={{ minHeight: 24, padding: '0 6px', fontSize: 11 }}
                          >
                            确定
                          </button>
                          <button
                            type="button"
                            className="mac-secondary-button"
                            onClick={() => setRenamingProfileId(null)}
                            style={{ minHeight: 24, padding: '0 6px', fontSize: 11 }}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {profile.name} {profile.isDefault ? '★' : ''}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
                            {profile.appTabs.length} 个标签页 · {SYNC_STATUS_LABELS[syncMeta.status]}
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
              {!relayUsername ? (
                <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>登录 ZTerm 账号后可上传/下载云端布局。</div>
              ) : cloudLayouts.length === 0 ? (
                <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>云端暂无同步布局</div>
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
                            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                              <input
                                type="text"
                                data-testid={`mac-cloud-rename-input-${cloud.id}`}
                                value={renamingCloudDraft}
                                onChange={(e) => setRenamingCloudDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && renamingCloudDraft.trim()) {
                                    onRenameCloudLayout?.(cloud.id, renamingCloudDraft);
                                    setRenamingCloudId(null);
                                  }
                                }}
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  background: 'var(--shell-panelBg)',
                                  color: 'var(--shell-panelText)',
                                  border: '1px solid var(--shell-panelMuted)',
                                  borderRadius: 6,
                                  padding: '2px 6px',
                                  fontSize: 11,
                                }}
                              />
                              <button
                                type="button"
                                className="mac-primary-button"
                                data-testid={`mac-cloud-rename-save-${cloud.id}`}
                                onClick={() => {
                                  if (!renamingCloudDraft.trim()) return;
                                  onRenameCloudLayout?.(cloud.id, renamingCloudDraft);
                                  setRenamingCloudId(null);
                                }}
                                style={{ minHeight: 24, padding: '0 6px', fontSize: 11 }}
                              >
                                确定
                              </button>
                              <button
                                type="button"
                                className="mac-secondary-button"
                                onClick={() => setRenamingCloudId(null)}
                                style={{ minHeight: 24, padding: '0 6px', fontSize: 11 }}
                              >
                                取消
                              </button>
                            </div>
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

        {/* Section 2: Startup Restore Preferences */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)' }}>
          <span style={{ fontWeight: 600 }}>启动恢复策略</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {([
              ['prompt', '弹窗确认'],
              ['auto', '自动恢复'],
              ['manual', '仅恢复布局'],
            ] as const).map(([mode, label]) => (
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
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>启动默认勾选恢复 TUI 终端</span>
            <input
              type="checkbox"
              checked={preferences.autoRestoreTui}
              onChange={(e) => onUpdatePreferences({ ...preferences, autoRestoreTui: e.target.checked })}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>启动默认勾选恢复桌面串流</span>
            <input
              type="checkbox"
              checked={preferences.autoRestoreStream}
              onChange={(e) => onUpdatePreferences({ ...preferences, autoRestoreStream: e.target.checked })}
            />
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

        {/* Section 3: Standard Quick Defaults */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)' }}>
          <span style={{ fontWeight: 600 }}>默认快捷配置</span>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>串流后自动同步剪贴板</span>
            <input
              type="checkbox"
              checked={clipboardSync}
              onChange={(e) => {
                const next = e.target.checked;
                setClipboardSync(next);
                writeClipboardSyncEnabled(next);
              }}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>串流后默认开启麦克风透传</span>
            <input
              type="checkbox"
              checked={autoMic}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoMic(next);
                writeAutoVirtualMicEnabled(next);
              }}
            />
          </label>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>串流后默认播放远端声音</span>
            <input
              type="checkbox"
              checked={autoAudio}
              onChange={(e) => {
                const next = e.target.checked;
                setAutoAudio(next);
                writeAutoRemoteAudioEnabled(next);
              }}
            />
          </label>
        </section>

        {/* Section 4: Standard Project Actions */}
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
      </div>
    </div>
  );
}
