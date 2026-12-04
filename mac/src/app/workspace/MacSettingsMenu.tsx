import { useState } from 'react';
import {
  readAutoRemoteAudioEnabled,
  readAutoVirtualMicEnabled,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
} from '@zterm/shared';
import { MinimalIcon } from '../../components/MinimalIcon';
import type {
  MacAppPreferences,
  MacLayoutProfile,
  MacStartupRestoreMode,
} from './layout-profile-operator';

const CLIPBOARD_SYNC_STORAGE_KEY = 'zterm:mac:clipboard-sync:v1';

function readClipboardSync(): boolean {
  try {
    const raw = window.localStorage?.getItem(CLIPBOARD_SYNC_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

interface MacSettingsMenuProps {
  open: boolean;
  onClose: () => void;
  profiles: MacLayoutProfile[];
  preferences: MacAppPreferences;
  relayUsername: string | null;
  onSaveProfile: (name: string) => void;
  onSharedWorkspace?: (action: 'save' | 'restore') => void;
  sharedWorkspaceStatus?: string;
  restoringSharedWorkspace?: boolean;
  onRestoreProfile: (profileId: string) => void;
  onSetDefaultProfile: (profileId: string) => void;
  onDeleteProfile: (profileId: string) => void;
  onUpdatePreferences: (next: MacAppPreferences) => void;
  onOpenRelayLogin: () => void;
  onOpenFiles: () => void;
  onNewWindow: () => void;
  onOpenConnectionLauncher: () => void;
}

export function MacSettingsMenu({
  open,
  onClose,
  profiles,
  preferences,
  relayUsername,
  onSaveProfile,
  onSharedWorkspace,
  sharedWorkspaceStatus,
  restoringSharedWorkspace,
  onRestoreProfile,
  onSetDefaultProfile,
  onDeleteProfile,
  onUpdatePreferences,
  onOpenRelayLogin,
  onOpenFiles,
  onNewWindow,
  onOpenConnectionLauncher,
}: MacSettingsMenuProps) {
  const [profileNameDraft, setProfileNameDraft] = useState('');
  const [autoMic, setAutoMic] = useState<boolean>(() => readAutoVirtualMicEnabled());
  const [autoAudio, setAutoAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [clipboardSync, setClipboardSync] = useState<boolean>(() => readClipboardSync());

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
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          top: 44,
          left: 8,
          width: 380,
          maxHeight: 'calc(100vh - 60px)',
          overflowY: 'auto',
          background: 'rgba(15, 23, 36, 0.98)',
          border: '1px solid rgba(148, 163, 184, 0.25)',
          borderRadius: 12,
          padding: 14,
          color: '#f1f5f9',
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

        {/* Section 0: ZTerm Relay Account */}
        <section style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontWeight: 600, color: '#93c5fd' }}>ZTerm 账号同步</span>
            <span style={{ fontSize: 11, color: '#94a3b8' }}>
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
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
          <span style={{ fontWeight: 600, color: '#93c5fd' }}>布局 Profile（多版本保存与恢复）</span>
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
                background: '#1e293b',
                color: '#f8fafc',
                border: '1px solid #334155',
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
              保存当前布局
            </button>
          </div>
          {profiles.length === 0 ? (
            <div style={{ color: '#94a3b8', fontSize: 12 }}>暂无保存的布局 Profile</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {profiles.map((profile) => (
                <div
                  key={profile.id}
                  data-testid={`mac-profile-item-${profile.id}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 8,
                    background: profile.isDefault ? 'rgba(59,130,246,0.14)' : 'rgba(255,255,255,0.04)',
                    border: profile.isDefault ? '1px solid rgba(59,130,246,0.45)' : '1px solid rgba(255,255,255,0.08)',
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {profile.name} {profile.isDefault ? '★' : ''}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>
                      {profile.appTabs.length} 个标签页
                    </div>
                  </div>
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
                    style={{ minHeight: 26, padding: '0 7px', fontSize: 11, color: '#fca5a5' }}
                  >
                    删
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Section 2: Startup Restore Preferences */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
          <span style={{ fontWeight: 600, color: '#93c5fd' }}>启动恢复策略</span>
          <div style={{ display: 'flex', gap: 6 }}>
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
                  flex: 1,
                  minHeight: 28,
                  fontSize: 11,
                  background: preferences.startupRestoreMode === mode ? 'rgba(226, 232, 240, 0.09)' : undefined,
                  color: preferences.startupRestoreMode === mode ? '#f1f5f9' : undefined,
                  borderColor: preferences.startupRestoreMode === mode ? 'rgba(226, 232, 240, 0.34)' : undefined,
                }}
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
              style={{ minHeight: 28, fontSize: 11, color: '#fbbf24' }}
            >
              取消自动恢复记忆（下次启动重新询问）
            </button>
          ) : null}
        </section>

        {/* Section 3: Standard Quick Defaults */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
          <span style={{ fontWeight: 600, color: '#93c5fd' }}>默认快捷配置</span>
          <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>串流后自动同步剪贴板</span>
            <input
              type="checkbox"
              checked={clipboardSync}
              onChange={(e) => {
                const next = e.target.checked;
                setClipboardSync(next);
                try {
                  window.localStorage?.setItem(CLIPBOARD_SYNC_STORAGE_KEY, String(next));
                } catch {
                  // ignore
                }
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
        <section style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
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
