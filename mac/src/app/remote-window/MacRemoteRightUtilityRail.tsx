import { useEffect, useState } from 'react';
import { useWorkspaceUiShellMemory } from './useWorkspaceUiShellMemory';
import {
  applyWorkspaceUiShellEvent,
  enabledWorkspaceUiShellOperations,
  isFsmOpEnabled,
  REMOTE_WINDOW_QUALITY_PRESETS,
  type DiagnosticsUploadResult,
  type FourLayerDiagnosticsReport,
  type RemoteWindowQualityPreset,
  type RemoteWindowResolutionMode,
  type WorkspaceUiShellMemory,
} from '@zterm/shared';
import type {
  MacRemoteWindowCodecOption,
  MacRemoteWindowFpsOption,
  MacRemoteWindowRoutePolicy,
} from './MacRemoteWindowClient';
import {
  macDiagnosticsStore,
  runMacFourLayerDiagnostics,
  sendMacDiagnosticsToServer,
} from './MacNetworkDiagnostics';
import { MinimalIcon } from '../../components/MinimalIcon';

export interface MacRailAnchorRect {
  top: number;
  bottom: number;
  left: number;
}

export interface MacRemoteRightUtilityRailProps {
  cornerLayout?: boolean;
  micActive: boolean;
  appsMenuOpen?: boolean;
  selectedAppCount?: number;
  netStatsOpen: boolean;
  netStatsRttMs: number | null;
  qualityPreset: RemoteWindowQualityPreset;
  resolutionMode?: RemoteWindowResolutionMode;
  maxBitrateBps: number | null;
  maxFrameRateFps: number;
  routePolicy: MacRemoteWindowRoutePolicy;
  railAnchorRect: MacRailAnchorRect | null;
  onRailAnchorRectChange: (rect: MacRailAnchorRect | null) => void;
  onOpenFileTransfer: () => void;
  onToggleAppsMenu?: () => void;
  onStageRelayout?: () => void;
  onToggleMic: () => void;
  onToggleNetStats: () => void;
  onToggleControlCenter: () => void;
  onDismissOuterMenus: () => void;
  onUpdateVideoOptions: (options: {
    qualityPreset?: RemoteWindowQualityPreset;
    resolutionMode?: RemoteWindowResolutionMode;
    maxBitrateBps?: number | null;
    keyframeIntervalSec?: number | null;
    preferredCodec?: MacRemoteWindowCodecOption | null;
    maxFrameRateFps?: MacRemoteWindowFpsOption;
    routePolicy?: MacRemoteWindowRoutePolicy;
  }) => void;
  onSelectRoutePolicy: (policy: MacRemoteWindowRoutePolicy) => void;
}

