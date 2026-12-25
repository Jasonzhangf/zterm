// @policy-pep
import { useEffect, useState } from 'react';
import {
  type Host,
} from '@zterm/shared';
import type { SyncedWindowGroup } from '@zterm/shared/workspace/synced-layout';
import {
  MAC_DISPLAY_LAYOUT_OPTIONS,
  type MacDisplayPaneLayoutPreset,
  type MacLocalDisplayInfo,
} from './display-projection-operator';
import type { MacWindowInstanceSummaryInfo } from '../../vite-env.d';
import type { MacLayoutProfile } from '../workspace/layout-profile-operator';
import type { MacLayoutSyncConflictPrompt } from '../workspace/MacSettingsMenu';

interface MacLocalConnectionHubPopoverProps {
  open: boolean;
  currentWindowId: string;
  currentDisplayId: number | null;
  displays: readonly MacLocalDisplayInfo[];
  instances: readonly MacWindowInstanceSummaryInfo[];
  profiles: readonly MacLayoutProfile[];
  hosts?: readonly Host[];
  relayUsername: string | null;
  cloudLayouts?: readonly SyncedWindowGroup[];
  syncBusy?: boolean;
  syncMessage?: string | null;
  pendingSyncConflict?: MacLayoutSyncConflictPrompt | null;
  onClose: () => void;
  onRefresh: () => void;
  onHighlightWindow: (windowId: string) => void;
  onApplyWindowLayoutPreset: (windowId: string, preset: MacDisplayPaneLayoutPreset) => void;
  onCreateWindowOnDisplay?: (displayId: number, layoutPreset?: MacDisplayPaneLayoutPreset) => void;
  onCloseProjectedDisplay?: (displayId: number) => void;
  onOpenConnectionLauncher: () => void;
  onSaveProfile: (name: string) => void;
  onRestoreProfile: (profileId: string) => void;
  onDeleteProfile: (profileId: string) => void;
  onRefreshCloudLayouts?: () => void;
  onUploadProfile?: (profileId: string) => void;
  onDownloadCloudLayout?: (cloudId: string) => void;
  onDeleteCloudLayout?: (cloudId: string) => void;
  onOpenRelayLogin: () => void;
}

const KIND_LABELS: Record<'tui' | 'remote-stream' | 'web' | 'empty', string> = {
  tui: 'TUI',
  'remote-stream': '串流',
  web: '网页',
  empty: '空白',
};

