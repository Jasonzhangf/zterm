import { useState, type CSSProperties } from 'react';
import {
  ATLAS_BANDWIDTH_STRATEGY_OPTIONS,
  REMOTE_WINDOW_QUALITY_PRESETS,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  readAtlasBandwidthStrategy,
  readAtlasPrimarySecondaryScaling,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  resolveAtlasBandwidthStrategySpec,
  writeAtlasBandwidthStrategy,
  writeAtlasPrimarySecondaryScaling,
  type AtlasBandwidthStrategy,
  type DiagnosticsUploadResult,
  type FourLayerDiagnosticsReport,
  type RemoteWindowDisplayMode,
  type RemoteWindowQualityPreset,
  type RemoteWindowResolutionMode,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
} from '@zterm/shared';
import { MinimalIcon } from '../../components/MinimalIcon';
import {
  macDiagnosticsStore,
  runMacFourLayerDiagnostics,
  sendMacDiagnosticsToServer,
} from './MacNetworkDiagnostics';
import { formatAbrDiagnosisSummary } from './MacRemoteWindowNetStatsCard';
import { useMacFloatingHeaderDrag } from './useMacFloatingHeaderDrag';
import type {
  MacRemoteWindowCodecOption,
  MacRemoteWindowCursorMode,
  MacRemoteWindowFpsOption,
  MacRemoteWindowNetStats,
  MacRemoteWindowRoutePolicy,
  MacRemoteWindowSessionSnapshot,
} from './MacRemoteWindowClient';

export function MacStreamPlaybackControls({
  phase,
  streamId,
  hasActiveTarget,
  error,
  onStopStream,
  onStartStream,
}: {
  phase: MacRemoteWindowSessionSnapshot['phase'];
  streamId: string | null;
  hasActiveTarget: boolean;
  error: string;
  onStopStream?: () => void;
  onStartStream?: () => void;
}) {
  return (
    <>
      {onStopStream && streamId && (
        <button type="button" className="mac-secondary-button" disabled={phase === 'stopping'} onClick={onStopStream}>
          {phase === 'cleanup-pending' ? '重试停止' : '停止串流'}
        </button>
      )}
      {onStartStream && hasActiveTarget && (phase === 'stopped' || phase === 'cleanup-pending' || phase === 'error') && (
        <button type="button" className="mac-secondary-button" onClick={onStartStream}>
          {phase === 'stopped' ? '开始串流' : '重新串流'}
        </button>
      )}
      {phase === 'cleanup-pending' && error && <p role="status">{error}</p>}
    </>
  );
}

const SELECT_STYLE: CSSProperties = {
  background: 'var(--shell-panelBg)',
  color: 'var(--shell-panelText)',
  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 36%, transparent)',
  borderRadius: 6,
  padding: '3px 6px',
};

const ROW_STYLE: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  fontSize: 12,
};

function toggleStyle(active: boolean): CSSProperties {
  return {
    background: active ? 'var(--shell-panelActive)' : 'transparent',
    color: active ? 'var(--shell-panelActiveText)' : 'var(--shell-panelMuted)',
    borderColor: active ? 'currentColor' : 'color-mix(in srgb, var(--shell-panelMuted) 30%, transparent)',
  };
}

export interface MacRemoteWindowControlCenterProps {
  style: CSSProperties;
  compact?: boolean;
  snapshot: MacRemoteWindowSessionSnapshot;
  netStats?: MacRemoteWindowNetStats | null;
  displayMode: RemoteWindowDisplayMode;
  appScaleMode?: 'actual' | 'fit';
  autoResizeWindow: boolean;
  autoSyncClipboard: boolean;
  autoVirtualMic: boolean;
  autoRemoteAudio: boolean;
  hostPrivacyScreen?: boolean;
  hostMuteLocalAudio?: boolean;
  hasTransport: boolean;
  onUpdateVideoOptions: (opts: {
    qualityPreset?: RemoteWindowQualityPreset;
    resolutionMode?: RemoteWindowResolutionMode;
    maxFrameRateFps?: MacRemoteWindowFpsOption;
    maxBitrateBps?: number | null;
    keyframeIntervalSec?: number | null;
    preferredCodec?: MacRemoteWindowCodecOption | null;
    cursorMode?: MacRemoteWindowCursorMode;
    routePolicy?: MacRemoteWindowRoutePolicy;
  }) => void;
  onRoutePolicyChange: (policy: MacRemoteWindowRoutePolicy) => void;
  onToggleDisplayMode: () => void;
  onToggleAppScaleMode?: () => void;
  onToggleAutoResizeWindow: () => void;
  onToggleClipboardSync: () => void;
  onToggleAutoVirtualMic: () => void;
  onToggleAutoRemoteAudio: () => void;
  onToggleHostPrivacyScreen?: () => void;
  onToggleHostMuteLocalAudio?: () => void;
  onSyncClipboardNow: () => void;
  onSendKeyTap?: (key: string, mods?: { metaKey?: boolean; shiftKey?: boolean; code?: string }) => void;
  onOpenFileTransfer?: () => void;
  onRefreshTargets: () => void;
  onStageRelayout?: () => void;
  onStageFontScaleChange?: (
    tier: RemoteWindowStageFontTierId,
    tiers: RemoteWindowStageFontTierConfig,
    atlasPrimarySecondaryScaling?: boolean,
    atlasBandwidthStrategy?: AtlasBandwidthStrategy,
  ) => void;
  onStopStream?: () => void;
  onStartStream?: () => void;
}

