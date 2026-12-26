// @policy-table
import { useEffect, useState, type ReactNode } from 'react';
import type { RemoteWindowBrowserUserAgent, RemoteWindowVideoPreference } from '../../lib/types';
import {
  REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS,
  REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS,
  REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS,
  type RemoteWindowBitrateTier,
  type RemoteWindowQualityMaxFrameRate,
  type RemoteWindowResolutionScale,
  type RemoteWindowVideoCodecPreference,
  type RemoteWindowVideoQualitySettings,
} from '../../lib/remote-window-video-quality';
import {
  ATLAS_BANDWIDTH_STRATEGY_OPTIONS,
  readAtlasBandwidthStrategy,
  readAtlasPrimarySecondaryScaling,
  readAutoRemoteAudioEnabled,
  readAutoVirtualMicEnabled,
  readRemoteAudioRouteMode,
  readRemoteWindowGameMode,
  readRemoteWindowKeyboardMode,
  readRemoteWindowPinchToFullscreenMode,
  readSharedVirtualControlsState,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  subscribeAutoRemoteAudioEnabled,
  subscribeRemoteAudioRouteMode,
  writeRemoteAudioRouteMode,
  type RemoteAudioRouteMode,
  remoteGameModeSignalChannel,
  remotePinchToFullscreenSignalChannel,
  remoteVirtualControlsCommandChannel,
  remoteVirtualControlsEditingSignalChannel,
  remoteVirtualControlsSignalChannel,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  resolveAtlasBandwidthStrategySpec,
  writeAtlasBandwidthStrategy,
  writeAtlasPrimarySecondaryScaling,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
  writeRemoteWindowGameMode,
  writeRemoteWindowKeyboardMode,
  writeRemoteWindowPinchToFullscreenMode,
  writeSelectedStageFontTier,
  writeStageFontTierConfig,
  type AtlasBandwidthStrategy,
  type RemoteWindowKeyboardMode,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
} from '@zterm/shared';
import type { ConnectedGamepadSummary } from './useRemoteWindowGamepad';
import { styles } from './remote-window-overlay-styles';
import { RemoteWindowIcon } from './remote-window-icons';
import { AmbientButton, AmbientInput, AmbientSelect } from '../ambient';
import type { RemoteWindowOrientationPolicy, RemoteWindowResizePolicy } from './remote-window-overlay-helpers';

export interface RemoteWindowNetworkRouteControls {
  resolvedPath?: string | null;
  onUseAuto?: () => void;
  onForceRelay?: () => void;
  onUseWebSocket?: () => void;
  streamIsolation?: {
    isSolo: boolean;
    onToggle: () => void;
  };
}

import { projectControlConnectionRoute } from './remote-window-network-route-policy';
import {
  decideFourCornerToolSurface,
  decideMorePanelDefaultCategory,
  resolveFourCornerLayerSpec,
  type MorePanelSettingsCategory,
} from './four-corner-menu-policy';

const SETTINGS_CATEGORIES: ReadonlyArray<{ id: MorePanelSettingsCategory; label: string }> = [
  { id: 'quick', label: '常用' },
  { id: 'all', label: '全部' },
  { id: 'performance', label: '性能画质' },
  { id: 'network', label: '网络' },
  { id: 'input', label: '输入' },
  { id: 'display', label: '显示声音' },
  { id: 'system', label: '系统' },
];

function formatResolvedRouteBadge(resolvedPath?: string | null): string {
  return projectControlConnectionRoute(resolvedPath).label;
}

function MenuToggleButton({
  active,
  onClick,
  testId,
  activeLabel = '已开启',
  inactiveLabel = '已关闭',
  ariaLabel,
}: {
  active: boolean;
  onClick: () => void;
  testId: string;
  activeLabel?: string;
  inactiveLabel?: string;
  ariaLabel?: string;
}) {
  return (
    <AmbientButton
      type="button"
      data-testid={testId}
      aria-label={ariaLabel}
      aria-pressed={active}
      onClick={onClick}
      style={{
        minHeight: 32,
        height: 32,
        padding: '0 12px',
        borderRadius: 8,
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
        ...(active
          ? {
              background: 'var(--zterm-settings-accent)',
              color: 'var(--zterm-settings-accent-text)',
              borderColor: 'transparent',
            }
          : {
              background: 'var(--zterm-panel-surface)',
              color: 'var(--zterm-panel-text)',
              borderColor: 'var(--zterm-panel-border)',
            }),
      }}
    >
      {active ? activeLabel : inactiveLabel}
    </AmbientButton>
  );
}

export interface RemoteWindowMorePanelProps {
  quickTools?: ReactNode;
  fullscreen: boolean;
  streamStatusText: string;
  networkStatusText: string;
  developerDiagnostics: ReactNode;
  onDismiss?: () => void;
  onRemoteClose?: () => void;
  onToggleFullscreenDisplayMode: () => void;
  fullscreenDisplayMode?: 'fit' | 'fill';
  onFullscreenDisplayModeChange?: (mode: 'fit' | 'fill') => void;
  displayOrientation?: RemoteWindowOrientationPolicy;
  onDisplayOrientationChange?: (orientation: RemoteWindowOrientationPolicy) => void;
  resizePolicy?: RemoteWindowResizePolicy;
  onResizePolicyChange?: (policy: RemoteWindowResizePolicy) => void;
  audioEnabled?: boolean;
  onAudioEnabledChange?: (enabled: boolean) => void;
  qualitySettings: RemoteWindowVideoQualitySettings;
  onQualityApply: (settings: RemoteWindowVideoQualitySettings) => void;
  browserMode?: boolean;
  browserUserAgent?: RemoteWindowBrowserUserAgent;
  browserUserAgentStatus?: 'idle' | 'pending' | 'applied' | 'rejected';
  browserUserAgentError?: string | null;
  onBrowserUserAgentChange?: (userAgent: RemoteWindowBrowserUserAgent) => void;
  pasteShortcut?: 'cmd+v' | 'ctrl+v';
  onPasteShortcutChange?: (shortcut: 'cmd+v' | 'ctrl+v') => void;
  resolutionScale?: RemoteWindowResolutionScale;
  onResolutionScaleChange?: (scale: RemoteWindowResolutionScale) => void;
  bitrateTier?: RemoteWindowBitrateTier;
  onBitrateTierChange?: (tier: RemoteWindowBitrateTier) => void;
  computedCaptureSummary?: string | null;
  networkHudOpen?: boolean;
  onNetworkHudOpenChange?: (open: boolean) => void;
  videoCodec?: RemoteWindowVideoCodecPreference;
  onVideoCodecChange?: (codec: RemoteWindowVideoCodecPreference) => void;
  onStageRelayout?: () => void;
  onStageFontScaleChange?: (
    tier: RemoteWindowStageFontTierId,
    tiers: RemoteWindowStageFontTierConfig,
    atlasPrimarySecondaryScaling?: boolean,
    atlasBandwidthStrategy?: AtlasBandwidthStrategy,
  ) => void;
  onHostPrivacyChange?: (patch: { privacyScreen?: boolean; muteLocalAudio?: boolean }) => void;
  connectedGamepads?: ConnectedGamepadSummary[];
  onGameModeChange?: (enabled: boolean) => void;
  networkRouteControls?: RemoteWindowNetworkRouteControls;
  workspaceMenuActions?: ReactNode;
}

