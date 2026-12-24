// @policy-table
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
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
import {
  DEFAULT_MAC_RAIL_STATUS_TONE_POLICY,
  DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY,
  MAC_RAIL_ACTION_ROUTE_CHIPS,
  MAC_RAIL_ACTION_ROUTE_TABLE,
  MAC_RAIL_BITRATE_OPTIONS,
  MAC_RAIL_FPS_OPTIONS,
  MAC_RAIL_RESOLUTION_OPTIONS,
  MAC_RAIL_ROUTE_META_TABLE,
  MAC_RAIL_SOURCE_LABEL_CHIPS,
  MAC_RAIL_SOURCE_LABEL_TABLE,
  MAC_RAIL_STATUS_TONE_CHIPS,
  MAC_RAIL_TOPOLOGY_SEGMENTS,
  MAC_RAIL_VIDEO_OPTION_CHIPS,
  resolveRailDiagToneColor,
  type MacRailActionId,
} from '../../operators/mac-remote-rail-chips';

export interface MacRailAnchorRect {
  top: number;
  bottom: number;
  left: number;
}

export interface MacRemoteRightUtilityRailProps {
  cornerLayout?: boolean;
  dockBottomBar?: boolean;
  bottomDockCenter?: ReactNode;
  hideTargetButton?: boolean;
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
  onOpenTransferHub?: () => void;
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

function activeHighlight(active: boolean) {
  return {
    background: active ? 'var(--shell-panelActive)' : undefined,
    color: active ? 'var(--shell-panelActiveText)' : undefined,
  };
}

function activeOptionHighlight(active: boolean) {
  return {
    ...activeHighlight(active),
    borderColor: active ? 'currentColor' : undefined,
  };
}

const POPOVER_SURFACE_BASE = {
  position: 'fixed' as const,
  overflowY: 'auto' as const,
  background: 'var(--shell-panelSurface)',
  color: 'var(--shell-panelText)',
  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
  display: 'flex' as const,
  flexDirection: 'column' as const,
};

const SIDEBAR_DIVIDER_STYLE = {
  width: '80%',
  height: 1,
  background: 'color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
  margin: '2px 0',
};

const SIDEBAR_SECTION_LABEL_STYLE = {
  fontSize: 10,
  color: 'var(--shell-panelMuted)',
  fontWeight: 700,
  letterSpacing: 0.5,
};

const SIDEBAR_BTN_STYLE = {
  width: 58,
  padding: '6px 2px',
  fontSize: 10,
  display: 'flex' as const,
  flexDirection: 'column' as const,
  alignItems: 'center' as const,
  gap: 3,
  borderRadius: 8,
};

const MENU_SECTION_HEADING_STYLE = {
  fontSize: 12,
  color: 'var(--shell-panelMuted)',
  fontWeight: 600,
  borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
  paddingTop: 6,
};

interface RailPopoversProps {
  qualityMenuFrame: ReturnType<typeof computeRightRailPopoverFrame> | null;
  routeMenuFrame: ReturnType<typeof computeRightRailPopoverFrame> | null;
  linkTestFrame: ReturnType<typeof computeRightRailPopoverFrame> | null;
  qualityPreset: RemoteWindowQualityPreset;
  resolutionMode: RemoteWindowResolutionMode;
  maxBitrateBps: number | null;
  maxFrameRateFps: number;
  gameMode: boolean;
  routePolicy: MacRemoteWindowRoutePolicy;
  linkTestRunning: boolean;
  linkTestReport: FourLayerDiagnosticsReport | null;
  linkTestUploading: boolean;
  linkTestUploadResult: DiagnosticsUploadResult | null;
  onCloseRailPanel: () => void;
  onUpdateVideoOptions: MacRemoteRightUtilityRailProps['onUpdateVideoOptions'];
  onSelectRoutePolicy: (policy: MacRemoteWindowRoutePolicy) => void;
  onRunLinkTest: () => void;
  onUploadLinkTest: () => void;
}

function RailPopovers({
  qualityMenuFrame,
  routeMenuFrame,
  linkTestFrame,
  qualityPreset,
  resolutionMode,
  maxBitrateBps,
  maxFrameRateFps,
  gameMode,
  routePolicy,
  linkTestRunning,
  linkTestReport,
  linkTestUploading,
  linkTestUploadResult,
  onCloseRailPanel,
  onUpdateVideoOptions,
  onSelectRoutePolicy,
  onRunLinkTest,
  onUploadLinkTest,
}: RailPopoversProps) {
  const applyVideoInput = (input: Parameters<typeof MAC_RAIL_VIDEO_OPTION_CHIPS.run>[1]) => {
    onUpdateVideoOptions(MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, input));
  };