export function MacRemoteRightUtilityRail({
  cornerLayout = false,
  micActive,
  appsMenuOpen = false,
  selectedAppCount = 0,
  netStatsOpen,
  netStatsRttMs,
  qualityPreset,
  resolutionMode = 'native',
  maxBitrateBps,
  maxFrameRateFps,
  routePolicy,
  railAnchorRect,
  onRailAnchorRectChange,
  onOpenFileTransfer,
  onToggleAppsMenu,
  onStageRelayout,
  onToggleMic,
  onToggleNetStats,
  onToggleControlCenter,
  onDismissOuterMenus,
  onUpdateVideoOptions,
  onSelectRoutePolicy,
}: MacRemoteRightUtilityRailProps) {
  const [railPanelMemory, setRailPanelMemory] = useWorkspaceUiShellMemory();
  const routeMenuOpen = railPanelMemory.activePanel === 'ROUTE_MENU';
  const qualityMenuOpen = railPanelMemory.activePanel === 'QUALITY_MENU';
  const linkTestOpen = railPanelMemory.activePanel === 'DIAGNOSTICS';
  const railShellOps = enabledWorkspaceUiShellOperations(railPanelMemory);
  const closeRailPanel = () => {
    if (!isFsmOpEnabled(railShellOps, 'closePanel')) return;
    setRailPanelMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
  };
  const toggleRailPanel = (panel: 'ROUTE_MENU' | 'QUALITY_MENU' | 'DIAGNOSTICS') => {
    if (!isFsmOpEnabled(railShellOps, 'togglePanel')) return;
    setRailPanelMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'TOGGLE_PANEL', panel }).memory);
  };
  const [relayoutFeedback, setRelayoutFeedback] = useState(false);
  const [linkTestRunning, setLinkTestRunning] = useState(false);
  const [linkTestReport, setLinkTestReport] = useState<FourLayerDiagnosticsReport | null>(
    () => macDiagnosticsStore.getFourLayerReport(),
  );
  const [linkTestUploading, setLinkTestUploading] = useState(false);
  const [linkTestUploadResult, setLinkTestUploadResult] = useState<DiagnosticsUploadResult | null>(null);

  const handleRunLinkTest = async () => {
    if (linkTestRunning) return;
    setLinkTestRunning(true);
    setLinkTestUploadResult(null);
    try {
      const report = await runMacFourLayerDiagnostics();
      setLinkTestReport(report);
    } finally {
      setLinkTestRunning(false);
    }
  };

  const handleUploadLinkTest = async () => {
    if (!linkTestReport || linkTestUploading) return;
    setLinkTestUploading(true);
    try {
      const result = await sendMacDiagnosticsToServer(linkTestReport);
      setLinkTestUploadResult(result);
    } finally {
      setLinkTestUploading(false);
    }
  };

  useEffect(() => {
    if (railPanelMemory.activePanel === 'NONE') return undefined;
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(
        '[data-testid="mac-rail-route-policy"],[data-testid="mac-rail-route-menu"],'
        + '[data-testid="mac-rail-quality-preset"],[data-testid="mac-rail-quality-menu"],'
        + '[data-testid="mac-rail-link-test"],[data-testid="mac-rail-link-test-panel"]',
      )) {
        return;
      }
      closeRailPanel();
    };
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
  }, [railPanelMemory.activePanel]);

  return (
    <aside
      data-testid="mac-remote-right-utility-rail"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        width: cornerLayout ? '100%' : 68,
        flexShrink: cornerLayout ? 1 : 0,
        borderLeft: cornerLayout ? 0 : '1px solid rgba(255,255,255,0.1)',
        background: cornerLayout ? 'transparent' : 'rgba(11, 15, 25, 0.92)',
        color: cornerLayout ? 'var(--shell-panelText)' : undefined,
        display: 'flex',
        flexDirection: cornerLayout ? 'row' : 'column',
        alignItems: cornerLayout ? 'flex-start' : 'center',
        flexWrap: cornerLayout ? 'wrap' : 'nowrap',
        padding: cornerLayout ? 0 : '10px 4px',
        gap: cornerLayout ? 6 : 8,
        overflowY: cornerLayout ? 'visible' : 'auto',
        userSelect: 'none',
      }}
    >
      {!cornerLayout ? <div style={{ fontSize: 10, color: '#64748b', fontWeight: 700, letterSpacing: 0.5 }}>文件</div> : null}
      {!cornerLayout ? <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-file-transfer"
        onClick={onOpenFileTransfer}
        title="统一文件传输窗口（上方远端 / 下方本地 / 双向断点续传）"
        style={{ width: 58, padding: '8px 2px', fontSize: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, borderRadius: 8 }}
      >
        <MinimalIcon name="file-transfer" size={16} />
        <span>文件传输</span>
      </button> : null}

      <div style={{ width: '80%', height: 1, background: 'rgba(255,255,255,0.1)', margin: '2px 0' }} />
      <div style={{ fontSize: 10, color: '#64748b', fontWeight: 700, letterSpacing: 0.5 }}>视图</div>
      {!cornerLayout && onToggleAppsMenu ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-rail-apps-mode"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
            closeRailPanel();
            onToggleAppsMenu();
          }}
          title="选择显示器或窗口"
          style={{
            width: 58,
            padding: '7px 2px',
            fontSize: 10,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 3,
            borderRadius: 8,
            background: appsMenuOpen || selectedAppCount > 0 ? 'rgba(56, 189, 248, 0.14)' : undefined,
            color: appsMenuOpen || selectedAppCount > 0 ? '#7dd3fc' : undefined,
            borderColor: appsMenuOpen || selectedAppCount > 0 ? 'rgba(56, 189, 248, 0.45)' : undefined,
          }}
        >
          <MinimalIcon name="display" size={15} />
          <span>{selectedAppCount >= 2 ? `拼图·${selectedAppCount}` : selectedAppCount === 1 ? '单应用' : '选择来源'}</span>
        </button>
      ) : null}
      {!cornerLayout && onStageRelayout ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-rail-stage-relayout"
          onClick={() => {
            onStageRelayout();
            setRelayoutFeedback(true);
            window.setTimeout(() => setRelayoutFeedback(false), 1500);
          }}
          title="一键按优先级与 10:12 比例重排远端桌面所有应用窗口"
          style={{
            width: 58,
            padding: '7px 2px',
            fontSize: 10,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 3,
            borderRadius: 8,
            background: relayoutFeedback ? 'rgba(34, 197, 94, 0.16)' : undefined,
            color: relayoutFeedback ? '#86efac' : undefined,
            borderColor: relayoutFeedback ? 'rgba(34, 197, 94, 0.45)' : undefined,
          }}
        >
          <span style={{ fontSize: 14, lineHeight: 1 }}>⊞</span>
          <span>{relayoutFeedback ? '已重排' : '一键重排'}</span>
        </button>
      ) : null}

      <div style={{ width: '80%', height: 1, background: 'rgba(255,255,255,0.1)', margin: '2px 0' }} />
      <div style={{ fontSize: 10, color: '#64748b', fontWeight: 700, letterSpacing: 0.5 }}>快捷区</div>
      {!cornerLayout ? <button
        type="button"
        className="mac-secondary-button"
        onClick={onToggleMic}
        title="语音虚拟麦克风"
        style={{
          width: 58,
          padding: '6px 2px',
          fontSize: 10,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 3,
          borderRadius: 8,
          background: micActive ? 'rgba(244, 63, 94, 0.08)' : undefined,
          color: micActive ? '#fda4af' : undefined,
          borderColor: micActive ? 'rgba(244, 63, 94, 0.42)' : undefined,
        }}
      >
        <MinimalIcon name="mic" size={15} />
        <span>{micActive ? '麦·开' : '语音麦'}</span>
      </button> : null}
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-net-stats"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
          closeRailPanel();
          onToggleNetStats();
        }}
        title="实时网络状态与通道切换"
        style={{
          width: 58,
          padding: '6px 2px',
          fontSize: 10,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 3,
          borderRadius: 8,
          background: netStatsOpen ? 'rgba(226, 232, 240, 0.09)' : undefined,
          color: netStatsOpen ? '#f1f5f9' : undefined,
          borderColor: netStatsOpen ? 'rgba(226, 232, 240, 0.34)' : undefined,
        }}
      >
        <MinimalIcon name="network" size={15} />
        <span>{netStatsRttMs != null ? `${netStatsRttMs}ms` : '网络'}</span>
      </button>
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-quality-preset"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
          onDismissOuterMenus();
          toggleRailPanel('QUALITY_MENU');
        }}
        title="画质模式（自适应 / 流畅优先 / 画质优先）与码率调节"
        style={{
          width: 58,
          padding: '6px 2px',
          fontSize: 10,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 3,
          borderRadius: 8,
          background: qualityMenuOpen ? 'rgba(226, 232, 240, 0.09)' : undefined,
          color: qualityMenuOpen ? '#f1f5f9' : undefined,
          borderColor: qualityMenuOpen ? 'rgba(226, 232, 240, 0.34)' : undefined,
        }}
      >
        <MinimalIcon name="display" size={15} />
        <span>{REMOTE_WINDOW_QUALITY_PRESETS[qualityPreset].label.slice(0, 4)}</span>
      </button>
      {qualityMenuOpen && railAnchorRect ? (
        <div
          data-testid="mac-rail-quality-menu"
          style={{
            position: 'fixed',
            right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
            top: Math.max(12, Math.min(railAnchorRect.top - 40, (typeof window !== 'undefined' ? window.innerHeight : 800) - 270)),
            width: 240,
            background: 'rgba(15, 23, 36, 0.98)',
            border: '1px solid rgba(255,255,255,0.16)',
            borderRadius: 10,
            padding: 10,
            zIndex: 1380,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
          }}
        >
          <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600 }}>画质模式</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {(Object.keys(REMOTE_WINDOW_QUALITY_PRESETS) as RemoteWindowQualityPreset[]).map((presetKey) => {
              const active = qualityPreset === presetKey;
              return (
                <button
                  key={presetKey}
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-rail-quality-option-${presetKey}`}
                  onClick={() => {
                    onUpdateVideoOptions({
                      qualityPreset: presetKey,
                      maxBitrateBps: null,
                      keyframeIntervalSec: null,
                      preferredCodec: null,
                      maxFrameRateFps: REMOTE_WINDOW_QUALITY_PRESETS[presetKey].targetFps as MacRemoteWindowFpsOption,
                    });
                  }}
                  style={{
                    fontSize: 11,
                    padding: '4px 8px',
                    borderRadius: 6,
                    background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                    color: active ? '#f1f5f9' : undefined,
                    borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                  }}
                >
                  {REMOTE_WINDOW_QUALITY_PRESETS[presetKey].label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>分辨率锁定</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {([
              ['native', '原生'],
              ['2160p', '4K'],
              ['1080p', '1080P'],
              ['720p', '720P'],
              ['half', '1/2'],
            ] as const).map(([mode, label]) => {
              const active = resolutionMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-rail-resolution-option-${mode}`}
                  onClick={() => onUpdateVideoOptions({ resolutionMode: mode })}
                  style={{
                    fontSize: 11,
                    padding: '3px 7px',
                    borderRadius: 6,
                    background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                    color: active ? '#f1f5f9' : undefined,
                    borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>码率上限</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {([
              [0, '预设'],
              [4_000_000, '4M'],
              [6_000_000, '6M'],
              [10_000_000, '10M'],
              [16_000_000, '16M'],
              [22_000_000, '22M'],
              [30_000_000, '30M'],
            ] as const).map(([bps, label]) => {
              const active = (maxBitrateBps ?? 0) === bps;
              return (
                <button
                  key={bps}
                  type="button"
                  className="mac-secondary-button"
                  onClick={() => onUpdateVideoOptions({ maxBitrateBps: bps > 0 ? bps : null })}
                  style={{
                    fontSize: 11,
                    padding: '3px 7px',
                    borderRadius: 6,
                    background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                    color: active ? '#f1f5f9' : undefined,
                    borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>帧率 (FPS)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {([15, 24, 30, 60] as const).map((fps) => {
              const active = maxFrameRateFps === fps;
              return (
                <button
                  key={fps}
                  type="button"
                  className="mac-secondary-button"
                  onClick={() => onUpdateVideoOptions({ maxFrameRateFps: fps })}
                  style={{
                    fontSize: 11,
                    padding: '3px 8px',
                    borderRadius: 6,
                    background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                    color: active ? '#f1f5f9' : undefined,
                    borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                  }}
                >
                  {fps} fps
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-route-policy"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
          onDismissOuterMenus();
          toggleRailPanel('ROUTE_MENU');
        }}
        title="快速切换网络模式（自动 / 仅直连 / 仅中继）"
        style={{
          width: 58,
          padding: '6px 2px',
          fontSize: 10,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 3,
          borderRadius: 8,
          background: routeMenuOpen || routePolicy !== 'auto' ? 'rgba(226, 232, 240, 0.09)' : undefined,
          color: routeMenuOpen || routePolicy !== 'auto' ? '#f1f5f9' : undefined,
          borderColor: routeMenuOpen || routePolicy !== 'auto' ? 'rgba(226, 232, 240, 0.34)' : undefined,
        }}
      >
        <MinimalIcon
          name={routePolicy === 'direct-only' ? 'bolt' : routePolicy === 'relay-only' ? 'relay' : 'globe'}
          size={15}
        />
        <span>
          {routePolicy === 'direct-only' ? '仅直连' : routePolicy === 'relay-only' ? '仅中继' : '自动'}
        </span>
      </button>
      {routeMenuOpen && railAnchorRect ? (
        <div
          data-testid="mac-rail-route-menu"
          style={{
            position: 'fixed',
            right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
            top: Math.max(12, Math.min(railAnchorRect.top, (typeof window !== 'undefined' ? window.innerHeight : 800) - 150)),
            width: 192,
            background: 'rgba(15, 23, 36, 0.98)',
            border: '1px solid rgba(255,255,255,0.16)',
            borderRadius: 10,
            padding: 8,
            zIndex: 1380,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
          }}
        >
          <div style={{ fontSize: 11, color: '#94a3b8', padding: '2px 4px', fontWeight: 600 }}>网络模式切换</div>
          {([
            ['auto', 'globe', '自动（直连优先）'],
            ['direct-only', 'bolt', '仅直连（LAN/Tailscale）'],
            ['relay-only', 'relay', '仅 Relay 中继'],
          ] as const).map(([policy, iconName, label]) => (
            <button
              key={policy}
              type="button"
              className="mac-secondary-button"
              data-testid={`mac-rail-route-option-${policy}`}
              onClick={() => {
                closeRailPanel();
                onSelectRoutePolicy(policy);
              }}
              style={{
                textAlign: 'left',
                fontSize: 11,
                padding: '6px 8px',
                borderRadius: 6,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: routePolicy === policy ? 'rgba(226, 232, 240, 0.09)' : undefined,
                color: routePolicy === policy ? '#f1f5f9' : undefined,
                borderColor: routePolicy === policy ? 'rgba(226, 232, 240, 0.34)' : undefined,
              }}
            >
              <MinimalIcon name={iconName} size={13} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      ) : null}
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-control-center"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
          closeRailPanel();
          onToggleControlCenter();
        }}
        title="画质与控制中心"
        style={{ width: 58, padding: '6px 2px', fontSize: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, borderRadius: 8 }}
      >
        <MinimalIcon name="settings" size={15} />
        <span>控制中心</span>
      </button>

      <div style={{ width: '80%', height: 1, background: 'rgba(255,255,255,0.1)', margin: '2px 0' }} />
      <div style={{ fontSize: 10, color: '#64748b', fontWeight: 700, letterSpacing: 0.5 }}>测试</div>
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-link-test"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
          onDismissOuterMenus();
          toggleRailPanel('DIAGNOSTICS');
        }}
        title="分层次链路测试（1. DNS → 2. 服务器连接 → 3. 网络通道 → 4. 上层逻辑）"
        style={{
          width: 58,
          padding: '6px 2px',
          fontSize: 10,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 3,
          borderRadius: 8,
          background: linkTestOpen ? 'rgba(56, 189, 248, 0.14)' : undefined,
          color: linkTestOpen ? '#7dd3fc' : undefined,
          borderColor: linkTestOpen ? 'rgba(56, 189, 248, 0.45)' : undefined,
        }}
      >
        <MinimalIcon name="network" size={15} />
        <span>链路测试</span>
      </button>
      {linkTestOpen && railAnchorRect ? (
        <div
          data-testid="mac-rail-link-test-panel"
          style={{
            position: 'fixed',
            right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
            top: Math.max(12, Math.min(railAnchorRect.top - 260, (typeof window !== 'undefined' ? window.innerHeight : 800) - 560)),
            width: 380,
            maxHeight: 540,
            overflowY: 'auto',
            background: 'rgba(15, 23, 36, 0.98)',
            border: '1px solid rgba(255,255,255,0.16)',
            borderRadius: 12,
            padding: 12,
            zIndex: 1390,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 16px 40px rgba(0,0,0,0.6)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12, color: '#f1f5f9' }}>分层次链路测试</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                data-testid="mac-rail-link-test-run"
                className="mac-secondary-button"
                disabled={linkTestRunning}
                onClick={() => void handleRunLinkTest()}
                style={{ fontSize: 11, padding: '3px 8px' }}
              >
                {linkTestRunning ? '测试中...' : '运行 4 层测试'}
              </button>
              <button
                type="button"
                data-testid="mac-rail-link-test-upload"
                className="mac-secondary-button"
                disabled={!linkTestReport || linkTestUploading}
                onClick={() => void handleUploadLinkTest()}
                style={{ fontSize: 11, padding: '3px 8px' }}
              >
                {linkTestUploading ? '发送中...' : '发送到服务器'}
              </button>
            </div>
          </div>
          <div style={{ fontSize: 10, color: '#94a3b8' }}>
            1. DNS 解析 → 2. 服务器连接 → 3. 网络通道 → 4. 上层逻辑
          </div>
          {linkTestUploadResult ? (
            <div
              data-testid="mac-rail-link-test-upload-status"
              style={{
                fontSize: 11,
                color: linkTestUploadResult.ok ? '#86efac' : '#fca5a5',
              }}
            >
              {linkTestUploadResult.ok
                ? `已发送到服务器（${linkTestUploadResult.id ?? 'ok'}）`
                : `发送失败：${linkTestUploadResult.error ?? '未知错误'}`}
            </div>
          ) : null}
          {linkTestReport ? (
            <div data-testid="mac-rail-link-test-layers" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {linkTestReport.topology ? (
                <div
                  data-testid="mac-rail-link-test-topology"
                  style={{
                    padding: '8px 9px',
                    borderRadius: 8,
                    background: 'rgba(14, 30, 52, 0.85)',
                    border: '1px solid rgba(56, 189, 248, 0.28)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 600, color: '#e2e8f0' }}>
                    <span>三方拓扑与多路状态</span>
                    <span style={{ fontSize: 10, color: '#94a3b8' }}>
                      {linkTestReport.topology.clientNode.publicIpv4 ? `出口 ${linkTestReport.topology.clientNode.publicIpv4}` : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, fontSize: 10 }}>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: 'rgba(56,189,248,0.16)', color: '#bae6fd', fontWeight: 600 }}>
                      {linkTestReport.topology.clientNode.label}
                    </span>
                    <span style={{ color: linkTestReport.topology.relayNode.reachable ? '#86efac' : '#fca5a5' }}>
                      ─{linkTestReport.topology.relayNode.reachable ? `${linkTestReport.topology.relayNode.rttMs ?? '--'}ms` : '不通'}→
                    </span>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: linkTestReport.topology.relayNode.reachable ? 'rgba(34,197,94,0.16)' : 'rgba(239,68,68,0.16)', color: linkTestReport.topology.relayNode.reachable ? '#bbf7d0' : '#fecaca', fontWeight: 600 }}>
                      Relay
                    </span>
                    <span style={{ color: linkTestReport.topology.daemonNode.relayOnline === true ? '#86efac' : linkTestReport.topology.daemonNode.relayOnline === false ? '#fca5a5' : '#94a3b8' }}>
                      ─{linkTestReport.topology.daemonNode.relayOnline === true ? '在线' : linkTestReport.topology.daemonNode.relayOnline === false ? '离线' : '未知'}→
                    </span>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: 'rgba(148,163,184,0.18)', color: '#f1f5f9', fontWeight: 600, maxWidth: 100, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {linkTestReport.topology.daemonNode.label}
                    </span>
                  </div>
                  <div style={{ fontSize: 10, color: '#cbd5e1', lineHeight: 1.45 }}>
                    {linkTestReport.topology.relationshipSummary}
                  </div>
                  {([
                    { seg: 'client-to-daemon', title: '本机 ↔ 目标 Daemon 通道' },
                    { seg: 'relay-to-daemon', title: 'Relay ↔ 目标 Daemon 状态' },
                    { seg: 'client-to-relay', title: '本机 ↔ Relay 服务器通道' },
                  ] as const).map(({ seg, title }) => {
                    const segLinks = linkTestReport.topology!.links.filter((l) => l.segment === seg);
                    if (segLinks.length === 0) return null;
                    return (
                      <div key={seg} style={{ display: 'flex', flexDirection: 'column', gap: 2, borderTop: '1px solid rgba(148,163,184,0.14)', paddingTop: 4 }}>
                        <div style={{ fontSize: 10, fontWeight: 600, color: '#94a3b8' }}>{title}</div>
                        {segLinks.map((lnk) => (
                          <div key={lnk.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10 }}>
                            <span style={{ color: lnk.reachable ? '#86efac' : '#fca5a5', flexShrink: 0 }}>
                              {lnk.reachable ? '通' : '不通'} · {lnk.label}
                              {lnk.active ? ' [当前]' : ''}
                            </span>
                            <span style={{ color: '#cbd5e1', textAlign: 'right', opacity: 0.9 }}>
                              {lnk.endpoint}{lnk.rttMs !== null ? ` · ${lnk.rttMs}ms` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              ) : null}
              {linkTestReport.layers.map((layer) => (
                <div
                  key={layer.layer}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.72)',
                    border: '1px solid rgba(148, 163, 184, 0.16)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 600 }}>
                    <span>{layer.title}</span>
                    <span style={{ color: layer.status === 'pass' ? '#86efac' : layer.status === 'fail' ? '#fca5a5' : '#fbbf24' }}>
                      {layer.passedCount}/{layer.totalCount}
                    </span>
                  </div>
                  {layer.checks.map((check) => (
                    <div key={check.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10 }}>
                      <span style={{ color: check.ok ? '#86efac' : check.status === 'fail' ? '#fca5a5' : '#fbbf24', flexShrink: 0 }}>
                        {check.ok ? '✓' : check.status === 'fail' ? '✗' : '!'} {check.label}
                      </span>
                      <span style={{ opacity: 0.85, textAlign: 'right', wordBreak: 'break-word' }}>
                        {check.detail}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 11, color: '#94a3b8', padding: '6px 0' }}>
              点击「运行 4 层测试」开始逐层排查当前链路。
            </div>
          )}
        </div>
      ) : null}
    </aside>
  );
}