export function RemoteWindowMorePanel({
  quickTools,
  fullscreen,
  streamStatusText,
  networkStatusText,
  developerDiagnostics,
  onDismiss = () => {},
  onRemoteClose,
  onToggleFullscreenDisplayMode,
  fullscreenDisplayMode = 'fit',
  onFullscreenDisplayModeChange,
  displayOrientation = 'follow-device',
  onDisplayOrientationChange,
  resizePolicy = 'resize-remote',
  onResizePolicyChange,
  audioEnabled: audioEnabledProp,
  onAudioEnabledChange,
  qualitySettings,
  onQualityApply,
  browserMode = false,
  browserUserAgent = 'desktop',
  browserUserAgentStatus = 'idle',
  browserUserAgentError = null,
  onBrowserUserAgentChange,
  pasteShortcut = 'cmd+v',
  onPasteShortcutChange,
  resolutionScale = 'native',
  onResolutionScaleChange,
  bitrateTier = 'good',
  onBitrateTierChange,
  computedCaptureSummary = null,
  networkHudOpen = false,
  onNetworkHudOpenChange,
  videoCodec = 'auto',
  onVideoCodecChange,
  onStageRelayout,
  onStageFontScaleChange,
  onHostPrivacyChange,
  connectedGamepads = [],
  onGameModeChange,
  networkRouteControls,
  workspaceMenuActions,
}: RemoteWindowMorePanelProps) {
  const [activeCategory, setActiveCategory] = useState<MorePanelSettingsCategory>(
    () => decideMorePanelDefaultCategory({ hasWorkspaceMenu: Boolean(workspaceMenuActions) }).defaultCategory,
  );
  const surfacePolicy = decideFourCornerToolSurface({
    workspace: Boolean(workspaceMenuActions),
    hasTopNetworkHud: Boolean(workspaceMenuActions),
    hasTopFloatingToggle: Boolean(workspaceMenuActions),
  });
  const perfAdvancedSpec = resolveFourCornerLayerSpec('morePerformanceAdvanced');
  const networkAdvancedSpec = resolveFourCornerLayerSpec('moreNetworkAdvanced');
  const inputAdvancedSpec = resolveFourCornerLayerSpec('moreInputAdvanced');
  const displayAdvancedSpec = resolveFourCornerLayerSpec('moreDisplayAdvanced');
  const systemAdvancedSpec = resolveFourCornerLayerSpec('moreSystemAdvanced');
  const [virtualControlsState, setVirtualControlsState] = useState(() => readSharedVirtualControlsState());
  const [virtualControlsEditing, setVirtualControlsEditing] = useState(false);
  useEffect(() => {
    const unsubState = remoteVirtualControlsSignalChannel.subscribe(setVirtualControlsState);
    const unsubEdit = remoteVirtualControlsEditingSignalChannel.subscribe(setVirtualControlsEditing);
    return () => {
      unsubState();
      unsubEdit();
    };
  }, []);
  const showSection = (category: Exclude<MorePanelSettingsCategory, 'quick' | 'all'>) => (
    activeCategory === 'all' || activeCategory === category
  );
  const detailsBoxStyle = {
    fontSize: 11,
    lineHeight: 1.5,
    padding: '8px 10px',
    borderRadius: 8,
    background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
    border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 60%, transparent)',
    color: 'var(--zterm-panel-text)',
  };
  const detailsSummaryStyle = {
    fontSize: 11,
    fontWeight: 700,
    color: 'var(--zterm-panel-muted)',
    cursor: 'pointer' as const,
    listStylePosition: 'inside' as const,
  };
  const detailsBodyStyle = {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 10,
    paddingTop: 8,
  };
  const sectionBoxStyle = {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 10,
    padding: 12,
    marginTop: 12,
    borderRadius: 12,
    border: '1px solid var(--zterm-panel-border)',
    background: 'color-mix(in srgb, var(--zterm-panel-surface) 88%, transparent)',
  };
  const sectionTitleStyle = {
    fontSize: 12,
    fontWeight: 700,
    letterSpacing: '0.01em',
    color: 'var(--zterm-panel-text)',
    paddingBottom: 6,
    borderBottom: '1px solid color-mix(in srgb, var(--zterm-panel-border) 60%, transparent)',
  };
  const hasNetworkRouteActions = Boolean(
    networkRouteControls?.onUseAuto
    || networkRouteControls?.onForceRelay
    || networkRouteControls?.onUseWebSocket,
  );
  const [stageTier, setStageTier] = useState<RemoteWindowStageFontTierId>(() => readSelectedStageFontTier());
  const [stageTiers, setStageTiers] = useState<RemoteWindowStageFontTierConfig>(() => readStageFontTierConfig());
  const [atlasPrimarySecondaryScaling, setAtlasPrimarySecondaryScaling] = useState<boolean>(
    () => readAtlasPrimarySecondaryScaling(),
  );
  const [atlasStrategy, setAtlasStrategy] = useState<AtlasBandwidthStrategy>(
    () => readAtlasBandwidthStrategy(),
  );
  const [draftPreference, setDraftPreference] = useState<RemoteWindowVideoPreference>(qualitySettings.preference);
  const [autoVirtualMic, setAutoVirtualMic] = useState<boolean>(() => readAutoVirtualMicEnabled());
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [audioRouteMode, setAudioRouteMode] = useState<RemoteAudioRouteMode>(() => readRemoteAudioRouteMode());
  useEffect(() => subscribeRemoteAudioRouteMode(setAudioRouteMode), []);
  const audioEnabled = audioEnabledProp ?? autoRemoteAudio;
  const [hostPrivacyScreen, setHostPrivacyScreen] = useState<boolean>(true);
  const [hostMuteLocalAudio, setHostMuteLocalAudio] = useState<boolean>(true);
  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);
  const [keyboardMode, setKeyboardMode] = useState<RemoteWindowKeyboardMode>(() =>
    readRemoteWindowKeyboardMode(),
  );
  const [gameMode, setGameMode] = useState<boolean>(() => readRemoteWindowGameMode());
  useEffect(() => remoteGameModeSignalChannel.subscribe(setGameMode), []);
  const [pinchToFullscreenMode, setPinchToFullscreenMode] = useState<boolean>(
    () => readRemoteWindowPinchToFullscreenMode(),
  );
  useEffect(() => remotePinchToFullscreenSignalChannel.subscribe(setPinchToFullscreenMode), []);
  const [draftMaxBitrateCapMbps, setDraftMaxBitrateCapMbps] = useState<string | null>(
    qualitySettings.maxBitrateCapMbps === null ? null : String(qualitySettings.maxBitrateCapMbps),
  );
  const [draftMaxFrameRateFps, setDraftMaxFrameRateFps] = useState<RemoteWindowQualityMaxFrameRate>(
    qualitySettings.maxFrameRateFps,
  );

  useEffect(() => {
    setDraftPreference(qualitySettings.preference);
    setDraftMaxBitrateCapMbps(qualitySettings.maxBitrateCapMbps === null ? null : String(qualitySettings.maxBitrateCapMbps));
    setDraftMaxFrameRateFps(qualitySettings.maxFrameRateFps);
  }, [qualitySettings]);

  // An empty field means "default budget", not an out-of-range 0.
  const draftCapMbps = draftMaxBitrateCapMbps === null || draftMaxBitrateCapMbps.trim() === ''
    ? null
    : Number(draftMaxBitrateCapMbps);
  const capInRange = draftCapMbps === null
    || (Number.isFinite(draftCapMbps)
      && draftCapMbps >= REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS
      && draftCapMbps <= REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS);
  const dirty = draftPreference !== qualitySettings.preference
    || draftCapMbps !== qualitySettings.maxBitrateCapMbps
    || draftMaxFrameRateFps !== qualitySettings.maxFrameRateFps;

  const handleApply = () => {
return (!capInRange) ? (() => {
      return;
    })() : (() => {
((dirty) ? (() => {
      onQualityApply({
        preference: draftPreference,
        maxBitrateCapMbps: draftCapMbps,
        maxFrameRateFps: draftMaxFrameRateFps,
      });
    })() : undefined);
onDismiss();
})();
};

  const handleCancel = () => {
    setDraftPreference(qualitySettings.preference);
    setDraftMaxBitrateCapMbps(qualitySettings.maxBitrateCapMbps === null ? null : String(qualitySettings.maxBitrateCapMbps));
    setDraftMaxFrameRateFps(qualitySettings.maxFrameRateFps);
    onDismiss();
  };

  return (
    <div data-testid="remote-window-stream-status-panel" data-no-drag="true" style={styles.streamStatusPanel}>
      <div style={styles.morePanelHeader}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>{workspaceMenuActions ? '工作区与串流设置' : '串流设置'}</span>
        <AmbientButton
          type="button"
          data-testid="remote-window-more-close"
          aria-label="关闭串流设置"
          title="关闭串流设置"
          onClick={onDismiss}
          style={{ ...styles.morePanelCloseButton, minHeight: 30, borderRadius: 8, padding: '0 10px', fontSize: 12 }}
        >
          收起
        </AmbientButton>
      </div>
      <div
        role="tablist"
        aria-label="设置分类"
        data-testid="remote-window-settings-category-bar"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          overflowX: 'auto',
          scrollbarWidth: 'none',
          padding: 4,
          borderRadius: 10,
          background: 'color-mix(in srgb, var(--zterm-panel-text) 6%, transparent)',
          border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)',
        }}
      >
        {SETTINGS_CATEGORIES.map((category) => {
          const selected = activeCategory === category.id;
          return (
            <AmbientButton
              key={category.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`remote-window-settings-tab-${category.id}`}
              onClick={() => setActiveCategory(category.id)}
              style={{
                ...(selected ? styles.headerModeButtonActive : styles.headerModeButton),
                flex: '0 0 auto',
                minHeight: 32,
                height: 32,
                borderRadius: 8,
                padding: '0 10px',
                fontSize: 12,
                fontWeight: selected ? 700 : 500,
                borderColor: selected ? 'transparent' : 'transparent',
                background: selected ? 'var(--zterm-settings-accent)' : 'transparent',
                color: selected ? 'var(--zterm-settings-accent-text)' : 'var(--zterm-panel-text)',
              }}
            >
              {category.label}
            </AmbientButton>
          );
        })}
      </div>
      {activeCategory === 'quick' ? (
        <section data-testid="remote-window-section-quick" style={sectionBoxStyle}>
          <div style={sectionTitleStyle}>常用设置</div>
          <div style={styles.moreField}>
            <span>串流声音</span>
            <MenuToggleButton
              testId="remote-window-audio-enabled-toggle"
              ariaLabel="远程窗口串流声音"
              active={audioEnabled}
              onClick={() => {
                const next = !audioEnabled;
                onAudioEnabledChange?.(next);
                setAutoRemoteAudio(next);
                writeAutoRemoteAudioEnabled(next);
              }}
            />
          </div>
          {onHostPrivacyChange ? (
            <>
              <div style={styles.moreField}>
                <span>主机隐私屏</span>
                <MenuToggleButton
                  testId="android-host-privacy-screen-toggle"
                  active={hostPrivacyScreen}
                  onClick={() => {
                    const next = !hostPrivacyScreen;
                    setHostPrivacyScreen(next);
                    onHostPrivacyChange({ privacyScreen: next });
                  }}
                />
              </div>
              <div style={styles.moreField}>
                <span>静音主机外放</span>
                <MenuToggleButton
                  testId="android-host-mute-local-audio-toggle"
                  active={hostMuteLocalAudio}
                  onClick={() => {
                    const next = !hostMuteLocalAudio;
                    setHostMuteLocalAudio(next);
                    onHostPrivacyChange({ muteLocalAudio: next });
                  }}
                />
              </div>
            </>
          ) : null}
          <div style={styles.moreField}>
            <span>游戏模式（自适应 ≤144Hz）</span>
            <MenuToggleButton
              testId="remote-window-game-mode-toggle"
              active={gameMode}
              activeLabel="已开启（自适应 ≤144Hz）"
              onClick={() => {
                const next = !gameMode;
                setGameMode(next);
                writeRemoteWindowGameMode(next);
                const nextFps: RemoteWindowQualityMaxFrameRate = next ? 144 : 30;
                setDraftMaxFrameRateFps(nextFps);
                onQualityApply({
                  preference: draftPreference,
                  maxBitrateCapMbps: draftCapMbps,
                  maxFrameRateFps: nextFps,
                });
                onGameModeChange?.(next);
              }}
            />
          </div>
          <label style={styles.moreField}>
            <span>显示方向</span>
            <AmbientSelect
              aria-label="远程窗口显示方向"
              data-testid="remote-window-display-orientation-select"
              value={displayOrientation}
              onChange={(event) => {
                onDisplayOrientationChange?.(event.currentTarget.value as RemoteWindowOrientationPolicy);
                onDismiss();
              }}
              style={styles.bitrateSelect}
            >
              <option value="portrait" style={{ background: '#182230', color: '#f3f6fb' }}>竖屏</option>
              <option value="landscape" style={{ background: '#182230', color: '#f3f6fb' }}>横屏</option>
              <option value="follow-device" style={{ background: '#182230', color: '#f3f6fb' }}>跟随设备</option>
            </AmbientSelect>
          </label>
          <label style={styles.moreField}>
            <span>显示比例</span>
            <AmbientSelect
              aria-label="远程窗口显示比例"
              data-testid="remote-window-display-mode-select"
              value={fullscreenDisplayMode}
              onChange={(event) => {
                onFullscreenDisplayModeChange?.(event.currentTarget.value as 'fit' | 'fill');
                onDismiss();
              }}
              style={styles.bitrateSelect}
            >
              <option value="fit" style={{ background: '#182230', color: '#f3f6fb' }}>适应（完整显示）</option>
              <option value="fill" style={{ background: '#182230', color: '#f3f6fb' }}>充满（按本地容器）</option>
            </AmbientSelect>
          </label>
          {browserMode && onBrowserUserAgentChange ? (
            <label style={styles.moreField}>
              <span>浏览器排版</span>
              <AmbientSelect
                aria-label="浏览器移动 UA"
                data-testid="remote-window-browser-user-agent-select"
                value={browserUserAgent}
                disabled={browserUserAgentStatus === 'pending'}
                onChange={(event) => {
                  onBrowserUserAgentChange(event.currentTarget.value as RemoteWindowBrowserUserAgent);
                  onDismiss();
                }}
                style={styles.bitrateSelect}
              >
                <option value="desktop">桌面版</option>
                <option value="mobile">移动版</option>
              </AmbientSelect>
              <span data-testid="remote-window-browser-user-agent-status">
                {browserUserAgentStatus === 'pending' ? '正在切换…' : browserUserAgentStatus === 'rejected' ? `失败：${browserUserAgentError || 'CDP 未接受'}` : browserUserAgentStatus === 'applied' ? '已应用' : ''}
              </span>
            </label>
          ) : null}
          {quickTools ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid color-mix(in srgb, var(--zterm-panel-border) 60%, transparent)' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--zterm-panel-muted)' }}>画面与操作</span>
              <div role="group" aria-label="串流快捷操作" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {quickTools}
              </div>
            </div>
          ) : null}
          {workspaceMenuActions ? (
            <div
              data-testid="remote-window-workspace-quick-actions"
              onClick={(event) => {
                (((event.target as Element).closest('button')) ? (() => { onDismiss(); })() : undefined);
              }}
              style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 6, borderTop: '1px solid color-mix(in srgb, var(--zterm-panel-border) 60%, transparent)' }}
            >
              {workspaceMenuActions}
            </div>
          ) : null}
          <AmbientButton
            type="button"
            data-testid="remote-window-quick-open-all"
            onClick={() => setActiveCategory('all')}
            style={{ ...styles.headerButton, width: '100%', justifyContent: 'center' }}
          >
            查看全部设置
          </AmbientButton>
        </section>
      ) : null}
      {activeCategory !== 'quick' && quickTools && (
        <section style={sectionBoxStyle}>
          <div style={sectionTitleStyle}>画面与操作</div>
          <div role="group" aria-label="串流快捷操作" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {quickTools}
          </div>
        </section>
      )}
      {showSection('performance') ? (
        <section data-testid="remote-window-section-performance" style={sectionBoxStyle}>
          <div style={sectionTitleStyle}>性能与画质</div>
          <div style={styles.moreField}>
            <span>游戏模式（自适应 ≤144Hz）</span>
            <MenuToggleButton
              testId="remote-window-game-mode-toggle"
              active={gameMode}
              activeLabel="已开启（自适应 ≤144Hz）"
              onClick={() => {
                const next = !gameMode;
                setGameMode(next);
                writeRemoteWindowGameMode(next);
                const nextFps: RemoteWindowQualityMaxFrameRate = next ? 144 : 30;
                setDraftMaxFrameRateFps(nextFps);
                onQualityApply({
                  preference: draftPreference,
                  maxBitrateCapMbps: draftCapMbps,
                  maxFrameRateFps: nextFps,
                });
                onGameModeChange?.(next);
              }}
            />
          </div>
          <label style={styles.moreField}>
            <span>串流偏好</span>
            <AmbientSelect
              aria-label="远程窗口串流偏好"
              data-testid="remote-window-video-preference-select"
              value={draftPreference}
              onChange={(event) => {
                const nextPref = event.currentTarget.value as RemoteWindowVideoPreference;
                setDraftPreference(nextPref);
                ((capInRange) ? (() => {
                  onQualityApply({ preference: nextPref, maxBitrateCapMbps: draftCapMbps, maxFrameRateFps: draftMaxFrameRateFps });
                })() : undefined);
              }}
              style={styles.bitrateSelect}
            >
              <option value="quality" style={{ background: '#182230', color: '#f3f6fb' }}>清晰优先</option>
              <option value="smooth" style={{ background: '#182230', color: '#f3f6fb' }}>流畅优先</option>
            </AmbientSelect>
          </label>
          <label style={styles.moreField}>
            <span>画质档位</span>
            <AmbientSelect
              aria-label="远程窗口画质档位"
              data-testid="remote-window-bitrate-tier-select"
              value={bitrateTier}
              onChange={(event) => {
                onBitrateTierChange?.(event.currentTarget.value as RemoteWindowBitrateTier);
              }}
              style={styles.bitrateSelect}
            >
              <option value="ultra-good" style={{ background: '#182230', color: '#f3f6fb' }}>最高质量（4K30=22M）</option>
              <option value="good" style={{ background: '#182230', color: '#f3f6fb' }}>均衡/自适应（4K30=10M）</option>
              <option value="ok" style={{ background: '#182230', color: '#f3f6fb' }}>均衡（4K30=10M）</option>
              <option value="smooth" style={{ background: '#182230', color: '#f3f6fb' }}>流畅/低延迟（4K30=4M）</option>
            </AmbientSelect>
          </label>
          <details data-testid={perfAdvancedSpec.testId} open={perfAdvancedSpec.defaultOpen || undefined} style={detailsBoxStyle}>
            <summary style={detailsSummaryStyle}>{perfAdvancedSpec.summaryLabel}</summary>
            <div style={detailsBodyStyle}>
              <label style={styles.moreField}>
                <span>帧率上限</span>
                <AmbientSelect
                  aria-label="远程窗口帧率上限"
                  data-testid="remote-window-max-frame-rate-select"
                  value={draftMaxFrameRateFps}
                  onChange={(event) => {
                    const nextFps = Number(event.currentTarget.value) as RemoteWindowQualityMaxFrameRate;
                    setDraftMaxFrameRateFps(nextFps);
                    ((capInRange) ? (() => {
                      onQualityApply({ preference: draftPreference, maxBitrateCapMbps: draftCapMbps, maxFrameRateFps: nextFps });
                    })() : undefined);
                  }}
                  style={{ ...styles.bitrateSelect, color: '#f3f6fb', background: '#182230' }}
                >
                  {REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS.map((frameRate) => (
                    <option key={frameRate} value={frameRate} style={{ background: '#182230', color: '#f3f6fb' }}>{`${frameRate} FPS`}</option>
                  ))}
                </AmbientSelect>
              </label>
              <label style={styles.moreField}>
                <span>总码率上限</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AmbientInput
                    aria-label="远程窗口总码率上限 Mbps"
                    data-testid="remote-window-bitrate-cap-input"
                    type="number"
                    min={REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS}
                    max={REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS}
                    step={0.5}
                    value={draftMaxBitrateCapMbps ?? ''}
                    placeholder={draftPreference === 'smooth' ? '1.5 (默认)' : '8 (默认)'}
                    onChange={(event) => {
const raw = event.currentTarget.value;
setDraftMaxBitrateCapMbps(raw);
const trimmed = raw.trim();
return (!trimmed) ? (() => {
                    onQualityApply({ preference: draftPreference, maxBitrateCapMbps: null, maxFrameRateFps: draftMaxFrameRateFps });
                    return;
                  })() : (() => {
const parsed = Number(trimmed);
((Number.isFinite(parsed) && parsed >= REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS && parsed <= REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS) ? (() => {
                    onQualityApply({ preference: draftPreference, maxBitrateCapMbps: parsed, maxFrameRateFps: draftMaxFrameRateFps });
                  })() : undefined);
})();
}}
                    style={{ width: 96, color: '#f3f6fb', background: '#182230' }}
                  />
                  <span>Mbps</span>
                </span>
              </label>
              {!capInRange ? (
                <div style={styles.moreDangerHint}>{`请输入 ${REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS}-${REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS} Mbps`}</div>
              ) : null}
              <label style={styles.moreField}>
                <span>视频编码</span>
                <AmbientSelect
                  aria-label="远程窗口视频编码"
                  data-testid="remote-window-video-codec-select"
                  value={videoCodec}
                  onChange={(event) => {
                    onVideoCodecChange?.(event.currentTarget.value as RemoteWindowVideoCodecPreference);
                  }}
                  style={styles.bitrateSelect}
                >
                  <option value="auto" style={{ background: '#182230', color: '#f3f6fb' }}>自动（优先 H265/硬件）</option>
                  <option value="h265" style={{ background: '#182230', color: '#f3f6fb' }}>H265 (HEVC)</option>
                  <option value="h264" style={{ background: '#182230', color: '#f3f6fb' }}>H264</option>
                  <option value="vp8" style={{ background: '#182230', color: '#f3f6fb' }}>VP8</option>
                  <option value="av1" style={{ background: '#182230', color: '#f3f6fb' }}>AV1</option>
                  <option value="vp9" style={{ background: '#182230', color: '#f3f6fb' }}>VP9</option>
                </AmbientSelect>
              </label>
              {computedCaptureSummary ? (
                <div data-testid="remote-window-computed-capture-summary" style={{ fontSize: 11, opacity: 0.78, paddingLeft: 2 }}>
                  {computedCaptureSummary}
                </div>
              ) : null}
              <div style={styles.moreField}>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-quality-apply"
                  disabled={!dirty || !capInRange}
                  onClick={handleApply}
                  style={styles.headerButton}
                >
                  应用
                </AmbientButton>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-quality-cancel"
                  onClick={handleCancel}
                  style={styles.headerButton}
                >
                  取消
                </AmbientButton>
              </div>
            </div>
          </details>
        </section>
      ) : null}
      {showSection('network') ? (
        <section data-testid="remote-window-section-network" style={sectionBoxStyle}>
          <div style={sectionTitleStyle}>网络与连接</div>
          <div data-testid="remote-window-user-stream-status">{streamStatusText}</div>
          <div data-testid="remote-window-user-network-status">{networkStatusText}</div>
          {hasNetworkRouteActions ? (
            surfacePolicy.showMorePanelPrimaryRouteControls ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                  <span>传输链路</span>
                  <span data-testid="remote-window-network-route-current" style={{ opacity: 0.85 }}>
                    {`当前链路：${formatResolvedRouteBadge(networkRouteControls?.resolvedPath)}`}
                  </span>
                </div>
                <div
                  data-testid="remote-window-network-route-group"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
                >
                  {networkRouteControls?.onUseAuto ? (
                    <AmbientButton
                      type="button"
                      data-testid="remote-window-route-auto"
                      onClick={() => networkRouteControls.onUseAuto?.()}
                      style={networkRouteControls.resolvedPath !== 'rtc-relay' && networkRouteControls.resolvedPath !== 'ws' ? styles.headerButtonActive : styles.headerButton}
                    >
                      自动选路
                    </AmbientButton>
                  ) : null}
                  {networkRouteControls?.onForceRelay ? (
                    <AmbientButton
                      type="button"
                      data-testid="remote-window-route-relay"
                      onClick={() => networkRouteControls.onForceRelay?.()}
                      style={networkRouteControls.resolvedPath === 'rtc-relay' ? styles.headerButtonActive : styles.headerButton}
                    >
                      强制中继
                    </AmbientButton>
                  ) : null}
                  {networkRouteControls?.onUseWebSocket ? (
                    <AmbientButton
                      type="button"
                      data-testid="remote-window-route-ws"
                      onClick={() => networkRouteControls.onUseWebSocket?.()}
                      style={networkRouteControls.resolvedPath === 'ws' ? styles.headerButtonActive : styles.headerButton}
                    >
                      WebSocket
                    </AmbientButton>
                  ) : null}
                </div>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                  <span>当前链路</span>
                  <span data-testid="remote-window-network-route-current" style={{ opacity: 0.85 }}>
                    {`当前链路：${formatResolvedRouteBadge(networkRouteControls?.resolvedPath)}`}
                  </span>
                </div>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-more-open-network-hud"
                  onClick={() => {
                    onNetworkHudOpenChange?.(true);
                    onDismiss();
                  }}
                  style={{ ...styles.headerButton, width: '100%', justifyContent: 'center' }}
                >
                  打开网络监控与选路面板
                </AmbientButton>
                <details data-testid={networkAdvancedSpec.testId} open={networkAdvancedSpec.defaultOpen || undefined} style={detailsBoxStyle}>
                  <summary style={detailsSummaryStyle}>{networkAdvancedSpec.summaryLabel}</summary>
                  <div style={detailsBodyStyle}>
                    <div
                      data-testid="remote-window-network-route-group"
                      style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
                    >
                      {networkRouteControls?.onUseAuto ? (
                        <AmbientButton
                          type="button"
                          data-testid="remote-window-route-auto"
                          onClick={() => networkRouteControls.onUseAuto?.()}
                          style={networkRouteControls.resolvedPath !== 'rtc-relay' && networkRouteControls.resolvedPath !== 'ws' ? styles.headerButtonActive : styles.headerButton}
                        >
                          自动选路
                        </AmbientButton>
                      ) : null}
                      {networkRouteControls?.onForceRelay ? (
                        <AmbientButton
                          type="button"
                          data-testid="remote-window-route-relay"
                          onClick={() => networkRouteControls.onForceRelay?.()}
                          style={networkRouteControls.resolvedPath === 'rtc-relay' ? styles.headerButtonActive : styles.headerButton}
                        >
                          强制中继
                        </AmbientButton>
                      ) : null}
                      {networkRouteControls?.onUseWebSocket ? (
                        <AmbientButton
                          type="button"
                          data-testid="remote-window-route-ws"
                          onClick={() => networkRouteControls.onUseWebSocket?.()}
                          style={networkRouteControls.resolvedPath === 'ws' ? styles.headerButtonActive : styles.headerButton}
                        >
                          WebSocket
                        </AmbientButton>
                      ) : null}
                    </div>
                  </div>
                </details>
              </>
            )
          ) : null}
          {surfacePolicy.showMorePanelPrimaryRouteControls ? (
            <label style={styles.moreField}>
              <span>网络状态浮窗</span>
              <AmbientSelect
                aria-label="网络状态浮窗"
                data-testid="remote-window-network-hud-select"
                value={networkHudOpen ? 'on' : 'off'}
                onChange={(event) => {
                  onNetworkHudOpenChange?.(event.currentTarget.value === 'on');
                }}
                style={styles.bitrateSelect}
              >
                <option value="off" style={{ background: '#182230', color: '#f3f6fb' }}>关闭</option>
                <option value="on" style={{ background: '#182230', color: '#f3f6fb' }}>开启</option>
              </AmbientSelect>
            </label>
          ) : null}
        </section>
      ) : null}
      {showSection('input') ? (
        <section data-testid="remote-window-section-input" style={sectionBoxStyle}>
          <div style={sectionTitleStyle}>输入与外设</div>
          <div style={styles.moreField} data-testid="remote-window-virtual-controls-menu-row">
            <span>虚拟键鼠与编辑</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }}>
              <AmbientButton
                type="button"
                data-testid="remote-window-virtual-controls-visible-toggle"
                onClick={() => {
                  const willShow = !virtualControlsState.visible;
                  remoteVirtualControlsCommandChannel.publish('toggle-visible');
                  ((willShow) ? (() => { onDismiss(); })() : undefined);
                }}
                style={virtualControlsState.visible ? styles.headerButtonActive : styles.headerButton}
              >
                {virtualControlsState.visible ? '隐藏键鼠' : '显示键鼠'}
              </AmbientButton>
              <AmbientButton
                type="button"
                data-testid="remote-window-virtual-controls-edit-toggle"
                onClick={() => {
                  remoteVirtualControlsCommandChannel.publish('toggle-edit');
                  onDismiss();
                }}
                style={virtualControlsEditing ? styles.headerButtonActive : styles.headerButton}
              >
                {virtualControlsEditing ? '关闭编辑' : '键位编辑'}
              </AmbientButton>
            </div>
          </div>
          <details data-testid={inputAdvancedSpec.testId} open={inputAdvancedSpec.defaultOpen || undefined} style={detailsBoxStyle}>
            <summary style={detailsSummaryStyle}>{inputAdvancedSpec.summaryLabel}</summary>
            <div style={detailsBodyStyle}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-virtual-controls-picker-button"
                  onClick={() => {
                    remoteVirtualControlsCommandChannel.publish('open-picker');
                    onDismiss();
                  }}
                  style={styles.headerButton}
                >
                  + 键位
                </AmbientButton>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-virtual-controls-opacity-toggle"
                  onClick={() => {
                    remoteVirtualControlsCommandChannel.publish('toggle-opacity');
                  }}
                  style={styles.headerButton}
                >
                  {virtualControlsState.opacityMode === 'standard' ? '半透' : '清晰'}
                </AmbientButton>
              </div>
              <div style={styles.moreField}>
                <span>键盘键码透传</span>
                <MenuToggleButton
                  testId="remote-window-keyboard-mode-toggle"
                  active={keyboardMode === 'hardware'}
                  activeLabel="硬件直通（虚拟机）"
                  inactiveLabel="自动（含虚拟机识别）"
                  onClick={() => {
                    const next: RemoteWindowKeyboardMode = keyboardMode === 'hardware' ? 'auto' : 'hardware';
                    setKeyboardMode(next);
                    writeRemoteWindowKeyboardMode(next);
                  }}
                />
              </div>
              <div style={styles.moreField} data-testid="remote-window-gamepad-status">
                <span>蓝牙手柄</span>
                <span style={{ fontSize: 12, opacity: 0.85 }}>
                  {connectedGamepads.length > 0
                    ? connectedGamepads.map((g) => `#${g.index + 1} ${g.id}`).join(' · ')
                    : '已就绪（连接手柄自动映射 Xbox 360）'}
                </span>
              </div>
              <label style={styles.moreField}>
                <span>图片粘贴快捷键</span>
                <AmbientSelect
                  aria-label="图片粘贴快捷键"
                  data-testid="remote-window-paste-shortcut-select"
                  value={pasteShortcut}
                  onChange={(event) => {
                    onPasteShortcutChange?.(event.currentTarget.value as 'cmd+v' | 'ctrl+v');
                  }}
                  style={styles.bitrateSelect}
                >
                  <option value="cmd+v" style={{ background: '#182230', color: '#f3f6fb' }}>Cmd+V（默认）</option>
                  <option value="ctrl+v" style={{ background: '#182230', color: '#f3f6fb' }}>Ctrl+V</option>
                </AmbientSelect>
              </label>
              <div style={styles.moreField}>
                <span>默认开启虚拟麦克风</span>
                <MenuToggleButton
                  testId="android-auto-virtual-mic-toggle"
                  active={autoVirtualMic}
                  onClick={() => {
                    const next = !autoVirtualMic;
                    setAutoVirtualMic(next);
                    writeAutoVirtualMicEnabled(next);
                  }}
                />
              </div>
              <details
                data-testid="remote-window-touch-gesture-guide"
                style={{
                  fontSize: 11,
                  lineHeight: 1.5,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'color-mix(in srgb, var(--zterm-panel-text) 5%, transparent)',
                  border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 60%, transparent)',
                  color: 'var(--zterm-panel-text)',
                }}
              >
                <summary style={{ fontWeight: 700, cursor: 'pointer', listStylePosition: 'inside' }}>触控手势说明</summary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 6, opacity: 0.9 }}>
                  <div>单击：远端鼠标左键单击</div>
                  <div>双击：远端鼠标左键双击（全屏不误放大）</div>
                  <div>长按：远端鼠标右键 / 拖拽框选</div>
                  <div>单指快速滑动：远端滚轮滚动</div>
                  <div>双指捏合：局部放大 / 缩小画面</div>
                  <div>双指捏合全屏模式：张开铺满全屏 / 捏合退回适应显示</div>
                  <div>放大后：单指平移视角、点按精确左键/双击、双指滚动，点顶部「倍数 · 复位」回 1×</div>
                </div>
              </details>
            </div>
          </details>
        </section>
      ) : null}
      {showSection('display') ? (
        <section data-testid="remote-window-section-display" style={sectionBoxStyle}>
          <div style={sectionTitleStyle}>显示与声音</div>
          <label style={styles.moreField}>
            <span>显示方向</span>
            <AmbientSelect
              aria-label="远程窗口显示方向"
              data-testid="remote-window-display-orientation-select"
              value={displayOrientation}
              onChange={(event) => {
                onDisplayOrientationChange?.(event.currentTarget.value as RemoteWindowOrientationPolicy);
                onDismiss();
              }}
              style={styles.bitrateSelect}
            >
              <option value="portrait" style={{ background: '#182230', color: '#f3f6fb' }}>竖屏</option>
              <option value="landscape" style={{ background: '#182230', color: '#f3f6fb' }}>横屏</option>
              <option value="follow-device" style={{ background: '#182230', color: '#f3f6fb' }}>跟随设备</option>
            </AmbientSelect>
          </label>
          <label style={styles.moreField}>
            <span>显示比例</span>
            <AmbientSelect
              aria-label="远程窗口显示比例"
              data-testid="remote-window-display-mode-select"
              value={fullscreenDisplayMode}
              onChange={(event) => {
                onFullscreenDisplayModeChange?.(event.currentTarget.value as 'fit' | 'fill');
                onDismiss();
              }}
              style={styles.bitrateSelect}
            >
              <option value="fit" style={{ background: '#182230', color: '#f3f6fb' }}>适应（完整显示）</option>
              <option value="fill" style={{ background: '#182230', color: '#f3f6fb' }}>充满（按本地容器）</option>
            </AmbientSelect>
          </label>
          <div style={styles.moreField}>
            <span>串流声音</span>
            <MenuToggleButton
              testId="remote-window-audio-enabled-toggle"
              ariaLabel="远程窗口串流声音"
              active={audioEnabled}
              onClick={() => {
                const next = !audioEnabled;
                onAudioEnabledChange?.(next);
                setAutoRemoteAudio(next);
                writeAutoRemoteAudioEnabled(next);
              }}
            />
          </div>
          {onHostPrivacyChange ? (
            <>
              <div style={styles.moreField}>
                <span>主机隐私屏</span>
                <MenuToggleButton
                  testId="android-host-privacy-screen-toggle"
                  active={hostPrivacyScreen}
                  onClick={() => {
                    const next = !hostPrivacyScreen;
                    setHostPrivacyScreen(next);
                    onHostPrivacyChange({ privacyScreen: next });
                  }}
                />
              </div>
              <div style={styles.moreField}>
                <span>静音主机外放</span>
                <MenuToggleButton
                  testId="android-host-mute-local-audio-toggle"
                  active={hostMuteLocalAudio}
                  onClick={() => {
                    const next = !hostMuteLocalAudio;
                    setHostMuteLocalAudio(next);
                    onHostPrivacyChange({ muteLocalAudio: next });
                  }}
                />
              </div>
            </>
          ) : null}
          {browserMode && onBrowserUserAgentChange ? (
            <label style={styles.moreField}>
              <span>浏览器排版</span>
              <AmbientSelect
                aria-label="浏览器移动 UA"
                data-testid="remote-window-browser-user-agent-select"
                value={browserUserAgent}
                disabled={browserUserAgentStatus === 'pending'}
                onChange={(event) => {
                  onBrowserUserAgentChange(event.currentTarget.value as RemoteWindowBrowserUserAgent);
                  onDismiss();
                }}
                style={styles.bitrateSelect}
              >
                <option value="desktop">桌面版</option>
                <option value="mobile">移动版</option>
              </AmbientSelect>
              <span data-testid="remote-window-browser-user-agent-status">
                {browserUserAgentStatus === 'pending' ? '正在切换…' : browserUserAgentStatus === 'rejected' ? `失败：${browserUserAgentError || 'CDP 未接受'}` : browserUserAgentStatus === 'applied' ? '已应用' : ''}
              </span>
            </label>
          ) : null}
          <details data-testid={displayAdvancedSpec.testId} open={displayAdvancedSpec.defaultOpen || undefined} style={detailsBoxStyle}>
            <summary style={detailsSummaryStyle}>{displayAdvancedSpec.summaryLabel}</summary>
            <div style={detailsBodyStyle}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={styles.moreField}>
                  <span>双指捏合全屏模式</span>
                  <MenuToggleButton
                    testId="remote-window-pinch-to-fullscreen-toggle"
                    active={pinchToFullscreenMode || gameMode}
                    onClick={() => {
                      const next = !pinchToFullscreenMode;
                      setPinchToFullscreenMode(next);
                      writeRemoteWindowPinchToFullscreenMode(next);
                    }}
                  />
                </div>
                <span style={{ fontSize: 11, color: 'var(--zterm-panel-muted)' }}>
                  双指张开切铺满全屏，捏合退回适应显示（游戏模式自动启用）
                </span>
              </div>
              {fullscreen ? (
                <AmbientButton
                  type="button"
                  data-testid="remote-window-fullscreen-display-toggle"
                  onClick={onToggleFullscreenDisplayMode}
                  style={styles.headerButton}
                >
                  重新匹配远端比例
                </AmbientButton>
              ) : null}
              <label style={styles.moreField}>
                <span>分辨率模式</span>
                <AmbientSelect
                  aria-label="远程窗口分辨率模式"
                  data-testid="remote-window-resolution-scale-select"
                  value={resolutionScale}
                  onChange={(event) => {
                    onResolutionScaleChange?.(event.currentTarget.value as RemoteWindowResolutionScale);
                  }}
                  style={styles.bitrateSelect}
                >
                  <option value="native" style={{ background: '#182230', color: '#f3f6fb' }}>原始分辨率（锁定原生像素）</option>
                  <option value="2160p" style={{ background: '#182230', color: '#f3f6fb' }}>4K (2160P)</option>
                  <option value="1080p" style={{ background: '#182230', color: '#f3f6fb' }}>1080P</option>
                  <option value="720p" style={{ background: '#182230', color: '#f3f6fb' }}>720P</option>
                  <option value="half" style={{ background: '#182230', color: '#f3f6fb' }}>1/2 分辨率（宽高减半）</option>
                </AmbientSelect>
              </label>
              <label style={styles.moreField}>
                <span>窗口缩放</span>
                <AmbientSelect
                  aria-label="远程窗口缩放策略"
                  data-testid="remote-window-resize-policy-select"
                  value={resizePolicy}
                  onChange={(event) => {
                    onResizePolicyChange?.(event.currentTarget.value as RemoteWindowResizePolicy);
                    onDismiss();
                  }}
                  style={styles.bitrateSelect}
                >
                  <option value="resize-remote" style={{ background: '#182230', color: '#f3f6fb' }}>按比例原大小（放大点对点）</option>
                  <option value="resize-remote-ppi" style={{ background: '#182230', color: '#f3f6fb' }}>自适应 PPI（按显示字号）</option>
                  <option value="preserve-remote" style={{ background: '#182230', color: '#f3f6fb' }}>保持原窗口尺寸</option>
                </AmbientSelect>
              </label>
              <div style={styles.moreField}>
                <span>默认播放远端声音</span>
                <MenuToggleButton
                  testId="android-auto-remote-audio-toggle"
                  active={autoRemoteAudio}
                  onClick={() => {
                    const next = !autoRemoteAudio;
                    setAutoRemoteAudio(next);
                    writeAutoRemoteAudioEnabled(next);
                    onAudioEnabledChange?.(next);
                  }}
                />
              </div>
              <label style={styles.moreField}>
                <span>声音路由策略</span>
                <AmbientSelect
                  aria-label="声音路由策略"
                  data-testid="android-audio-route-select"
                  value={audioRouteMode}
                  onChange={(event) => {
                    const next = event.currentTarget.value as RemoteAudioRouteMode;
                    setAudioRouteMode(next);
                    writeRemoteAudioRouteMode(next);
                    onAudioEnabledChange?.(next !== 'host-only');
                  }}
                  style={styles.bitrateSelect}
                >
                  <option value="remote-mute-host" style={{ background: '#182230', color: '#f3f6fb' }}>远端播放（静音宿主）</option>
                  <option value="both" style={{ background: '#182230', color: '#f3f6fb' }}>双端同时播放</option>
                  <option value="host-only" style={{ background: '#182230', color: '#f3f6fb' }}>仅宿主播放</option>
                </AmbientSelect>
              </label>
              {onStageRelayout || onStageFontScaleChange ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px 0', borderTop: '1px solid rgba(148,163,184,0.16)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', fontWeight: 700 }}>
                    <span>全局 APP 排布（10:12 · 服务器同步）</span>
                    {onStageRelayout ? (
                      <AmbientButton
                        type="button"
                        data-testid="android-stage-relayout-btn"
                        onClick={() => {
                          onStageRelayout();
                          onDismiss();
                        }}
                      >
                        一键排版
                      </AmbientButton>
                    ) : null}
                  </div>
                  {onStageFontScaleChange ? (
                    <>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        {REMOTE_WINDOW_STAGE_FONT_TIERS.map((meta) => (
                          <AmbientButton
                            key={meta.id}
                            type="button"
                            data-testid={`android-stage-tier-${meta.id}`}
                            selected={stageTier === meta.id}
                            onClick={() => {
                              setStageTier(meta.id);
                              writeSelectedStageFontTier(meta.id);
                              onStageFontScaleChange(meta.id, stageTiers, atlasPrimarySecondaryScaling);
                            }}
                            style={{ flex: 1 }}
                          >
                            {meta.label} {meta.ratioLabel}
                          </AmbientButton>
                        ))}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
                        <span>像素</span>
                        <AmbientInput
                          type="number"
                          value={String(stageTiers[stageTier].width)}
                          onChange={(e) => {
                            const width = Number(e.currentTarget.value) || stageTiers[stageTier].width;
                            setStageTiers((prev) => ({ ...prev, [stageTier]: { ...prev[stageTier], width } }));
                          }}
                          style={{ width: '72px' }}
                        />
                        <span>×</span>
                        <AmbientInput
                          type="number"
                          value={String(stageTiers[stageTier].height)}
                          onChange={(e) => {
                            const height = Number(e.currentTarget.value) || stageTiers[stageTier].height;
                            setStageTiers((prev) => ({ ...prev, [stageTier]: { ...prev[stageTier], height } }));
                          }}
                          style={{ width: '72px' }}
                        />
                        <AmbientButton
                          type="button"
                          data-testid="android-stage-tier-apply"
                          onClick={() => {
                            const saved = writeStageFontTierConfig(stageTiers);
                            setStageTiers(saved);
                            onStageFontScaleChange(stageTier, saved, atlasPrimarySecondaryScaling);
                          }}
                        >
                          同步
                        </AmbientButton>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', paddingTop: '4px' }}>
                        <span style={{ fontSize: '11px', opacity: 0.85 }}>组合串流带宽策略</span>
                        <div
                          data-testid="android-atlas-strategy-selector"
                          style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px' }}
                        >
                          {ATLAS_BANDWIDTH_STRATEGY_OPTIONS.map((rule) => (
                            <AmbientButton
                              key={rule.strategy}
                              type="button"
                              data-testid={`android-atlas-strategy-${rule.strategy}`}
                              selected={atlasStrategy === rule.strategy}
                              title={rule.description}
                              onClick={() => {
                                const saved = writeAtlasBandwidthStrategy(rule.strategy);
                                const spec = resolveAtlasBandwidthStrategySpec(saved);
                                setAtlasStrategy(saved);
                                setAtlasPrimarySecondaryScaling(spec.primarySecondaryScaling);
                                writeAtlasPrimarySecondaryScaling(spec.primarySecondaryScaling);
                                onStageFontScaleChange(stageTier, stageTiers, spec.primarySecondaryScaling, saved);
                              }}
                            >
                              {rule.label}
                            </AmbientButton>
                          ))}
                        </div>
                      </div>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          </details>
        </section>
      ) : null}
      {showSection('system') ? (
        <section data-testid="remote-window-section-system" style={sectionBoxStyle}>
          <div style={sectionTitleStyle}>系统与会话</div>
          {workspaceMenuActions ? (
            <div
              data-testid="remote-window-workspace-system-actions"
              onClick={(event) => {
                (((event.target as Element).closest('button')) ? (() => { onDismiss(); })() : undefined);
              }}
              style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}
            >
              {workspaceMenuActions}
            </div>
          ) : null}
          <details data-testid={systemAdvancedSpec.testId} open={systemAdvancedSpec.defaultOpen || undefined} style={detailsBoxStyle}>
            <summary style={detailsSummaryStyle}>{systemAdvancedSpec.summaryLabel}</summary>
            <div style={detailsBodyStyle}>
              {onRemoteClose ? (
                <div style={styles.moreDangerRow}>
                  <div style={styles.moreDangerCopy}>
                    <span>关闭远端窗口</span>
                    <span style={styles.moreDangerHint}>此操作会关闭所选远端窗口</span>
                  </div>
                  <AmbientButton
                    type="button"
                    data-testid="remote-window-remote-close"
                    aria-label="远程关闭当前窗口"
                    title="远程关闭当前窗口"
                    onClick={onRemoteClose}
                    style={styles.headerIconButtonDanger}
                  >
                    <RemoteWindowIcon name="close-window" />
                  </AmbientButton>
                </div>
              ) : null}
              {developerDiagnostics}
            </div>
          </details>
        </section>
      ) : null}
    </div>
  );
}
