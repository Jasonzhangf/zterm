import { useEffect, useState, type ReactNode } from 'react';
import { useWorkspaceUiShellMemory } from './useWorkspaceUiShellMemory';
import {
  applyWorkspaceUiShellEvent,
  enabledWorkspaceUiShellOperations,
  isFsmOpEnabled,
  REMOTE_WINDOW_QUALITY_PRESETS,
  type DiagnosticsUploadResult,
  type FourLayerDiagnosticsReport,
  type RemoteWindowKeyboardMode,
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
import { computeRightRailPopoverFrame } from './mac-remote-window-stage-helpers';

export interface MacRailAnchorRect {
  top: number;
  bottom: number;
  left: number;
}

export interface MacRemoteRightUtilityRailProps {
  cornerLayout?: boolean;
  activeSourceLabel?: string;
  topLeftExtra?: ReactNode;
  bottomRightExtra?: ReactNode;
  micActive: boolean;
  keyboardMode?: RemoteWindowKeyboardMode;
  onToggleKeyboardMode?: () => void;
  appsMenuOpen?: boolean;
  selectedAppCount?: number;
  netStatsOpen: boolean;
  netStatsRttMs: number | null;
  qualityPreset: RemoteWindowQualityPreset;
  resolutionMode?: RemoteWindowResolutionMode;
  maxBitrateBps: number | null;
  maxFrameRateFps: number;
  gameMode?: boolean;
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
    gameMode?: boolean;
    routePolicy?: MacRemoteWindowRoutePolicy;
  }) => void;
  onSelectRoutePolicy: (policy: MacRemoteWindowRoutePolicy) => void;
}