  return (
    <>
      {qualityMenuFrame ? (
        <div
          data-mac-stage-popover-root="true"
          data-testid="mac-rail-quality-menu"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            ...POPOVER_SURFACE_BASE,
            left: qualityMenuFrame.left,
            top: qualityMenuFrame.top,
            width: qualityMenuFrame.width,
            maxHeight: qualityMenuFrame.maxHeight,
            borderRadius: 10,
            padding: 10,
            zIndex: 1380,
            gap: 8,
            boxShadow: '0 14px 36px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)', fontWeight: 600 }}>画质模式</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {(Object.keys(REMOTE_WINDOW_QUALITY_PRESETS) as RemoteWindowQualityPreset[]).map((presetKey) => (
              <button
                key={presetKey}
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-rail-quality-option-${presetKey}`}
                onClick={() => applyVideoInput({ kind: 'quality-preset', presetKey })}
                style={{ fontSize: 12, padding: '5px 9px', borderRadius: 6, ...activeOptionHighlight(qualityPreset === presetKey) }}
              >
                {REMOTE_WINDOW_QUALITY_PRESETS[presetKey].label}
              </button>
            ))}
          </div>
          <div style={MENU_SECTION_HEADING_STYLE}>分辨率锁定</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {MAC_RAIL_RESOLUTION_OPTIONS.map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-rail-resolution-option-${mode}`}
                onClick={() => applyVideoInput({ kind: 'resolution-mode', resolutionMode: mode })}
                style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, ...activeOptionHighlight(resolutionMode === mode) }}
              >
                {label}
              </button>
            ))}
          </div>
          <div style={MENU_SECTION_HEADING_STYLE}>码率上限</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {MAC_RAIL_BITRATE_OPTIONS.map(([bps, label]) => (
              <button
                key={bps}
                type="button"
                className="mac-secondary-button"
                onClick={() => applyVideoInput({ kind: 'bitrate-cap', bps })}
                style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, ...activeOptionHighlight((maxBitrateBps ?? 0) === bps) }}
              >
                {label}
              </button>
            ))}
          </div>
          <div style={MENU_SECTION_HEADING_STYLE}>帧率 (FPS)</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {MAC_RAIL_FPS_OPTIONS.map((fps) => (
              <button
                key={fps}
                type="button"
                className="mac-secondary-button"
                onClick={() => applyVideoInput({ kind: 'frame-rate', fps })}
                style={{ fontSize: 12, padding: '4px 9px', borderRadius: 6, ...activeOptionHighlight(maxFrameRateFps === fps) }}
              >
                {fps} fps
              </button>
            ))}
          </div>
          <div style={MENU_SECTION_HEADING_STYLE}>游戏模式（高帧低延迟 + 蓝牙手柄）</div>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-game-mode-toggle"
            onClick={() => applyVideoInput({ kind: 'toggle-game-mode', currentGameMode: gameMode, qualityPreset })}
            style={{ fontSize: 12, padding: '5px 9px', borderRadius: 6, ...activeOptionHighlight(gameMode) }}
          >
            {gameMode ? '已开启（自适应 ≤144Hz + 硬件键码 + 手柄）' : '开启游戏模式'}
          </button>
        </div>
      ) : null}

      {routeMenuFrame ? (
        <div
          data-mac-stage-popover-root="true"
          data-testid="mac-rail-route-menu"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            ...POPOVER_SURFACE_BASE,
            left: routeMenuFrame.left,
            top: routeMenuFrame.top,
            width: routeMenuFrame.width,
            maxHeight: routeMenuFrame.maxHeight,
            borderRadius: 10,
            padding: 8,
            zIndex: 1380,
            gap: 4,
            boxShadow: '0 14px 36px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)', padding: '2px 4px', fontWeight: 600 }}>网络模式切换</div>
          {MAC_RAIL_ROUTE_META_TABLE.map((meta) => (
            <button
              key={meta.policy}
              type="button"
              className="mac-secondary-button"
              data-testid={`mac-rail-route-option-${meta.policy}`}
              onClick={() => {
                onCloseRailPanel();
                onSelectRoutePolicy(meta.policy);
              }}
              style={{
                textAlign: 'left',
                fontSize: 12,
                padding: '7px 10px',
                borderRadius: 6,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                ...activeOptionHighlight(routePolicy === meta.policy),
              }}
            >
              <MinimalIcon name={meta.iconName} size={14} />
              <span>{meta.menuLabel}</span>
            </button>
          ))}
        </div>
      ) : null}

      {linkTestFrame ? (
        <div
          data-mac-stage-popover-root="true"
          data-testid="mac-rail-link-test-panel"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            ...POPOVER_SURFACE_BASE,
            left: linkTestFrame.left,
            top: linkTestFrame.top,
            width: linkTestFrame.width,
            maxHeight: linkTestFrame.maxHeight,
            borderRadius: 12,
            padding: 12,
            zIndex: 1390,
            gap: 8,
            boxShadow: '0 16px 40px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 13, color: 'var(--shell-panelText)' }}>分层次链路测试</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                data-testid="mac-rail-link-test-run"
                className="mac-secondary-button"
                disabled={linkTestRunning}
                onClick={onRunLinkTest}
                style={{ fontSize: 12, padding: '4px 10px' }}
              >
                {linkTestRunning ? '测试中...' : '运行 4 层测试'}
              </button>
              <button
                type="button"
                data-testid="mac-rail-link-test-upload"
                className="mac-secondary-button"
                disabled={!linkTestReport || linkTestUploading}
                onClick={onUploadLinkTest}
                style={{ fontSize: 12, padding: '4px 10px' }}
              >
                {linkTestUploading ? '发送中...' : '发送到服务器'}
              </button>
            </div>
          </div>
          <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>
            1. DNS 解析 → 2. 服务器连接 → 3. 网络通道 → 4. 上层逻辑
          </div>
          {linkTestUploadResult ? (
            <div
              data-testid="mac-rail-link-test-upload-status"
              style={{ fontSize: 11, color: linkTestUploadResult.ok ? '#86efac' : '#fca5a5' }}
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
                  {MAC_RAIL_TOPOLOGY_SEGMENTS.map(({ seg, title }) => {
const segLinks = linkTestReport.topology!.links.filter((l) => l.segment === seg);
return (segLinks.length === 0) ? (() => { return null; })() : (() => {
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
})();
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
                    <span style={{ color: resolveRailDiagToneColor(layer.status) }}>
                      {layer.passedCount}/{layer.totalCount}
                    </span>
                  </div>
                  {layer.checks.map((check) => (
                    <div key={check.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10 }}>
                      <span style={{ color: resolveRailDiagToneColor(check.ok ? 'pass' : check.status), flexShrink: 0 }}>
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
    </>
  );
}

export function MacRemoteRightUtilityRail({
  cornerLayout = false,
  dockBottomBar = false,
  bottomDockCenter,
  hideTargetButton = false,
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
  onOpenTransferHub,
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
return (!isFsmOpEnabled(railShellOps, 'closePanel')) ? (() => { return; })() : (() => {
setRailPanelMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
})();
};
const toggleRailPanel = (panel: 'ROUTE_MENU' | 'QUALITY_MENU' | 'DIAGNOSTICS') => {
return (!isFsmOpEnabled(railShellOps, 'togglePanel')) ? (() => { return; })() : (() => {
setRailPanelMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'TOGGLE_PANEL', panel }).memory);
})();
};
const [relayoutFeedback, setRelayoutFeedback] = useState(false);
const [linkTestRunning, setLinkTestRunning] = useState(false);
const [linkTestReport, setLinkTestReport] = useState<FourLayerDiagnosticsReport | null>(
    () => macDiagnosticsStore.getFourLayerReport(),
  );
const [linkTestUploading, setLinkTestUploading] = useState(false);
const [linkTestUploadResult, setLinkTestUploadResult] = useState<DiagnosticsUploadResult | null>(null);
const dispatchRailAction = (actionId: MacRailActionId, event?: MouseEvent<HTMLButtonElement>) => {
    const plan = MAC_RAIL_ACTION_ROUTE_CHIPS.run(MAC_RAIL_ACTION_ROUTE_TABLE, {
      actionId,
      hasAnchorRect: Boolean(event?.currentTarget),
    });
    ((plan.shouldUpdateAnchor && event?.currentTarget) ? (() => {
      const rect = event.currentTarget.getBoundingClientRect();
      onRailAnchorRectChange({ top: rect.top, bottom: rect.bottom, left: rect.left });
    })() : undefined);
    ((plan.shouldCloseRailPanel) ? (() => { closeRailPanel(); })() : undefined);
    ((plan.shouldDismissOuterMenus) ? (() => { onDismissOuterMenus(); })() : undefined);
    ((plan.togglePanel) ? (() => { toggleRailPanel(plan.togglePanel); })() : undefined);
    __policyT1: __policySw1: {
const __policyDisc1 = (plan.actionId);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('apps');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
onToggleAppsMenu?.();
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('net-stats');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
onToggleNetStats();
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('control-center');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
onToggleControlCenter();
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('file-transfer');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
onOpenFileTransfer();
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('transfer-hub');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
((onOpenTransferHub) ? (() => {
          onOpenTransferHub();
        })() : (() => {
          onOpenFileTransfer();
        })());
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('keyboard-mode');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
onToggleKeyboardMode?.();
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('mic');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
onToggleMic();
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('relayout');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
onStageRelayout?.();
setRelayoutFeedback(true);
window.setTimeout(() => setRelayoutFeedback(false), 1500);
break __policyT1;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('quality');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('route');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('diagnostics');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
break __policyT1;
}
}
  };
const handleRunLinkTest = async () => {
return (linkTestRunning) ? (() => { return; })() : (async () => {
setLinkTestRunning(true);
setLinkTestUploadResult(null);
try {
      const report = await runMacFourLayerDiagnostics();
      setLinkTestReport(report);
    } finally {
      setLinkTestRunning(false);
    }
})();
};
const handleUploadLinkTest = async () => {
return (!linkTestReport || linkTestUploading) ? (() => { return; })() : (async () => {
setLinkTestUploading(true);
try {
      const result = await sendMacDiagnosticsToServer(linkTestReport);
      setLinkTestUploadResult(result);
    } finally {
      setLinkTestUploading(false);
    }
})();
};
useEffect(() => {
return (railPanelMemory.activePanel === 'NONE') ? (() => { return undefined; })() : (() => {
const onPointerDownOutside = (event: PointerEvent) => {
const target = event.target as HTMLElement | null;
return (target?.closest?.('[data-mac-stage-popover-root="true"]')) ? (() => {
        return;
      })() : (() => {
closeRailPanel();
})();
};
const onKeyDown = (event: KeyboardEvent) => {
      ((event.key === 'Escape') ? (() => { closeRailPanel(); })() : undefined);
    };
window.addEventListener('pointerdown', onPointerDownOutside, true);
window.addEventListener('keydown', onKeyDown, true);
return () => {
      window.removeEventListener('pointerdown', onPointerDownOutside, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
})();
}, [railPanelMemory.activePanel]);
const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
const buildFrame = (open: boolean, preferredWidth: number, estimatedHeight: number) =>
    open && railAnchorRect
      ? computeRightRailPopoverFrame({ anchorRect: railAnchorRect, preferredWidth, estimatedHeight, viewportWidth, viewportHeight })
      : null;
const layoutMode = cornerLayout ? 'corner' : 'sidebar';
const sourceProjection = MAC_RAIL_SOURCE_LABEL_CHIPS.run(MAC_RAIL_SOURCE_LABEL_TABLE, {
    layout: layoutMode,
    activeSourceLabel,
    selectedAppCount,
    appsMenuOpen,
  });
const statusProjection = MAC_RAIL_STATUS_TONE_CHIPS.run(DEFAULT_MAC_RAIL_STATUS_TONE_POLICY, {
    netStatsRttMs,
    routePolicy,
    routeMenuOpen,
    keyboardMode,
    layout: layoutMode,
  });
const qualityLabel = REMOTE_WINDOW_QUALITY_PRESETS[qualityPreset].label.slice(0, 4);
const popovers = (
    <RailPopovers
      qualityMenuFrame={buildFrame(qualityMenuOpen, 268, 290)}
      routeMenuFrame={buildFrame(routeMenuOpen, 224, 170)}
      linkTestFrame={buildFrame(linkTestOpen, 400, 560)}
      qualityPreset={qualityPreset}
      resolutionMode={resolutionMode}
      maxBitrateBps={maxBitrateBps}
      maxFrameRateFps={maxFrameRateFps}
      gameMode={gameMode}
      routePolicy={routePolicy}
      linkTestRunning={linkTestRunning}
      linkTestReport={linkTestReport}
      linkTestUploading={linkTestUploading}
      linkTestUploadResult={linkTestUploadResult}
      onCloseRailPanel={closeRailPanel}
      onUpdateVideoOptions={onUpdateVideoOptions}
      onSelectRoutePolicy={onSelectRoutePolicy}
      onRunLinkTest={() => void handleRunLinkTest()}
      onUploadLinkTest={() => void handleUploadLinkTest()}
    />
  );
return (cornerLayout) ? (() => {
    const bottomLeftCorner = (
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--bottom-left"
          data-testid="mac-stream-corner-bottom-left"
          data-expand-direction="up"
          role="group"
          aria-label="链路"
          style={dockBottomBar ? { position: 'static', maxWidth: 'none' } : undefined}
        >
          <div className="mac-corner-micro-capsule">
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-rail-net-stats"
              onClick={(e) => dispatchRailAction('net-stats', e)}
              title="实时网络状态与网卡切换"
              style={activeHighlight(netStatsOpen)}
            >
              <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 999, background: statusProjection.rttColor }} />
              <span>{statusProjection.rttLabel}</span>
            </button>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-rail-route-policy"
              onClick={(e) => dispatchRailAction('route', e)}
              title="网络路由策略（自动 / 仅直连 / 仅中继）"
              style={activeHighlight(routeMenuOpen)}
            >
              <span>{statusProjection.routeShortLabel}</span>
            </button>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-rail-link-test"
              onClick={(e) => dispatchRailAction('diagnostics', e)}
              title="分层次四层链路诊断"
              style={activeHighlight(linkTestOpen)}
            >
              <span>4 层诊断</span>
            </button>
          </div>
        </div>
    );
    const bottomRightCorner = (
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--bottom-right"
          data-testid="mac-stream-corner-bottom-right"
          data-expand-direction="up"
          role="group"
          aria-label="输入与中转站"
          style={dockBottomBar ? { position: 'static', maxWidth: 'none' } : undefined}
        >
          <div className="mac-corner-micro-capsule">
            {onToggleKeyboardMode ? (
              <button
                type="button"
                className="mac-secondary-button"
                data-testid="mac-keyboard-mode-toggle"
                onClick={() => dispatchRailAction('keyboard-mode')}
                title={statusProjection.keyboardTitle}
                style={activeHighlight(statusProjection.keyboardActive)}
              >
                <span>{statusProjection.keyboardLabel}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="mac-secondary-button"
              aria-label="语音虚拟麦克风"
              aria-pressed={micActive}
              onClick={() => dispatchRailAction('mic')}
              title="语音虚拟麦克风"
              style={activeHighlight(micActive)}
            >
              <MinimalIcon name="mic" size={14} />
              {micActive ? <span>开</span> : null}
            </button>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-rail-transfer-hub"
              onClick={() => dispatchRailAction('transfer-hub')}
              title="打开中转站（全局剪贴板 / 图片 / 中转文件）"
            >
              <MinimalIcon name="file-transfer" size={14} />
              <span>中转站</span>
            </button>
            {bottomRightExtra}
          </div>
        </div>
    );
    return (
      <aside
        className="mac-remote-right-rail"
        data-mac-stage-popover-root="true"
        data-testid="mac-remote-right-utility-rail"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onWheelCapture={(e) => e.stopPropagation()}
        style={dockBottomBar ? {
          position: 'static',
          width: '100%',
          height: 'auto',
          flexShrink: 0,
          padding: 0,
          border: 0,
          overflow: 'visible',
          background: 'var(--shell-panelSurface)',
          color: 'var(--shell-panelText)',
          userSelect: 'none',
        } : {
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
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--top-left"
          data-testid="mac-stream-corner-top-left"
          data-expand-direction="down"
          role="group"
          aria-label="源切"
        >
          {onToggleAppsMenu && !hideTargetButton ? (
            <button
              type="button"
              className="mac-secondary-button mac-remote-stage-corner-entry"
              data-testid="mac-rail-apps-mode"
              aria-label="目标"
              aria-expanded={appsMenuOpen}
              onClick={(e) => dispatchRailAction('apps', e)}
              title="快速切换远端服务器、显示器或应用窗口"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: 240, ...activeHighlight(sourceProjection.active) }}
            >
              <MinimalIcon name="display" size={15} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {sourceProjection.text}
              </span>
              <span aria-hidden="true" style={{ fontSize: 11, opacity: 0.75 }}>▾</span>
            </button>
          ) : null}
          {topLeftExtra}
        </div>

        {dockBottomBar ? (
          <div
            className="mac-floating-stage-dock"
            data-testid="mac-floating-stage-dock"
            style={{
              position: 'relative',
              zIndex: 30,
              width: '100%',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '6px 10px',
              background: 'var(--shell-panelSurface)',
              borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)',
              boxSizing: 'border-box',
            }}
          >
            {bottomLeftCorner}
            {bottomDockCenter}
            {bottomRightCorner}
          </div>
        ) : (
          <>
            {bottomLeftCorner}
            {bottomRightCorner}
          </>
        )}

        {popovers}
      </aside>
    );
  })() : (() => {
return (
    <aside
      className="mac-remote-right-rail"
      data-mac-stage-popover-root="true"
      data-testid="mac-remote-right-utility-rail"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onWheelCapture={(e) => e.stopPropagation()}
      style={{
        width: 68,
        flexShrink: 0,
        borderLeft: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
        background: 'var(--shell-panelSurface)',
        color: 'var(--shell-panelText)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        flexWrap: 'nowrap',
        padding: '10px 4px',
        gap: 8,
        overflowY: 'auto',
        userSelect: 'none',
      }}
    >
      <div style={SIDEBAR_SECTION_LABEL_STYLE}>文件</div>
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-file-transfer"
        onClick={() => dispatchRailAction('file-transfer')}
        title="统一文件传输窗口（上方远端 / 下方本地 / 双向断点续传）"
        style={{ ...SIDEBAR_BTN_STYLE, padding: '8px 2px', gap: 4 }}
      >
        <MinimalIcon name="file-transfer" size={16} />
        <span>文件传输</span>
      </button>

      <div style={SIDEBAR_DIVIDER_STYLE} />
      <div style={SIDEBAR_SECTION_LABEL_STYLE}>视图</div>
      {onToggleAppsMenu ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-rail-apps-mode"
          aria-label="目标"
          aria-expanded={appsMenuOpen}
          onClick={(e) => dispatchRailAction('apps', e)}
          title="选择显示器或窗口"
          style={{ ...SIDEBAR_BTN_STYLE, padding: '7px 2px', ...activeOptionHighlight(sourceProjection.active) }}
        >
          <MinimalIcon name="display" size={15} />
          <span>{sourceProjection.text}</span>
        </button>
      ) : null}
      {onStageRelayout ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-rail-stage-relayout"
          onClick={() => dispatchRailAction('relayout')}
          title="一键按优先级与 10:12 比例重排远端桌面所有应用窗口"
          style={{ ...SIDEBAR_BTN_STYLE, padding: '7px 2px', ...activeOptionHighlight(relayoutFeedback) }}
        >
          <span style={{ fontSize: 14, lineHeight: 1 }}>⊞</span>
          <span>{relayoutFeedback ? '已重排' : '一键重排'}</span>
        </button>
      ) : null}

      <div style={SIDEBAR_DIVIDER_STYLE} />
      <div style={SIDEBAR_SECTION_LABEL_STYLE}>快捷区</div>
      <button
        type="button"
        className="mac-secondary-button"
        aria-label="语音虚拟麦克风"
        aria-pressed={micActive}
        onClick={() => dispatchRailAction('mic')}
        title="语音虚拟麦克风"
        style={{ ...SIDEBAR_BTN_STYLE, ...activeOptionHighlight(micActive) }}
      >
        <MinimalIcon name="mic" size={15} />
        <span>{micActive ? '麦·开' : '语音麦'}</span>
      </button>
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-net-stats"
        onClick={(e) => dispatchRailAction('net-stats', e)}
        title="实时网络状态与通道切换"
        style={{ ...SIDEBAR_BTN_STYLE, ...activeOptionHighlight(netStatsOpen) }}
      >
        <MinimalIcon name="network" size={15} />
        <span>{statusProjection.rttLabel}</span>
      </button>
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-quality-preset"
        onClick={(e) => dispatchRailAction('quality', e)}
        title="画质模式（自适应 / 流畅优先 / 画质优先）与码率调节"
        style={{ ...SIDEBAR_BTN_STYLE, ...activeOptionHighlight(qualityMenuOpen) }}
      >
        <MinimalIcon name="bolt" size={15} />
        <span>{qualityLabel}</span>
      </button>
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-route-policy"
        onClick={(e) => dispatchRailAction('route', e)}
        title="快速切换网络模式（自动 / 仅直连 / 仅中继）"
        style={{ ...SIDEBAR_BTN_STYLE, ...activeOptionHighlight(statusProjection.routeSidebarActive) }}
      >
        <MinimalIcon name={statusProjection.routeIconName} size={15} />
        <span>{statusProjection.routeShortLabel}</span>
      </button>
      {onToggleKeyboardMode ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-keyboard-mode-toggle"
          onClick={() => dispatchRailAction('keyboard-mode')}
          title={statusProjection.keyboardTitle}
          style={{ ...SIDEBAR_BTN_STYLE, ...activeOptionHighlight(statusProjection.keyboardActive) }}
        >
          <MinimalIcon name="keyboard" size={15} />
          <span>{statusProjection.keyboardLabel}</span>
        </button>
      ) : null}
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-control-center"
        onClick={(e) => dispatchRailAction('control-center', e)}
        title="画质与控制中心"
        style={SIDEBAR_BTN_STYLE}
      >
        <MinimalIcon name="settings" size={15} />
        <span>控制中心</span>
      </button>

      <div style={SIDEBAR_DIVIDER_STYLE} />
      <div style={SIDEBAR_SECTION_LABEL_STYLE}>测试</div>
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-rail-link-test"
        onClick={(e) => dispatchRailAction('diagnostics', e)}
        title="分层次链路测试（1. DNS → 2. 服务器连接 → 3. 网络通道 → 4. 上层逻辑）"
        style={{ ...SIDEBAR_BTN_STYLE, ...activeOptionHighlight(linkTestOpen) }}
      >
        <MinimalIcon name="network" size={15} />
        <span>链路测试</span>
      </button>

      {popovers}
    </aside>
  );
})();
}