export function MacRemoteWindowControlCenter({
  style,
  compact = false,
  snapshot,
  netStats = null,
  displayMode,
  appScaleMode = 'actual',
  autoResizeWindow,
  autoSyncClipboard,
  autoVirtualMic,
  autoRemoteAudio,
  hostPrivacyScreen = true,
  hostMuteLocalAudio = true,
  hasTransport,
  onUpdateVideoOptions,
  onRoutePolicyChange,
  onToggleDisplayMode,
  onToggleAppScaleMode,
  onToggleAutoResizeWindow,
  onToggleClipboardSync,
  onToggleAutoVirtualMic,
  onToggleAutoRemoteAudio,
  onToggleHostPrivacyScreen,
  onToggleHostMuteLocalAudio,
  onSyncClipboardNow,
  onSendKeyTap,
  onOpenFileTransfer,
  onRefreshTargets,
  onStageRelayout,
  onStageFontScaleChange,
  onStopStream,
  onStartStream,
}: MacRemoteWindowControlCenterProps) {
  const [stageTier, setStageTier] = useState<RemoteWindowStageFontTierId>(() => readSelectedStageFontTier());
  const [stageTiers, setStageTiers] = useState<RemoteWindowStageFontTierConfig>(() => readStageFontTierConfig());
  const [atlasPrimarySecondaryScaling, setAtlasPrimarySecondaryScaling] = useState<boolean>(
    () => readAtlasPrimarySecondaryScaling(),
  );
  const [atlasStrategy, setAtlasStrategy] = useState<AtlasBandwidthStrategy>(
    () => readAtlasBandwidthStrategy(),
  );
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagReport, setDiagReport] = useState<FourLayerDiagnosticsReport | null>(
    () => macDiagnosticsStore.getFourLayerReport(),
  );
  const [diagUploading, setDiagUploading] = useState(false);
  const [diagUploadResult, setDiagUploadResult] = useState<DiagnosticsUploadResult | null>(null);
  const handleRunSelfTest = async () => (diagRunning) ? undefined : (async () => {
setDiagRunning(true);
setDiagUploadResult(null);
try {
      const report = await runMacFourLayerDiagnostics();
      setDiagReport(report);
    } finally {
      setDiagRunning(false);
    }
})();
  const handleUploadDiagnostics = async () => (!diagReport || diagUploading) ? undefined : (async () => {
setDiagUploading(true);
try {
      const result = await sendMacDiagnosticsToServer(diagReport);
      setDiagUploadResult(result);
    } finally {
      setDiagUploading(false);
    }
})();
  const headerDrag = useMacFloatingHeaderDrag();
  return (
    <div
      ref={headerDrag.panelRef}
      data-mac-stage-popover-root="true"
      data-testid="mac-remote-window-network-menu"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        width: 310,
        background: 'var(--shell-panelSurface)',
        color: 'var(--shell-panelText)',
        border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
        borderRadius: 12,
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        boxShadow: '0 16px 40px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
        ...style,
        ...headerDrag.panelStyle,
      }}
    >
      <strong
        onPointerDown={headerDrag.headerDragProps.onPointerDown}
        onDoubleClick={headerDrag.headerDragProps.onDoubleClick}
        title="拖拽移动，双击复位"
        style={{ fontSize: 13, ...headerDrag.headerDragProps.style }}
      >
        控制中心（画质 · 网络 · 工具）
      </strong>

      <MacStreamPlaybackControls
        phase={snapshot.phase}
        streamId={snapshot.streamId}
        hasActiveTarget={Boolean(snapshot.activeTarget)}
        error={snapshot.error}
        onStopStream={onStopStream}
        onStartStream={onStartStream}
      />

      <label style={ROW_STYLE}>
        <span>画质预设（保持原生分辨率）</span>
        <select
          value={snapshot.qualityPreset}
          onChange={(e) => {
            const nextPreset = e.target.value as RemoteWindowQualityPreset;
            onUpdateVideoOptions({
              qualityPreset: nextPreset,
              maxBitrateBps: null,
              keyframeIntervalSec: null,
              preferredCodec: null,
              maxFrameRateFps: REMOTE_WINDOW_QUALITY_PRESETS[nextPreset].targetFps as MacRemoteWindowFpsOption,
            });
          }}
          style={SELECT_STYLE}
        >
          {(Object.keys(REMOTE_WINDOW_QUALITY_PRESETS) as RemoteWindowQualityPreset[]).map((key) => (
            <option key={key} value={key}>{REMOTE_WINDOW_QUALITY_PRESETS[key].label}</option>
          ))}
        </select>
      </label>

      <label style={ROW_STYLE}>
        <span>分辨率锁定</span>
        <select
          data-testid="mac-remote-window-resolution-mode"
          value={snapshot.resolutionMode}
          onChange={(e) => onUpdateVideoOptions({ resolutionMode: e.target.value as RemoteWindowResolutionMode })}
          style={SELECT_STYLE}
        >
          <option value="native">原始分辨率（锁定原生）</option>
          <option value="2160p">4K (2160P)</option>
          <option value="1080p">1080P</option>
          <option value="720p">720P</option>
          <option value="half">1/2 分辨率</option>
        </select>
      </label>

      <label style={ROW_STYLE}>
        <span>帧率上限 (FPS)</span>
        <select
          value={snapshot.maxFrameRateFps}
          onChange={(e) => onUpdateVideoOptions({ maxFrameRateFps: Number(e.target.value) as MacRemoteWindowFpsOption })}
          style={SELECT_STYLE}
        >
          <option value={5}>5 fps (静态高清晰)</option>
          <option value={10}>10 fps</option>
          <option value={15}>15 fps (原画推荐)</option>
          <option value={24}>24 fps</option>
          <option value={30}>30 fps (均衡推荐)</option>
          <option value={60}>60 fps (流畅推荐)</option>
        </select>
      </label>

      <label style={ROW_STYLE}>
        <span>码率上限 (Bitrate)</span>
        <select
          value={snapshot.maxBitrateBps ?? 0}
          onChange={(e) => {
            const val = Number(e.target.value);
            onUpdateVideoOptions({ maxBitrateBps: val > 0 ? val : null });
          }}
          style={SELECT_STYLE}
        >
          <option value={0}>跟随预设</option>
          <option value={6_000_000}>6 Mbps</option>
          <option value={10_000_000}>10 Mbps</option>
          <option value={14_000_000}>14 Mbps</option>
          <option value={18_000_000}>18 Mbps</option>
          <option value={22_000_000}>22 Mbps</option>
          <option value={30_000_000}>30 Mbps (极高码率)</option>
        </select>
      </label>

      {!compact ? (
        <>
          <label style={ROW_STYLE}>
            <span>GOP / 关键帧间隔</span>
            <select
              value={snapshot.keyframeIntervalSec ?? 0}
              onChange={(e) => {
                const val = Number(e.target.value);
                onUpdateVideoOptions({ keyframeIntervalSec: val > 0 ? val : null });
              }}
              style={SELECT_STYLE}
            >
              <option value={0}>跟随预设 (4-8s)</option>
              <option value={4}>4 秒 (短 GOP · 快速恢复)</option>
              <option value={6}>6 秒 (均衡 GOP)</option>
              <option value={8}>8 秒 (稳态 GOP)</option>
            </select>
          </label>

          <label style={ROW_STYLE}>
            <span>视频编码器</span>
            <select
              value={snapshot.preferredCodec ?? 'preset'}
              onChange={(e) => {
                const val = e.target.value;
                onUpdateVideoOptions({ preferredCodec: val === 'preset' ? null : (val as MacRemoteWindowCodecOption) });
              }}
              style={SELECT_STYLE}
            >
              <option value="preset">跟随预设 (H.264 默认兼容)</option>
              <option value="h264">H.264 (VideoToolbox 硬编 · 推荐)</option>
              <option
                value="hevc"
                disabled={!(snapshot.hostCapabilities?.some((cap) => cap.trim().toLowerCase() === 'codec:hevc'))}
              >
                {snapshot.hostCapabilities?.some((cap) => cap.trim().toLowerCase() === 'codec:hevc')
                  ? 'H.265 / HEVC (主机支持 · 需客户端发起)'
                  : 'H.265 / HEVC (当前主机未上报支持)'}
              </option>
            </select>
          </label>

          <label style={ROW_STYLE}>
            <span>鼠标指针显示</span>
            <select
              data-testid="mac-remote-window-cursor-mode"
              value={snapshot.cursorMode}
              onChange={(e) => onUpdateVideoOptions({ cursorMode: e.target.value as MacRemoteWindowCursorMode })}
              style={SELECT_STYLE}
            >
              <option value="both">两个都显示</option>
              <option value="local-only">仅显示本地鼠标</option>
              <option value="remote-only">仅显示远端鼠标</option>
            </select>
          </label>
        </>
      ) : null}

      <label style={ROW_STYLE}>
        <span>网络路由</span>
        <select
          value={snapshot.routePolicy}
          onChange={(e) => onRoutePolicyChange(e.target.value as MacRemoteWindowRoutePolicy)}
          style={SELECT_STYLE}
        >
          <option value="auto">自动（IPv4 打洞 / 直连 / 中继兜底）</option>
          <option value="webrtc-udp-ipv4">WebRTC UDP 打洞 (IPv4)</option>
          <option value="webrtc-udp-ipv6">WebRTC UDP 打洞 (IPv6)</option>
          <option value="direct-only">仅直连（LAN / Tailscale）</option>
          <option value="relay-only">仅 Relay 中继 (TURN)</option>
        </select>
      </label>

      {onStageRelayout || onStageFontScaleChange ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--shell-panelMuted)' }}>
            <span>全局 APP 排布（10:12 · 服务器同步）</span>
            {onStageRelayout ? (
              <button
                type="button"
                data-testid="mac-stage-relayout-btn"
                className="mac-secondary-button"
                disabled={!hasTransport}
                onClick={onStageRelayout}
                style={{ fontSize: 11, padding: '2px 8px' }}
              >
                一键重排
              </button>
            ) : null}
          </div>
          {onStageFontScaleChange ? (
            <>
              <div style={{ display: 'flex', gap: 4 }}>
                {REMOTE_WINDOW_STAGE_FONT_TIERS.map((meta) => {
                  const active = stageTier === meta.id;
                  return (
                    <button
                      key={meta.id}
                      type="button"
                      data-testid={`mac-stage-tier-${meta.id}`}
                      className="mac-secondary-button"
                      disabled={!hasTransport}
                      onClick={() => {
                        setStageTier(meta.id);
                        onStageFontScaleChange(meta.id, stageTiers, atlasPrimarySecondaryScaling);
                      }}
                      style={{ flex: 1, fontSize: 11, padding: '3px 4px', ...toggleStyle(active) }}
                    >
                      {meta.label} {meta.ratioLabel}
                    </button>
                  );
                })}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                <span style={{ color: 'var(--shell-panelMuted)', flexShrink: 0 }}>像素</span>
                <input
                  type="number"
                  min={240}
                  max={2400}
                  value={stageTiers[stageTier].width}
                  onChange={(e) => {
                    const width = Number(e.target.value) || stageTiers[stageTier].width;
                    setStageTiers((prev) => ({ ...prev, [stageTier]: { ...prev[stageTier], width } }));
                  }}
                  style={{ ...SELECT_STYLE, width: 64, fontSize: 11 }}
                />
                <span>×</span>
                <input
                  type="number"
                  min={288}
                  max={2880}
                  value={stageTiers[stageTier].height}
                  onChange={(e) => {
                    const height = Number(e.target.value) || stageTiers[stageTier].height;
                    setStageTiers((prev) => ({ ...prev, [stageTier]: { ...prev[stageTier], height } }));
                  }}
                  style={{ ...SELECT_STYLE, width: 64, fontSize: 11 }}
                />
                <button
                  type="button"
                  data-testid="mac-stage-tier-apply"
                  className="mac-secondary-button"
                  disabled={!hasTransport}
                  onClick={() => onStageFontScaleChange(stageTier, stageTiers, atlasPrimarySecondaryScaling)}
                  style={{ fontSize: 11, padding: '3px 8px', marginLeft: 'auto' }}
                >
                  同步
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 2 }}>
                <span style={{ color: 'var(--shell-panelMuted)', fontSize: 11 }}>组合串流带宽策略</span>
                <div
                  data-testid="mac-atlas-strategy-selector"
                  style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4 }}
                >
                  {ATLAS_BANDWIDTH_STRATEGY_OPTIONS.map((rule) => {
                    const active = atlasStrategy === rule.strategy;
                    return (
                      <button
                        key={rule.strategy}
                        type="button"
                        data-testid={`mac-atlas-strategy-${rule.strategy}`}
                        className="mac-secondary-button"
                        disabled={!hasTransport}
                        aria-pressed={active}
                        title={rule.description}
                        onClick={() => {
                          const saved = writeAtlasBandwidthStrategy(rule.strategy);
                          const spec = resolveAtlasBandwidthStrategySpec(saved);
                          setAtlasStrategy(saved);
                          setAtlasPrimarySecondaryScaling(spec.primarySecondaryScaling);
                          writeAtlasPrimarySecondaryScaling(spec.primarySecondaryScaling);
                          onStageFontScaleChange(stageTier, stageTiers, spec.primarySecondaryScaling, saved);
                        }}
                        style={{ fontSize: 10, padding: '3px 6px', ...toggleStyle(active) }}
                      >
                        {rule.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 8 }}>
        {(() => {
          const diag = formatAbrDiagnosisSummary(netStats);
          return (
            <div
              data-testid="mac-control-center-abr-diagnosis"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                padding: '6px 8px',
                borderRadius: 8,
                background: 'var(--shell-panelBg)',
                border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)',
                fontSize: 11,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ opacity: 0.78 }}>实测上限: {diag.ceilingText}</span>
                <span style={{ color: diag.attributionColor, fontWeight: 600 }}>{diag.attributionLabel}</span>
              </div>
              <div style={{ fontSize: 10, opacity: 0.82, lineHeight: 1.35 }}>
                {diag.diagnosisText}
              </div>
            </div>
          );
        })()}
        <div style={ROW_STYLE}>
          <span>4 层网络诊断</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              data-testid="mac-4layer-diag-run"
              className="mac-secondary-button"
              disabled={diagRunning}
              onClick={() => void handleRunSelfTest()}
              style={{ fontSize: 11, padding: '3px 9px' }}
            >
              {diagRunning ? '检测中...' : '运行诊断'}
            </button>
            <button
              type="button"
              data-testid="mac-4layer-diag-upload"
              className="mac-secondary-button"
              disabled={!diagReport || diagUploading}
              onClick={() => void handleUploadDiagnostics()}
              style={{ fontSize: 11, padding: '3px 9px' }}
            >
              {diagUploading ? '发送中...' : '发送到服务器'}
            </button>
          </div>
        </div>
        {diagUploadResult ? (
          <div
            data-testid="mac-4layer-diag-upload-status"
            style={{
              fontSize: 10,
              color: diagUploadResult.ok ? '#86efac' : '#fca5a5',
              lineHeight: 1.35,
            }}
          >
            {diagUploadResult.ok
              ? `已发送至服务器 (${diagUploadResult.id ?? 'ok'})`
              : `发送失败: ${diagUploadResult.error ?? '未知错误'}`}
          </div>
        ) : null}
        {diagReport ? (
          <div
            data-testid="mac-4layer-diag-layers"
            style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11, opacity: 0.94 }}
          >
            {diagReport.layers.map((layer) => (
              <div
                key={layer.layer}
                style={{
                  padding: '5px 7px',
                  borderRadius: 6,
                  background: 'var(--shell-panelBg)',
                  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                  <span>{layer.title}</span>
                  <span style={{ color: layer.status === 'pass' ? '#86efac' : layer.status === 'fail' ? '#fca5a5' : '#fbbf24' }}>
                    {layer.passedCount}/{layer.totalCount}
                  </span>
                </div>
                {layer.checks.map((check) => (
                  <div key={check.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10 }}>
                    <span style={{ color: check.ok ? '#86efac' : check.status === 'fail' ? '#fca5a5' : '#fbbf24', flexShrink: 0 }}>
                      {check.ok ? '✓' : check.status === 'fail' ? '✗' : '!'} {check.label}
                    </span>
                    <span style={{ opacity: 0.8, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {check.detail}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {!compact ? (
        <>
          {snapshot.activeTarget?.videoTarget.kind === 'app-window' ? (
            <label style={ROW_STYLE}>
              <span>窗口自动适配窗格大小</span>
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-remote-window-auto-resize-toggle"
                onClick={onToggleAutoResizeWindow}
                style={toggleStyle(autoResizeWindow)}
              >
                {autoResizeWindow ? '已开启' : '已关闭'}
              </button>
            </label>
          ) : null}

          <label style={ROW_STYLE}>
            <span>自动同步剪贴板（文字/图片）</span>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-remote-window-clipboard-toggle"
              onClick={onToggleClipboardSync}
              style={toggleStyle(autoSyncClipboard)}
            >
              {autoSyncClipboard ? '已开启' : '已关闭'}
            </button>
          </label>

          <label style={ROW_STYLE}>
            <span>连接后默认开启虚拟麦克风</span>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-auto-virtual-mic-toggle"
              onClick={onToggleAutoVirtualMic}
              style={toggleStyle(autoVirtualMic)}
            >
              {autoVirtualMic ? '已开启' : '已关闭'}
            </button>
          </label>

          <label style={ROW_STYLE}>
            <span>连接后默认播放远端声音</span>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-auto-remote-audio-toggle"
              onClick={onToggleAutoRemoteAudio}
              style={toggleStyle(autoRemoteAudio)}
            >
              {autoRemoteAudio ? '已开启' : '已关闭'}
            </button>
          </label>

          {onToggleHostPrivacyScreen ? (
            <label style={ROW_STYLE}>
              <span>主机隐私屏（串流时黑屏）</span>
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-host-privacy-screen-toggle"
                onClick={onToggleHostPrivacyScreen}
                style={toggleStyle(hostPrivacyScreen)}
              >
                {hostPrivacyScreen ? '已开启' : '已关闭'}
              </button>
            </label>
          ) : null}

          {onToggleHostMuteLocalAudio ? (
            <label style={ROW_STYLE}>
              <span>静音主机本地外放</span>
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-host-mute-local-audio-toggle"
                onClick={onToggleHostMuteLocalAudio}
                style={toggleStyle(hostMuteLocalAudio)}
              >
                {hostMuteLocalAudio ? '已开启' : '已关闭'}
              </button>
            </label>
          ) : null}
        </>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 8 }}>
        <button type="button" className="mac-secondary-button" onClick={onToggleDisplayMode}>
          {displayMode === 'fit' ? '窗口：适应' : '窗口：铺满'}
        </button>
        {onToggleAppScaleMode ? (
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-scale-mode-toggle"
            onClick={onToggleAppScaleMode}
          >
            {appScaleMode === 'actual' ? '缩放：原尺寸（不放大）' : '缩放：放大适应'}
          </button>
        ) : null}
        <button type="button" className="mac-secondary-button" onClick={onSyncClipboardNow}>
          立即同步剪贴板
        </button>
        {!compact && onSendKeyTap ? (
          <>
            <button type="button" className="mac-secondary-button" onClick={() => onSendKeyTap('v', { metaKey: true })}>Cmd+V</button>
            <button type="button" className="mac-secondary-button" onClick={() => onSendKeyTap('c', { metaKey: true })}>Cmd+C</button>
            <button type="button" className="mac-secondary-button" onClick={() => onSendKeyTap('4', { metaKey: true, shiftKey: true, code: 'Digit4' })}>Cmd+Shift+4 截屏</button>
            <button type="button" className="mac-secondary-button" onClick={() => onSendKeyTap('5', { metaKey: true, shiftKey: true, code: 'Digit5' })}>Cmd+Shift+5 录屏</button>
          </>
        ) : null}
        {!compact && hasTransport && onOpenFileTransfer ? (
          <button
            type="button"
            className="mac-secondary-button"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            onClick={onOpenFileTransfer}
          >
            <MinimalIcon name="file-transfer" size={13} /> 文件传输
          </button>
        ) : null}
        {!compact ? (
          <button type="button" className="mac-secondary-button" onClick={onRefreshTargets}>
            刷新目标
          </button>
        ) : null}
      </div>
    </div>
  );
}