export function MacRemoteRightUtilityRail({
  cornerLayout = false,
  activeSourceLabel,
  topLeftExtra,
  bottomRightExtra,
  micActive,
  keyboardMode = 'auto',
  onToggleKeyboardMode,
  appsMenuOpen = false,
  selectedAppCount = 0,
  netStatsOpen,
  netStatsRttMs,
  qualityPreset,
  resolutionMode = 'native',
  maxBitrateBps,
  maxFrameRateFps,
  gameMode = false,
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeRailPanel();
      }
    };
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDownOutside, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [railPanelMemory.activePanel]);

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
  const qualityMenuFrame = qualityMenuOpen && railAnchorRect
    ? computeRightRailPopoverFrame({
        anchorRect: railAnchorRect,
        preferredWidth: 248,
        estimatedHeight: 270,
        viewportWidth,
        viewportHeight,
      })
    : null;
  const routeMenuFrame = routeMenuOpen && railAnchorRect
    ? computeRightRailPopoverFrame({
        anchorRect: railAnchorRect,
        preferredWidth: 204,
        estimatedHeight: 150,
        viewportWidth,
        viewportHeight,
      })
    : null;
  const linkTestFrame = linkTestOpen && railAnchorRect
    ? computeRightRailPopoverFrame({
        anchorRect: railAnchorRect,
        preferredWidth: 380,
        estimatedHeight: 540,
        viewportWidth,
        viewportHeight,
      })
    : null;

  if (cornerLayout) {
    const sourceText =
      activeSourceLabel?.trim()
      || (selectedAppCount >= 2 ? `拼图·${selectedAppCount}` : selectedAppCount === 1 ? '单应用' : '目标');
    return (
      <aside
        className="mac-remote-right-rail"
        data-testid="mac-remote-right-utility-rail"
        onPointerDown={(e) => e.stopPropagation()}
        onWheelCapture={(e) => e.stopPropagation()}
        style={{
          position: 'static',
          width: 0,
          height: 0,
          padding: 0,
          border: 0,
          overflow: 'visible',
          background: 'var(--shell-panelSurface)',
          color: 'var(--shell-panelText)',
          userSelect: 'none',
        }}
      >
        {/* Top-Left Corner: Source Switcher (源切 / 目标) + inline multi-window chips */}
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--top-left"
          data-testid="mac-stream-corner-top-left"
          data-expand-direction="down"
          role="group"
          aria-label="源切"
        >
          {onToggleAppsMenu ? (
            <button
              type="button"
              className="mac-secondary-button mac-remote-stage-corner-entry"
              data-testid="mac-rail-apps-mode"
              aria-label="目标"
              aria-expanded={appsMenuOpen}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
                closeRailPanel();
                onToggleAppsMenu();
              }}
              title="快速切换远端服务器、显示器或应用窗口"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                maxWidth: 210,
                background: appsMenuOpen ? 'var(--shell-panelActive)' : undefined,
                color: appsMenuOpen ? 'var(--shell-panelActiveText)' : undefined,
              }}
            >
              <MinimalIcon name="display" size={13} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {sourceText}
              </span>
              <span aria-hidden="true" style={{ fontSize: 9, opacity: 0.75 }}>▾</span>
            </button>
          ) : null}
          {topLeftExtra}
        </div>

        {/* Bottom-Left Corner: Link, Quality, Route & 4-Layer Diagnostics (链路) */}
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--bottom-left"
          data-testid="mac-stream-corner-bottom-left"
          data-expand-direction="up"
          role="group"
          aria-label="链路"
        >
          <div className="mac-corner-micro-capsule">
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
              title="实时网络状态与网卡切换"
              style={{
                background: netStatsOpen ? 'var(--shell-panelActive)' : undefined,
                color: netStatsOpen ? 'var(--shell-panelActiveText)' : undefined,
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background:
                    netStatsRttMs == null
                      ? '#64748b'
                      : netStatsRttMs <= 45
                        ? '#22c55e'
                        : netStatsRttMs <= 120
                          ? '#f59e0b'
                          : '#ef4444',
                }}
              />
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
              title="画质模式与帧率调节"
              style={{
                background: qualityMenuOpen ? 'var(--shell-panelActive)' : undefined,
                color: qualityMenuOpen ? 'var(--shell-panelActiveText)' : undefined,
              }}
            >
              <span>{REMOTE_WINDOW_QUALITY_PRESETS[qualityPreset].label.slice(0, 4)}</span>
            </button>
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
              title="网络路由策略（自动 / 仅直连 / 仅中继）"
              style={{
                background: routeMenuOpen ? 'var(--shell-panelActive)' : undefined,
                color: routeMenuOpen ? 'var(--shell-panelActiveText)' : undefined,
              }}
            >
              <span>
                {routePolicy === 'direct-only' ? '仅直连' : routePolicy === 'relay-only' ? '仅中继' : '自动'}
              </span>
            </button>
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
              title="分层次四层链路诊断"
              style={{
                background: linkTestOpen ? 'var(--shell-panelActive)' : undefined,
                color: linkTestOpen ? 'var(--shell-panelActiveText)' : undefined,
              }}
            >
              <span>诊断</span>
            </button>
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
              title="画质、音频与高级控制中心"
            >
              <MinimalIcon name="settings" size={12} />
            </button>
          </div>
        </div>

        {/* Bottom-Right Corner: Input Mode, Voice Mic, Fast File Transfer & Relayout (输入与快传) */}
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--bottom-right"
          data-testid="mac-stream-corner-bottom-right"
          data-expand-direction="up"
          role="group"
          aria-label="输入与快传"
        >
          <div className="mac-corner-micro-capsule">
            {onToggleKeyboardMode ? (
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-keyboard-mode-toggle"
                onClick={onToggleKeyboardMode}
                title={keyboardMode === 'hardware' ? '当前：硬件键码直通（适配虚拟机）' : '当前：自动识别（普通应用支持输入法）'}
                style={{
                  background: keyboardMode === 'hardware' ? 'var(--shell-panelActive)' : undefined,
                  color: keyboardMode === 'hardware' ? 'var(--shell-panelActiveText)' : undefined,
                }}
              >
                <span>{keyboardMode === 'hardware' ? '键码:直通' : '键码:自动'}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="mac-secondary-button"
              aria-label="语音虚拟麦克风"
              aria-pressed={micActive}
              onClick={onToggleMic}
              title="语音虚拟麦克风"
              style={{
                background: micActive ? 'var(--shell-panelActive)' : undefined,
                color: micActive ? 'var(--shell-panelActiveText)' : undefined,
              }}
            >
              <MinimalIcon name="mic" size={12} />
              {micActive ? <span>开</span> : null}
            </button>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-rail-file-transfer"
              onClick={onOpenFileTransfer}
              title="统一双向文件快传与浏览"
            >
              <MinimalIcon name="file-transfer" size={12} />
              <span>快传</span>
            </button>
            {onStageRelayout ? (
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
                  background: relayoutFeedback ? 'var(--shell-panelActive)' : undefined,
                  color: relayoutFeedback ? 'var(--shell-panelActiveText)' : undefined,
                }}
              >
                <span>{relayoutFeedback ? '✓' : '⊞'}</span>
              </button>
            ) : null}
            {bottomRightExtra}
          </div>
        </div>

      {qualityMenuFrame ? (
        <div
          data-testid="mac-rail-quality-menu"
          style={{
            position: 'fixed',
            left: qualityMenuFrame.left,
            top: qualityMenuFrame.top,
            width: qualityMenuFrame.width,
            maxHeight: qualityMenuFrame.maxHeight,
            overflowY: 'auto',
            background: 'var(--shell-panelSurface)',
            color: 'var(--shell-panelText)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
            borderRadius: 10,
            padding: 10,
            zIndex: 1380,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 14px 36px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600 }}>画质模式</div>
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {REMOTE_WINDOW_QUALITY_PRESETS[presetKey].label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>分辨率锁定</div>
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>码率上限</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {([
              [0, '预设'],
              [4_000_000, '4M'],
              [6_000_000, '6M'],
              [10_000_000, '10M'],
              [16_000_000, '16M'],
              [22_000_000, '22M'],
              [30_000_000, '30M'],
              [45_000_000, '45M'],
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>帧率 (FPS)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {([15, 24, 30, 60, 90, 120] as const).map((fps) => {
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {fps} fps
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>游戏模式（高帧低延迟 + 蓝牙手柄）</div>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-game-mode-toggle"
            onClick={() => {
              const next = !gameMode;
              onUpdateVideoOptions({
                gameMode: next,
                maxFrameRateFps: next
                  ? 144
                  : REMOTE_WINDOW_QUALITY_PRESETS[qualityPreset].targetFps as MacRemoteWindowFpsOption,
              });
            }}
            style={{
              fontSize: 11,
              padding: '4px 8px',
              borderRadius: 6,
              background: gameMode ? 'var(--shell-panelActive)' : undefined,
              color: gameMode ? 'var(--shell-panelActiveText)' : undefined,
              borderColor: gameMode ? 'currentColor' : undefined,
            }}
          >
            {gameMode ? '已开启（自适应 ≤144Hz + 硬件键码 + 手柄）' : '开启游戏模式'}
          </button>
        </div>
      ) : null}

      {routeMenuFrame ? (
        <div
          data-testid="mac-rail-route-menu"
          style={{
            position: 'fixed',
            left: routeMenuFrame.left,
            top: routeMenuFrame.top,
            width: routeMenuFrame.width,
            maxHeight: routeMenuFrame.maxHeight,
            overflowY: 'auto',
            background: 'var(--shell-panelSurface)',
            color: 'var(--shell-panelText)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
            borderRadius: 10,
            padding: 8,
            zIndex: 1380,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            boxShadow: '0 14px 36px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '2px 4px', fontWeight: 600 }}>网络模式切换</div>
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
                background: routePolicy === policy ? 'var(--shell-panelActive)' : undefined,
                color: routePolicy === policy ? 'var(--shell-panelActiveText)' : undefined,
                borderColor: routePolicy === policy ? 'currentColor' : undefined,
              }}
            >
              <MinimalIcon name={iconName} size={13} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      ) : null}

      {linkTestFrame ? (
        <div
          data-testid="mac-rail-link-test-panel"
          style={{
            position: 'fixed',
            left: linkTestFrame.left,
            top: linkTestFrame.top,
            width: linkTestFrame.width,
            maxHeight: linkTestFrame.maxHeight,
            overflowY: 'auto',
            background: 'var(--shell-panelSurface)',
            color: 'var(--shell-panelText)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
            borderRadius: 12,
            padding: 12,
            zIndex: 1390,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 16px 40px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12, color: 'var(--shell-panelText)' }}>分层次链路测试</strong>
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
          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)' }}>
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
                    background: 'var(--shell-panelBg)',
                    border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 28%, transparent)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 600, color: 'var(--shell-panelText)' }}>
                    <span>三方拓扑与多路状态</span>
                    <span style={{ fontSize: 10, color: 'var(--shell-panelMuted)' }}>
                      {linkTestReport.topology.clientNode.publicIpv4 ? `出口 ${linkTestReport.topology.clientNode.publicIpv4}` : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, fontSize: 10 }}>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: 'var(--shell-panelActive)', color: 'var(--shell-panelActiveText)', fontWeight: 600 }}>
                      {linkTestReport.topology.clientNode.label}
                    </span>
                    <span style={{ color: linkTestReport.topology.relayNode.reachable ? '#16a34a' : '#dc2626', fontWeight: 600 }}>
                      ─{linkTestReport.topology.relayNode.reachable ? `${linkTestReport.topology.relayNode.rttMs ?? '--'}ms` : '不通'}→
                    </span>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: linkTestReport.topology.relayNode.reachable ? 'color-mix(in srgb, #16a34a 16%, transparent)' : 'color-mix(in srgb, #dc2626 16%, transparent)', color: linkTestReport.topology.relayNode.reachable ? '#15803d' : '#b91c1c', fontWeight: 600 }}>
                      Relay
                    </span>
                    <span style={{ color: linkTestReport.topology.daemonNode.relayOnline === true ? '#16a34a' : linkTestReport.topology.daemonNode.relayOnline === false ? '#dc2626' : 'var(--shell-panelMuted)', fontWeight: 600 }}>
                      ─{linkTestReport.topology.daemonNode.relayOnline === true ? '在线' : linkTestReport.topology.daemonNode.relayOnline === false ? '离线' : '未知'}→
                    </span>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: 'color-mix(in srgb, var(--shell-panelMuted) 18%, transparent)', color: 'var(--shell-panelText)', fontWeight: 600, maxWidth: 100, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {linkTestReport.topology.daemonNode.label}
                    </span>
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', lineHeight: 1.45 }}>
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
                      <div key={seg} style={{ display: 'flex', flexDirection: 'column', gap: 2, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 4 }}>
                        <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>{title}</div>
                        {segLinks.map((lnk) => (
                          <div key={lnk.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10 }}>
                            <span style={{ color: lnk.reachable ? '#16a34a' : '#dc2626', flexShrink: 0, fontWeight: 600 }}>
                              {lnk.reachable ? '通' : '不通'} · {lnk.label}
                              {lnk.active ? ' [当前]' : ''}
                            </span>
                            <span style={{ color: 'var(--shell-panelText)', textAlign: 'right', opacity: 0.85 }}>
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
                    background: 'var(--shell-panelBg)',
                    border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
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
            <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '6px 0' }}>
              点击「运行 4 层测试」开始逐层排查当前链路。
            </div>
          )}
        </div>
      ) : null}
      </aside>
    );
  }

  return (
    <aside
      className="mac-remote-right-rail"
      data-testid="mac-remote-right-utility-rail"
      onPointerDown={(e) => e.stopPropagation()}
      onWheelCapture={(e) => e.stopPropagation()}
      style={{
        width: cornerLayout ? '100%' : 68,
        flexShrink: cornerLayout ? 1 : 0,
        borderLeft: cornerLayout ? 0 : '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
        background: cornerLayout ? 'transparent' : 'var(--shell-panelSurface)',
        color: 'var(--shell-panelText)',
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
      {!cornerLayout ? (
        <>
          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', fontWeight: 700, letterSpacing: 0.5 }}>文件</div>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-file-transfer"
            onClick={onOpenFileTransfer}
            title="统一文件传输窗口（上方远端 / 下方本地 / 双向断点续传）"
            style={{ width: 58, padding: '8px 2px', fontSize: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, borderRadius: 8 }}
          >
            <MinimalIcon name="file-transfer" size={16} />
            <span>文件传输</span>
          </button>

          <div style={{ width: '80%', height: 1, background: 'color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', margin: '2px 0' }} />
          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', fontWeight: 700, letterSpacing: 0.5 }}>视图</div>
        </>
      ) : null}
      {!cornerLayout && onToggleAppsMenu ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-rail-apps-mode"
          aria-label="目标"
          aria-expanded={appsMenuOpen}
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
            background: appsMenuOpen || selectedAppCount > 0 ? 'var(--shell-panelActive)' : undefined,
            color: appsMenuOpen || selectedAppCount > 0 ? 'var(--shell-panelActiveText)' : undefined,
            borderColor: appsMenuOpen || selectedAppCount > 0 ? 'currentColor' : undefined,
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
            background: relayoutFeedback ? 'var(--shell-panelActive)' : undefined,
            color: relayoutFeedback ? 'var(--shell-panelActiveText)' : undefined,
            borderColor: relayoutFeedback ? 'currentColor' : undefined,
          }}
        >
          <span style={{ fontSize: 14, lineHeight: 1 }}>⊞</span>
          <span>{relayoutFeedback ? '已重排' : '一键重排'}</span>
        </button>
      ) : null}

      {!cornerLayout ? (
        <>
          <div style={{ width: '80%', height: 1, background: 'color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', margin: '2px 0' }} />
          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', fontWeight: 700, letterSpacing: 0.5 }}>快捷区</div>
        </>
      ) : null}
      {!cornerLayout ? <button
        type="button"
        className="mac-secondary-button"
        aria-label="语音虚拟麦克风"
        aria-pressed={micActive}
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
          background: micActive ? 'var(--shell-panelActive)' : undefined,
          color: micActive ? 'var(--shell-panelActiveText)' : undefined,
          borderColor: micActive ? 'currentColor' : undefined,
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
          background: netStatsOpen ? 'var(--shell-panelActive)' : undefined,
          color: netStatsOpen ? 'var(--shell-panelActiveText)' : undefined,
          borderColor: netStatsOpen ? 'currentColor' : undefined,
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
          background: qualityMenuOpen ? 'var(--shell-panelActive)' : undefined,
          color: qualityMenuOpen ? 'var(--shell-panelActiveText)' : undefined,
          borderColor: qualityMenuOpen ? 'currentColor' : undefined,
        }}
      >
        <MinimalIcon name="bolt" size={15} />
        <span>{REMOTE_WINDOW_QUALITY_PRESETS[qualityPreset].label.slice(0, 4)}</span>
      </button>
      {qualityMenuFrame ? (
        <div
          data-testid="mac-rail-quality-menu"
          style={{
            position: 'fixed',
            left: qualityMenuFrame.left,
            top: qualityMenuFrame.top,
            width: qualityMenuFrame.width,
            maxHeight: qualityMenuFrame.maxHeight,
            overflowY: 'auto',
            background: 'var(--shell-panelSurface)',
            color: 'var(--shell-panelText)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
            borderRadius: 10,
            padding: 10,
            zIndex: 1380,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 14px 36px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600 }}>画质模式</div>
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {REMOTE_WINDOW_QUALITY_PRESETS[presetKey].label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>分辨率锁定</div>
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>码率上限</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {([
              [0, '预设'],
              [4_000_000, '4M'],
              [6_000_000, '6M'],
              [10_000_000, '10M'],
              [16_000_000, '16M'],
              [22_000_000, '22M'],
              [30_000_000, '30M'],
              [45_000_000, '45M'],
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>帧率 (FPS)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {([15, 24, 30, 60, 90, 120] as const).map((fps) => {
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
                    background: active ? 'var(--shell-panelActive)' : undefined,
                    color: active ? 'var(--shell-panelActiveText)' : undefined,
                    borderColor: active ? 'currentColor' : undefined,
                  }}
                >
                  {fps} fps
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', fontWeight: 600, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 6 }}>游戏模式（高帧低延迟 + 蓝牙手柄）</div>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-game-mode-toggle"
            onClick={() => {
              const next = !gameMode;
              onUpdateVideoOptions({
                gameMode: next,
                maxFrameRateFps: next
                  ? 144
                  : REMOTE_WINDOW_QUALITY_PRESETS[qualityPreset].targetFps as MacRemoteWindowFpsOption,
              });
            }}
            style={{
              fontSize: 11,
              padding: '4px 8px',
              borderRadius: 6,
              background: gameMode ? 'var(--shell-panelActive)' : undefined,
              color: gameMode ? 'var(--shell-panelActiveText)' : undefined,
              borderColor: gameMode ? 'currentColor' : undefined,
            }}
          >
            {gameMode ? '已开启（自适应 ≤144Hz + 硬件键码 + 手柄）' : '开启游戏模式'}
          </button>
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
          background: routeMenuOpen || routePolicy !== 'auto' ? 'var(--shell-panelActive)' : undefined,
          color: routeMenuOpen || routePolicy !== 'auto' ? 'var(--shell-panelActiveText)' : undefined,
          borderColor: routeMenuOpen || routePolicy !== 'auto' ? 'currentColor' : undefined,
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
      {routeMenuFrame ? (
        <div
          data-testid="mac-rail-route-menu"
          style={{
            position: 'fixed',
            left: routeMenuFrame.left,
            top: routeMenuFrame.top,
            width: routeMenuFrame.width,
            maxHeight: routeMenuFrame.maxHeight,
            overflowY: 'auto',
            background: 'var(--shell-panelSurface)',
            color: 'var(--shell-panelText)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
            borderRadius: 10,
            padding: 8,
            zIndex: 1380,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            boxShadow: '0 14px 36px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '2px 4px', fontWeight: 600 }}>网络模式切换</div>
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
                background: routePolicy === policy ? 'var(--shell-panelActive)' : undefined,
                color: routePolicy === policy ? 'var(--shell-panelActiveText)' : undefined,
                borderColor: routePolicy === policy ? 'currentColor' : undefined,
              }}
            >
              <MinimalIcon name={iconName} size={13} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {onToggleKeyboardMode ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-keyboard-mode-toggle"
          onClick={onToggleKeyboardMode}
          title={keyboardMode === 'hardware' ? '当前：硬件键码直通（适配虚拟机）' : '当前：自动识别（虚拟机自动直通，普通应用支持输入法）'}
          style={{
            width: 58,
            padding: '6px 2px',
            fontSize: 10,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 3,
            borderRadius: 8,
            background: keyboardMode === 'hardware' ? 'var(--shell-panelActive)' : undefined,
            color: keyboardMode === 'hardware' ? 'var(--shell-panelActiveText)' : undefined,
            borderColor: keyboardMode === 'hardware' ? 'currentColor' : undefined,
          }}
        >
          <MinimalIcon name="keyboard" size={15} />
          <span>{keyboardMode === 'hardware' ? '键码:直通' : '键码:自动'}</span>
        </button>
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

      {!cornerLayout ? (
        <>
          <div style={{ width: '80%', height: 1, background: 'color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', margin: '2px 0' }} />
          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', fontWeight: 700, letterSpacing: 0.5 }}>测试</div>
        </>
      ) : null}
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
          background: linkTestOpen ? 'var(--shell-panelActive)' : undefined,
          color: linkTestOpen ? 'var(--shell-panelActiveText)' : undefined,
          borderColor: linkTestOpen ? 'currentColor' : undefined,
        }}
      >
        <MinimalIcon name="network" size={15} />
        <span>链路测试</span>
      </button>
      {linkTestFrame ? (
        <div
          data-testid="mac-rail-link-test-panel"
          style={{
            position: 'fixed',
            left: linkTestFrame.left,
            top: linkTestFrame.top,
            width: linkTestFrame.width,
            maxHeight: linkTestFrame.maxHeight,
            overflowY: 'auto',
            background: 'var(--shell-panelSurface)',
            color: 'var(--shell-panelText)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
            borderRadius: 12,
            padding: 12,
            zIndex: 1390,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 16px 40px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 12, color: 'var(--shell-panelText)' }}>分层次链路测试</strong>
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
          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)' }}>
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
                    background: 'var(--shell-panelBg)',
                    border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 28%, transparent)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 600, color: 'var(--shell-panelText)' }}>
                    <span>三方拓扑与多路状态</span>
                    <span style={{ fontSize: 10, color: 'var(--shell-panelMuted)' }}>
                      {linkTestReport.topology.clientNode.publicIpv4 ? `出口 ${linkTestReport.topology.clientNode.publicIpv4}` : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, fontSize: 10 }}>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: 'var(--shell-panelActive)', color: 'var(--shell-panelActiveText)', fontWeight: 600 }}>
                      {linkTestReport.topology.clientNode.label}
                    </span>
                    <span style={{ color: linkTestReport.topology.relayNode.reachable ? '#16a34a' : '#dc2626', fontWeight: 600 }}>
                      ─{linkTestReport.topology.relayNode.reachable ? `${linkTestReport.topology.relayNode.rttMs ?? '--'}ms` : '不通'}→
                    </span>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: linkTestReport.topology.relayNode.reachable ? 'color-mix(in srgb, #16a34a 16%, transparent)' : 'color-mix(in srgb, #dc2626 16%, transparent)', color: linkTestReport.topology.relayNode.reachable ? '#15803d' : '#b91c1c', fontWeight: 600 }}>
                      Relay
                    </span>
                    <span style={{ color: linkTestReport.topology.daemonNode.relayOnline === true ? '#16a34a' : linkTestReport.topology.daemonNode.relayOnline === false ? '#dc2626' : 'var(--shell-panelMuted)', fontWeight: 600 }}>
                      ─{linkTestReport.topology.daemonNode.relayOnline === true ? '在线' : linkTestReport.topology.daemonNode.relayOnline === false ? '离线' : '未知'}→
                    </span>
                    <span style={{ padding: '2px 6px', borderRadius: 6, background: 'color-mix(in srgb, var(--shell-panelMuted) 18%, transparent)', color: 'var(--shell-panelText)', fontWeight: 600, maxWidth: 100, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {linkTestReport.topology.daemonNode.label}
                    </span>
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', lineHeight: 1.45 }}>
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
                      <div key={seg} style={{ display: 'flex', flexDirection: 'column', gap: 2, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingTop: 4 }}>
                        <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>{title}</div>
                        {segLinks.map((lnk) => (
                          <div key={lnk.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10 }}>
                            <span style={{ color: lnk.reachable ? '#16a34a' : '#dc2626', flexShrink: 0, fontWeight: 600 }}>
                              {lnk.reachable ? '通' : '不通'} · {lnk.label}
                              {lnk.active ? ' [当前]' : ''}
                            </span>
                            <span style={{ color: 'var(--shell-panelText)', textAlign: 'right', opacity: 0.85 }}>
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
                    background: 'var(--shell-panelBg)',
                    border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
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
            <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', padding: '6px 0' }}>
              点击「运行 4 层测试」开始逐层排查当前链路。
            </div>
          )}
        </div>
      ) : null}
    </aside>
  );
}
