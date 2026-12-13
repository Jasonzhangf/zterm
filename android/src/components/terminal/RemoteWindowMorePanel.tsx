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
  readAutoRemoteAudioEnabled,
  readAutoVirtualMicEnabled,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
  writeSelectedStageFontTier,
  writeStageFontTierConfig,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
} from '@zterm/shared';
import { styles } from './remote-window-overlay-styles';
import { RemoteWindowIcon } from './remote-window-icons';
import { AmbientButton, AmbientInput, AmbientSelect } from '../ambient';
import type { RemoteWindowOrientationPolicy, RemoteWindowResizePolicy } from './remote-window-overlay-helpers';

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
  onStageFontScaleChange?: (tier: RemoteWindowStageFontTierId, tiers: RemoteWindowStageFontTierConfig) => void;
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
  audioEnabled = false,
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
}: RemoteWindowMorePanelProps) {
  const [stageTier, setStageTier] = useState<RemoteWindowStageFontTierId>(() => readSelectedStageFontTier());
  const [stageTiers, setStageTiers] = useState<RemoteWindowStageFontTierConfig>(() => readStageFontTierConfig());
  const [draftPreference, setDraftPreference] = useState<RemoteWindowVideoPreference>(qualitySettings.preference);
  const [autoVirtualMic, setAutoVirtualMic] = useState<boolean>(() => readAutoVirtualMicEnabled());
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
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
    if (!capInRange) {
      return;
    }
    if (dirty) {
      onQualityApply({
        preference: draftPreference,
        maxBitrateCapMbps: draftCapMbps,
        maxFrameRateFps: draftMaxFrameRateFps,
      });
    }
    onDismiss();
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
        <span>串流设置</span>
        <AmbientButton
          type="button"
          data-testid="remote-window-more-close"
          aria-label="关闭串流设置"
          title="关闭串流设置"
          onClick={onDismiss}
          style={styles.morePanelCloseButton}
        >
          收起
        </AmbientButton>
      </div>
      {quickTools && (
        <div role="group" aria-label="串流快捷操作" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingBlock: 6 }}>
          {quickTools}
        </div>
      )}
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
        <span>串流偏好</span>
        <AmbientSelect
          aria-label="远程窗口串流偏好"
          data-testid="remote-window-video-preference-select"
          value={draftPreference}
          onChange={(event) => {
            const nextPref = event.currentTarget.value as RemoteWindowVideoPreference;
            setDraftPreference(nextPref);
            if (capInRange) {
              onQualityApply({ preference: nextPref, maxBitrateCapMbps: draftCapMbps, maxFrameRateFps: draftMaxFrameRateFps });
            }
          }}
          style={styles.bitrateSelect}
        >
          <option value="quality" style={{ background: '#182230', color: '#f3f6fb' }}>清晰优先</option>
          <option value="smooth" style={{ background: '#182230', color: '#f3f6fb' }}>流畅优先</option>
        </AmbientSelect>
      </label>
      <label style={styles.moreField}>
        <span>默认开启虚拟麦克风</span>
        <AmbientButton
          type="button"
          data-testid="android-auto-virtual-mic-toggle"
          onClick={() => {
            const next = !autoVirtualMic;
            setAutoVirtualMic(next);
            writeAutoVirtualMicEnabled(next);
          }}
        >
          {autoVirtualMic ? '已开启' : '已关闭'}
        </AmbientButton>
      </label>
      <label style={styles.moreField}>
        <span>默认播放远端声音</span>
        <AmbientButton
          type="button"
          data-testid="android-auto-remote-audio-toggle"
          onClick={() => {
            const next = !autoRemoteAudio;
            setAutoRemoteAudio(next);
            writeAutoRemoteAudioEnabled(next);
          }}
        >
          {autoRemoteAudio ? '已开启' : '已关闭'}
        </AmbientButton>
      </label>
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
      {computedCaptureSummary ? (
        <div data-testid="remote-window-computed-capture-summary" style={{ fontSize: 11, opacity: 0.78, paddingLeft: 2 }}>
          {computedCaptureSummary}
        </div>
      ) : null}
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
      <label style={styles.moreField}>
        <span>串流声音</span>
        <AmbientSelect
          aria-label="远程窗口串流声音"
          data-testid="remote-window-audio-enabled-select"
          value={audioEnabled ? 'on' : 'off'}
          onChange={(event) => {
            onAudioEnabledChange?.(event.currentTarget.value === 'on');
          }}
          style={styles.bitrateSelect}
        >
          <option value="off" style={{ background: '#182230', color: '#f3f6fb' }}>关闭</option>
          <option value="on" style={{ background: '#182230', color: '#f3f6fb' }}>开启</option>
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
                一键重排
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
                      onStageFontScaleChange(meta.id, stageTiers);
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
                    onStageFontScaleChange(stageTier, saved);
                  }}
                >
                  同步
                </AmbientButton>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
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
              if (!trimmed) {
                onQualityApply({ preference: draftPreference, maxBitrateCapMbps: null, maxFrameRateFps: draftMaxFrameRateFps });
                return;
              }
              const parsed = Number(trimmed);
              if (Number.isFinite(parsed) && parsed >= REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS && parsed <= REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS) {
                onQualityApply({ preference: draftPreference, maxBitrateCapMbps: parsed, maxFrameRateFps: draftMaxFrameRateFps });
              }
            }}
            style={{ width: 96, color: '#f3f6fb', background: '#182230' }}
          />
          <span>Mbps</span>
        </span>
      </label>
      <label style={styles.moreField}>
        <span>帧率上限</span>
        <AmbientSelect
          aria-label="远程窗口帧率上限"
          data-testid="remote-window-max-frame-rate-select"
          value={draftMaxFrameRateFps}
          onChange={(event) => {
            const nextFps = Number(event.currentTarget.value) as RemoteWindowQualityMaxFrameRate;
            setDraftMaxFrameRateFps(nextFps);
            if (capInRange) {
              onQualityApply({ preference: draftPreference, maxBitrateCapMbps: draftCapMbps, maxFrameRateFps: nextFps });
            }
          }}
          style={{ ...styles.bitrateSelect, color: '#f3f6fb', background: '#182230' }}
        >
          {REMOTE_WINDOW_QUALITY_FRAME_RATE_OPTIONS.map((frameRate) => (
            <option key={frameRate} value={frameRate} style={{ background: '#182230', color: '#f3f6fb' }}>{`${frameRate} FPS`}</option>
          ))}
        </AmbientSelect>
      </label>
      {!capInRange ? (
        <div style={styles.moreDangerHint}>{`请输入 ${REMOTE_WINDOW_VIDEO_CAP_MIN_MBPS}-${REMOTE_WINDOW_VIDEO_CAP_MAX_MBPS} Mbps`}</div>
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
      <div data-testid="remote-window-user-stream-status">{streamStatusText}</div>
      <div data-testid="remote-window-user-network-status">{networkStatusText}</div>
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
  );
}