export function MacLocalConnectionHubPopover({
  open,
  currentWindowId,
  currentDisplayId,
  displays,
  instances,
  profiles,
  relayUsername,
  cloudLayouts = [],
  syncBusy = false,
  syncMessage = null,
  pendingSyncConflict = null,
  onClose,
  onRefresh,
  onHighlightWindow,
  onApplyWindowLayoutPreset,
  onCreateWindowOnDisplay,
  onCloseProjectedDisplay,
  onOpenConnectionLauncher,
  onSaveProfile,
  onRestoreProfile,
  onDeleteProfile,
  onRefreshCloudLayouts,
  onUploadProfile,
  onDownloadCloudLayout,
  onDeleteCloudLayout,
  onOpenRelayLogin,
}: MacLocalConnectionHubPopoverProps) {
const [activeTab, setActiveTab] = useState<'connections' | 'sync'>('connections');
const [presetDrafts, setPresetDrafts] = useState<Record<string, MacDisplayPaneLayoutPreset>>({});
const [profileNameDraft, setProfileNameDraft] = useState('');
useEffect(() => {
if ((!open)) return;
{
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.key !== 'Escape')) return;
  event.preventDefault();
  event.stopPropagation();
  onClose();
  };
  window.addEventListener('keydown', onKeyDown, true);
  return () => window.removeEventListener('keydown', onKeyDown, true);
}
}, [open, onClose]);
if ((!open)) return null;
{
  const knownDisplayIds = new Set(displays.map((d) => d.displayId));
  const orphanInstances = instances.filter(
      (inst) => inst.displayId === null || !knownDisplayIds.has(inst.displayId),
    );
  const renderWindowCard = (inst: MacWindowInstanceSummaryInfo, defaultPreset: MacDisplayPaneLayoutPreset) => {
      const isCurrentWindow = inst.windowId === currentWindowId;
      const selectedPreset =
        presetDrafts[inst.windowId]
        ?? ((inst.layoutPreset as MacDisplayPaneLayoutPreset | undefined) || defaultPreset);
  
      return (
        <div
          key={inst.windowId}
          data-testid={`mac-hub-window-${inst.windowId}`}
          data-current={isCurrentWindow ? 'true' : 'false'}
          style={{
            borderRadius: 8,
            border: isCurrentWindow
              ? '1px solid var(--shell-accent, #6366f1)'
              : '1px solid var(--shell-border, rgba(148, 163, 184, 0.22))',
            background: isCurrentWindow ? 'rgba(99, 102, 241, 0.1)' : 'rgba(15, 23, 42, 0.3)',
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid={`mac-hub-highlight-${inst.windowId}`}
              onClick={() => onHighlightWindow(inst.windowId)}
              title="点击前置并高亮对应窗口"
              style={{
                flex: 1,
                minWidth: 0,
                justifyContent: 'flex-start',
                textAlign: 'left',
                minHeight: 26,
                padding: '2px 8px',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {inst.title || inst.windowId}
              </span>
            </button>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              {isCurrentWindow ? (
                <span
                  style={{
                    fontSize: 10,
                    padding: '2px 6px',
                    borderRadius: 999,
                    background: 'rgba(99, 102, 241, 0.24)',
                    color: '#c7d2fe',
                  }}
                >
                  当前窗口
                </span>
              ) : null}
              {inst.alwaysOnTop ? (
                <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 999, background: 'rgba(14, 165, 233, 0.2)', color: '#7dd3fc' }}>置顶</span>
              ) : null}
              {inst.floatingOrb ? (
                <span style={{ fontSize: 10, opacity: 0.85 }}>悬浮球</span>
              ) : inst.fullScreen ? (
                <span style={{ fontSize: 10, opacity: 0.8 }}>全屏</span>
              ) : inst.collapsed ? (
                <span style={{ fontSize: 10, opacity: 0.8 }}>已收起</span>
              ) : null}
            </div>
          </div>
  
          {inst.panes.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingLeft: 4 }}>
              {inst.panes.map((pane, idx) => (
                <div
                  key={pane.paneId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11,
                    color: 'var(--shell-panelMuted, #94a3b8)',
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    P{idx + 1} · {KIND_LABELS[pane.kind]} · {pane.hostName || pane.title || pane.targetLabel || '未绑定'}
                  </span>
                  {pane.targetLabel || pane.hostEndpoint ? (
                    <span style={{ fontSize: 10, opacity: 0.85, flexShrink: 0 }}>
                      {pane.targetLabel || pane.hostEndpoint}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)', paddingLeft: 4 }}>
              暂无活动连接
            </div>
          )}
  
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, flex: 1 }}>
              <span>窗口布局</span>
              <select
                aria-label={`窗口布局 ${inst.windowId}`}
                data-testid={`mac-hub-layout-select-${inst.windowId}`}
                value={selectedPreset}
                onChange={(event) =>
                  setPresetDrafts((prev) => ({
                    ...prev,
                    [inst.windowId]: event.currentTarget.value as MacDisplayPaneLayoutPreset,
                  }))
                }
                style={{
                  flex: 1,
                  fontSize: 11,
                  padding: '2px 6px',
                  borderRadius: 6,
                  background: 'var(--shell-panelBg, #0f172a)',
                  color: 'inherit',
                  border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.28))',
                }}
              >
                {MAC_DISPLAY_LAYOUT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid={`mac-hub-apply-layout-${inst.windowId}`}
              onClick={() => onApplyWindowLayoutPreset(inst.windowId, selectedPreset)}
              style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }}
            >
              切换布局
            </button>
          </div>
        </div>
      );
    };
  return (
      <div
        data-testid="mac-local-connection-hub"
        role="dialog"
        aria-label="本地屏幕、连接与布局中心"
        style={{
          position: 'fixed',
          bottom: 46,
          right: 14,
          zIndex: 90,
          width: 490,
          maxWidth: 'calc(100vw - 24px)',
          maxHeight: 'calc(100vh - 90px)',
          overflowY: 'auto',
          borderRadius: 12,
          border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.28))',
          background: 'var(--shell-panelSurface, #161b26)',
          color: 'var(--shell-panelText, #e2e8f0)',
          boxShadow: '0 18px 44px rgba(0, 0, 0, 0.44)',
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>本地屏幕、连接与布局中心</div>
            <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>
              点击屏幕/窗口可高亮定位并切换排版，或同步云端布局
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="mac-secondary-button"
              onClick={onRefresh}
              style={{ minHeight: 26, fontSize: 11 }}
            >
              刷新
            </button>
            <button
              type="button"
              className="mac-secondary-button"
              aria-label="关闭连接中心"
              onClick={onClose}
              style={{ minHeight: 26, fontSize: 11 }}
            >
              关闭
            </button>
          </div>
        </div>
  
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className={activeTab === 'connections' ? 'mac-primary-button' : 'mac-secondary-button'}
            data-testid="mac-hub-tab-connections"
            onClick={() => setActiveTab('connections')}
            style={{ flex: 1, minHeight: 28, fontSize: 12 }}
          >
            屏幕与连接 ({displays.length} 屏 / {instances.length} 窗)
          </button>
          <button
            type="button"
            className={activeTab === 'sync' ? 'mac-primary-button' : 'mac-secondary-button'}
            data-testid="mac-hub-tab-sync"
            onClick={() => {
              setActiveTab('sync');
              onRefreshCloudLayouts?.();
            }}
            style={{ flex: 1, minHeight: 28, fontSize: 12 }}
          >
            布局同步 ({profiles.length} / {cloudLayouts.length})
          </button>
        </div>
  
        {activeTab === 'connections' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {displays.map((disp) => {
              const isCurrentScreen = disp.displayId === currentDisplayId;
              const screenInstances = instances.filter((inst) => inst.displayId === disp.displayId);
              return (
                <div
                  key={disp.displayId}
                  data-testid={`mac-hub-display-${disp.displayId}`}
                  style={{
                    borderRadius: 10,
                    border: isCurrentScreen
                      ? '1px solid var(--shell-accent, #6366f1)'
                      : '1px solid var(--shell-border, rgba(148, 163, 184, 0.22))',
                    background: isCurrentScreen ? 'rgba(99, 102, 241, 0.08)' : 'rgba(15, 23, 42, 0.35)',
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>
                        {disp.label}
                        {disp.isPrimary ? ' · 主屏' : ''}
                        {isCurrentScreen ? ' · 当前屏幕' : ''}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                        {disp.physicalWidth}×{disp.physicalHeight} · {screenInstances.length} 个窗口
                      </div>
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {onCreateWindowOnDisplay ? (
                        <button
                          type="button"
                          className="mac-secondary-button"
                          data-testid={`mac-hub-new-window-${disp.displayId}`}
                          onClick={() => onCreateWindowOnDisplay(disp.displayId, disp.recommendedLayout)}
                          style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                        >
                          在此屏新建
                        </button>
                      ) : null}
                      {disp.projectedWindowId && onCloseProjectedDisplay ? (
                        <button
                          type="button"
                          className="mac-secondary-button"
                          data-testid={`mac-hub-close-display-${disp.displayId}`}
                          onClick={() => onCloseProjectedDisplay(disp.displayId)}
                          style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                        >
                          关闭投影
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {screenInstances.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {screenInstances.map((inst) => renderWindowCard(inst, disp.recommendedLayout))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                      该屏幕当前未打开 ZTerm 窗口
                    </div>
                  )}
                </div>
              );
            })}
  
            {orphanInstances.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>其他窗口</div>
                {orphanInstances.map((inst) => renderWindowCard(inst, 'single'))}
              </div>
            ) : null}
  
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 2 }}>
              <button
                type="button"
                className="mac-primary-button"
                data-testid="mac-hub-open-launcher"
                onClick={() => {
                  onClose();
                  onOpenConnectionLauncher();
                }}
                style={{ width: '100%', minHeight: 32, fontSize: 12 }}
              >
                + 新建主机连接
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const nextName = profileNameDraft.trim() || `布局 ${profiles.length + 1}`;
                onSaveProfile(nextName);
                setProfileNameDraft('');
              }}
              style={{ display: 'flex', gap: 6 }}
            >
              <input
                type="text"
                placeholder="输入布局名称…"
                value={profileNameDraft}
                onChange={(event) => setProfileNameDraft(event.currentTarget.value)}
                style={{
                  flex: 1,
                  borderRadius: 6,
                  padding: '4px 8px',
                  border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.28))',
                  background: 'var(--shell-panelBg, #0f172a)',
                  color: 'inherit',
                  fontSize: 12,
                }}
              />
              <button type="submit" className="mac-primary-button" style={{ minHeight: 28, fontSize: 12 }}>
                保存当前布局
              </button>
            </form>
  
            {pendingSyncConflict ? (
              <div
                role="alert"
                style={{
                  borderRadius: 8,
                  border: '1px solid #f59e0b',
                  padding: 8,
                  fontSize: 11,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div>{pendingSyncConflict.message}</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="mac-primary-button" onClick={pendingSyncConflict.onConfirm} style={{ minHeight: 24, fontSize: 11 }}>
                    {pendingSyncConflict.actionLabel}
                  </button>
                  <button type="button" className="mac-secondary-button" onClick={pendingSyncConflict.onCancel} style={{ minHeight: 24, fontSize: 11 }}>
                    取消
                  </button>
                </div>
              </div>
            ) : null}
  
            {syncMessage ? (
              <div role="status" style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                {syncMessage}
              </div>
            ) : null}
  
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                本地已保存布局 ({profiles.length})
              </div>
              {profiles.length === 0 ? (
                <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>暂无本地布局存档</div>
              ) : (
                profiles.map((profile) => (
                  <div
                    key={profile.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 8,
                      border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.2))',
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {profile.name}
                    </span>
                    <div style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        onClick={() => onRestoreProfile(profile.id)}
                        style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                      >
                        恢复
                      </button>
                      {relayUsername && onUploadProfile ? (
                        <button
                          type="button"
                          className="mac-secondary-button"
                          disabled={syncBusy}
                          onClick={() => onUploadProfile(profile.id)}
                          style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                        >
                          上传
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="mac-secondary-button"
                        onClick={() => onDeleteProfile(profile.id)}
                        style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
  
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                  云端布局 ({cloudLayouts.length})
                </span>
                {relayUsername ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    disabled={syncBusy}
                    onClick={() => onRefreshCloudLayouts?.()}
                    style={{ minHeight: 22, fontSize: 11, padding: '0 8px' }}
                  >
                    刷新云端
                  </button>
                ) : (
                  <button
                    type="button"
                    className="mac-primary-button"
                    onClick={onOpenRelayLogin}
                    style={{ minHeight: 22, fontSize: 11, padding: '0 8px' }}
                  >
                    登录 Relay 同步
                  </button>
                )}
              </div>
              {cloudLayouts.length === 0 ? (
                <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                  {relayUsername ? '云端暂无布局记录' : '登录 Relay 后可跨设备上传/下载布局'}
                </div>
              ) : (
                cloudLayouts.map((cloud) => (
                  <div
                    key={cloud.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '6px 8px',
                      borderRadius: 8,
                      border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.2))',
                    }}
                  >
                    <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {cloud.name}
                    </span>
                    <div style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
                      {onDownloadCloudLayout ? (
                        <button
                          type="button"
                          className="mac-secondary-button"
                          disabled={syncBusy}
                          onClick={() => onDownloadCloudLayout(cloud.id)}
                          style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                        >
                          下载应用
                        </button>
                      ) : null}
                      {onDeleteCloudLayout ? (
                        <button
                          type="button"
                          className="mac-secondary-button"
                          disabled={syncBusy}
                          onClick={() => onDeleteCloudLayout(cloud.id)}
                          style={{ minHeight: 24, fontSize: 11, padding: '0 8px' }}
                        >
                          删除
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    );
}
}
