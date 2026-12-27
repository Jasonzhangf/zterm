import { useCallback, useEffect, useState } from 'react';
import {
  formatRemoteAudioStatsSummary,
  readSharedNetworkHudOpen,
  remoteNetworkHudSignalChannel,
  writeSharedNetworkHudOpen,
  type LocalNetworkEndpointsSnapshot,
} from '@zterm/shared';
import { AmbientButton } from '../ambient';
import { useLocalNetworkEndpoints } from '../../hooks/useLocalNetworkEndpoints';
import { useForegroundResumeSnapshot } from '../../lib/foreground-resume-telemetry';
import type { RemoteWindowVideoPreference } from '../../lib/types';
import type { RemoteWindowBitrateTier, RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';
import type { RemoteWindowNetworkRouteControls } from './RemoteWindowMorePanel';
import {
  projectControlConnectionRoute,
  projectVideoConnectionRoute,
  type RemoteWindowVideoRouteMode,
} from './remote-window-network-route-policy';
import { resolveFourCornerLayerSpec } from './four-corner-menu-policy';
import { useDraggableFloatingPanel } from './useDraggableFloatingPanel';

export function useRemoteWindowNetworkHud(): [boolean, (open: boolean) => void] {
  const [open, setOpenState] = useState<boolean>(() => readSharedNetworkHudOpen());
  useEffect(() => remoteNetworkHudSignalChannel.subscribe(setOpenState), []);
  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    writeSharedNetworkHudOpen(next);
  }, []);
  return [open, setOpen];
}

export interface RemoteWindowNetworkHudProps {
  connected?: boolean;
  localNetworkEndpoints?: LocalNetworkEndpointsSnapshot;
  transportLabel: string;
  streamStatusText: string;
  sample: RemoteWindowVideoStatsSample | null;
  renderedFps?: number | null;
  frameSize?: { width: number; height: number } | null;
  targetBitrateBps: number | null;
  preference?: RemoteWindowVideoPreference;
  onPreferenceChange?: (next: RemoteWindowVideoPreference) => void;
  bitrateTier?: RemoteWindowBitrateTier;
  onBitrateTierChange?: (next: RemoteWindowBitrateTier) => void;
  networkRouteControls?: RemoteWindowNetworkRouteControls;
  videoRouteMode?: RemoteWindowVideoRouteMode;
  onVideoRouteModeChange?: (next: RemoteWindowVideoRouteMode) => void;
  activeNetworkPriority?: 'lan' | 'wan';
  onSelectNetworkPriority?: (next: 'lan' | 'wan') => void;
  onOpenSettings?: () => void;
  onClose: () => void;
  topOffsetPx?: number;
  maxHeight?: string;
}

const HUD_NETWORK_PRIORITY_OPTIONS: readonly { readonly id: 'lan' | 'wan'; readonly label: string }[] = [
  { id: 'lan', label: '局域网优先' },
  { id: 'wan', label: '广域网优先' },
];

const HUD_STREAM_ISOLATION_OPTIONS: readonly { readonly id: 'shared' | 'solo'; readonly label: string; readonly isSolo: boolean }[] = [
  { id: 'shared', label: '共享组合', isSolo: false },
  { id: 'solo', label: '独立单流', isSolo: true },
];

const HUD_TIER_OPTIONS: readonly { readonly id: RemoteWindowBitrateTier; readonly label: string }[] = [
  { id: 'ultra-good', label: '高清' },
  { id: 'good', label: '均衡' },
  { id: 'smooth', label: '流畅' },
];

const HUD_PREF_OPTIONS: readonly { readonly id: RemoteWindowVideoPreference; readonly label: string }[] = [
  { id: 'quality', label: '清晰优先' },
  { id: 'smooth', label: '流畅优先' },
];

const hudPillStyle = (active: boolean) => ({
  flex: '1 1 0',
  minWidth: 0,
  minHeight: 30,
  height: 30,
  padding: '0 8px',
  borderRadius: 8,
  fontSize: 11,
  fontWeight: active ? 600 : 500,
  whiteSpace: 'nowrap' as const,
  textShadow: 'none',
  boxShadow: 'none',
  WebkitFontSmoothing: 'antialiased' as const,
  border: active ? '1px solid transparent' : '1px solid var(--zterm-panel-border)',
  background: active ? 'var(--zterm-settings-accent)' : 'var(--zterm-panel-surface)',
  color: active ? 'var(--zterm-settings-accent-text)' : 'var(--zterm-panel-text)',
});

export function formatRemoteWindowHudFps(
  renderedFps: number | null | undefined,
  decodedFps: number | null | undefined,
): string {
const hasRendered = typeof renderedFps === 'number' && Number.isFinite(renderedFps);
const hasDecoded = typeof decodedFps === 'number' && Number.isFinite(decodedFps);
return (hasRendered && hasDecoded && decodedFps - renderedFps >= 8) ? (`渲染 ${Math.round(renderedFps)} FPS (解码 ${Math.round(decodedFps)})`) : (hasRendered) ? (`${Math.round(renderedFps)} FPS`) : (hasDecoded) ? (`${Math.round(decodedFps)} FPS`) : ('--');
}

const NETWORK_TYPE_LABEL_MAP = new Map<string, string>([
  ['wifi', 'Wi-Fi'],
  ['cellular', '蜂窝网络'],
  ['ethernet', '以太网'],
  ['vpn', 'VPN'],
  ['none', '离线'],
]);

function formatIpList(
  ips: readonly string[],
  probing: boolean,
  emptyLabel: string,
): string {
  return ips.length > 0 ? ips.join(', ') : probing ? '检测中…' : emptyLabel;
}

export function RemoteWindowNetworkHud({
  connected = true,
  localNetworkEndpoints,
  transportLabel,
  streamStatusText,
  sample,
  renderedFps,
  frameSize,
  targetBitrateBps,
  preference,
  onPreferenceChange,
  bitrateTier,
  onBitrateTierChange,
  networkRouteControls,
  videoRouteMode,
  onVideoRouteModeChange,
  activeNetworkPriority = 'wan',
  onSelectNetworkPriority,
  onOpenSettings,
  onClose,
  topOffsetPx = 62,
  maxHeight,
}: RemoteWindowNetworkHudProps) {
  const downlinkMbps = typeof sample?.receivedBitrateBps === 'number' && Number.isFinite(sample.receivedBitrateBps)
    ? `${(sample.receivedBitrateBps / 1_000_000).toFixed(2)} Mbps`
    : '--';
  const targetMbps = typeof targetBitrateBps === 'number' && targetBitrateBps > 0
    ? `${(targetBitrateBps / 1_000_000).toFixed(1)} Mbps`
    : '自适应';
  const lossPct = typeof sample?.receivedPacketLossRatio === 'number' && Number.isFinite(sample.receivedPacketLossRatio)
    ? `${(sample.receivedPacketLossRatio * 100).toFixed(1)}%`
    : '--';
  const fps = formatRemoteWindowHudFps(renderedFps, sample?.framesPerSecond);
  const rtt = typeof sample?.rttMs === 'number' && Number.isFinite(sample.rttMs)
    ? `${Math.round(sample.rttMs)} ms`
    : '--';
  const hasQuickControls = Boolean(
    connected
    && (
      onSelectNetworkPriority
      || networkRouteControls?.streamIsolation
      || onBitrateTierChange
      || onPreferenceChange
      || networkRouteControls
      || onVideoRouteModeChange
      || onOpenSettings
    ),
  );
  const probedEndpoints = useLocalNetworkEndpoints(!localNetworkEndpoints);
  const effectiveEndpoints = localNetworkEndpoints ?? probedEndpoints.snapshot;
  const networkBadgeLabel = effectiveEndpoints.online
    ? (NETWORK_TYPE_LABEL_MAP.get(effectiveEndpoints.connectionType) ?? '在线')
    : '离线';
  const resolvedPath = networkRouteControls?.resolvedPath ?? '';
  const controlProjection = projectControlConnectionRoute(resolvedPath);
  const videoProjection = projectVideoConnectionRoute(sample, videoRouteMode);
  const resumeSnapshot = useForegroundResumeSnapshot();
  const resumeElapsedMs = resumeSnapshot.durationsMs.totalMs
    ?? (resumeSnapshot.resumedAt > 0 ? Math.max(0, Math.round(Date.now() - resumeSnapshot.resumedAt)) : 0);
  const advancedLayerSpec = resolveFourCornerLayerSpec('networkHudAdvanced');
  const hudDrag = useDraggableFloatingPanel({ enabled: true });

  return (
    <div
      ref={hudDrag.panelRef}
      data-testid="remote-window-network-hud"
      data-no-drag="true"
      onPointerDown={(e) => {
        e.stopPropagation();
        hudDrag.bodyDragProps.onPointerDown(e);
      }}
      onClickCapture={hudDrag.bodyDragProps.onClickCapture}
      style={{
        position: 'absolute',
        top: topOffsetPx,
        right: 12,
        zIndex: 142,
        boxSizing: 'border-box',
        width: 'min(272px, calc(100% - 24px))',
        maxHeight: maxHeight ?? `calc(100% - ${topOffsetPx + 6}px)`,
        overflow: 'auto',
        overflowWrap: 'anywhere',
        padding: '10px 12px',
        borderRadius: 12,
        border: '1px solid var(--zterm-panel-border)',
        background: 'var(--zterm-panel-bg)',
        color: 'var(--zterm-panel-text)',
        fontSize: 12,
        lineHeight: 1.5,
        textShadow: 'none',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
        ...hudDrag.panelStyle,
      }}
    >
      <div
        onPointerDown={hudDrag.headerDragProps.onPointerDown}
        onDoubleClick={hudDrag.headerDragProps.onDoubleClick}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 4,
          ...hudDrag.headerDragProps.style,
        }}
      >
        <span style={{ fontWeight: 700, color: 'var(--zterm-settings-accent)' }}>{transportLabel || '连接监控'}</span>
        <AmbientButton
          type="button"
          data-testid="remote-window-network-hud-close"
          aria-label="关闭网络状态浮窗"
          onClick={onClose}
          style={{ minWidth: 32, height: 32, padding: '0 4px', fontSize: 18, borderRadius: 8 }}
        >
          ×
        </AmbientButton>
      </div>
      <div data-testid="remote-window-network-hud-connection-status">状态：{streamStatusText}</div>
      <div
        data-testid="remote-window-network-hud-local-ips"
        style={{
          marginTop: 6,
          padding: '6px 8px',
          borderRadius: 8,
          border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 70%, transparent)',
          background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 2 }}>
          <span style={{ fontWeight: 650, color: 'var(--zterm-panel-muted)' }}>本机网络 · {networkBadgeLabel}</span>
          {!localNetworkEndpoints ? (
            <button
              type="button"
              data-testid="remote-window-network-hud-refresh-ip"
              onClick={probedEndpoints.refresh}
              disabled={effectiveEndpoints.probing}
              style={{
                border: '1px solid var(--zterm-panel-border)',
                borderRadius: 6,
                background: 'transparent',
                color: 'var(--zterm-panel-text)',
                fontSize: 10,
                padding: '1px 6px',
                cursor: 'pointer',
              }}
            >
              {effectiveEndpoints.probing ? '检测中…' : '刷新'}
            </button>
          ) : null}
        </div>
        <div data-testid="remote-window-network-hud-ip-tailscale">
          Tailscale：{formatIpList(effectiveEndpoints.tailscaleIps, effectiveEndpoints.probing, '未检测到')}
        </div>
        <div data-testid="remote-window-network-hud-ip-lan">
          局域网：{formatIpList(effectiveEndpoints.lanIps, effectiveEndpoints.probing, '未检测到')}
        </div>
        <div data-testid="remote-window-network-hud-ip-public">
          公网 IP：{formatIpList(effectiveEndpoints.publicIps, effectiveEndpoints.probing, '未获取')}
        </div>
      </div>
      {connected ? (
        <>
          <div>接收：{downlinkMbps}</div>
          <div>上限：{targetMbps}</div>
          {frameSize && <div>解码：{frameSize.width} × {frameSize.height}</div>}
          <div>丢包：{lossPct} · {fps} · RTT {rtt}</div>
          {sample?.audio ? (
            <div data-testid="remote-window-network-hud-audio">
              音频：{formatRemoteAudioStatsSummary(sample.audio)}
            </div>
          ) : null}
          {resumeSnapshot.epoch > 0 ? (
            <div data-testid="remote-window-network-hud-resume" style={{ fontSize: 11, opacity: 0.9 }}>
              恢复：{resumeSnapshot.waitingResource} · {resumeElapsedMs}ms
              {resumeSnapshot.triggerReason ? ` (${resumeSnapshot.triggerReason})` : ''}
            </div>
          ) : null}
        </>
      ) : onOpenSettings ? (
        <div style={{ marginTop: 8 }}>
          <AmbientButton
            type="button"
            data-testid="remote-window-network-hud-open-settings"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
            style={{
              width: '100%',
              minHeight: 32,
              height: 32,
              borderRadius: 8,
              fontSize: 12,
              fontWeight: 650,
            }}
          >
            网络策略与 4 层诊断设置
          </AmbientButton>
        </div>
      ) : null}
      {hasQuickControls ? (
        <div
          data-testid="remote-window-network-hud-quick-controls"
          style={{
            marginTop: 8,
            paddingTop: 8,
            borderTop: '1px solid color-mix(in srgb, var(--zterm-panel-border) 75%, transparent)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {onSelectNetworkPriority ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--zterm-panel-muted)', textShadow: 'none' }}>当前单元网络策略</span>
              <div style={{ display: 'flex', gap: 4 }}>
                {HUD_NETWORK_PRIORITY_OPTIONS.map((opt) => {
                  const active = activeNetworkPriority === opt.id;
                  return (
                    <AmbientButton
                      key={opt.id}
                      type="button"
                      data-testid={`remote-window-network-hud-priority-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => onSelectNetworkPriority(opt.id)}
                      style={hudPillStyle(active)}
                    >
                      {opt.label}
                    </AmbientButton>
                  );
                })}
              </div>
            </div>
          ) : null}
          {networkRouteControls?.streamIsolation ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--zterm-panel-muted)', textShadow: 'none' }}>当前码流模式</span>
              <div style={{ display: 'flex', gap: 4 }}>
                {HUD_STREAM_ISOLATION_OPTIONS.map((opt) => {
                  const active = networkRouteControls.streamIsolation!.isSolo === opt.isSolo;
                  return (
                    <AmbientButton
                      key={opt.id}
                      type="button"
                      data-testid={`remote-window-network-hud-isolation-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => {
                                                if ((!active)) networkRouteControls.streamIsolation!.onToggle();
                      }}
                      style={hudPillStyle(active)}
                    >
                      {opt.label}
                    </AmbientButton>
                  );
                })}
              </div>
            </div>
          ) : null}
          {onBitrateTierChange ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 650, color: 'var(--zterm-panel-muted)' }}>画质倾向</span>
              <div style={{ display: 'flex', gap: 4 }}>
                {HUD_TIER_OPTIONS.map((opt) => {
                  const active = opt.id === 'good'
                    ? (bitrateTier === 'good' || bitrateTier === 'ok')
                    : bitrateTier === opt.id;
                  return (
                    <AmbientButton
                      key={opt.id}
                      type="button"
                      data-testid={`remote-window-network-hud-tier-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => onBitrateTierChange(opt.id)}
                      style={hudPillStyle(active)}
                    >
                      {opt.label}
                    </AmbientButton>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {connected ? (
      <details
        data-testid={advancedLayerSpec.testId}
        open={advancedLayerSpec.defaultOpen || undefined}
        style={{
          marginTop: 8,
          padding: '6px 8px',
          borderRadius: 8,
          border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)',
          background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
        }}
      >
        <summary style={{ fontSize: 11, fontWeight: 650, color: 'var(--zterm-panel-muted)', cursor: 'pointer', listStylePosition: 'inside' }}>
          {advancedLayerSpec.summaryLabel}
        </summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6 }}>
          <div data-testid="remote-window-network-hud-control-path">控制连接：{controlProjection.label}</div>
          <div data-testid="remote-window-network-hud-video-path">视频连接：{videoProjection.label}{videoProjection.detail ? ` (${videoProjection.detail})` : ''}</div>
          {onPreferenceChange ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 650, color: 'var(--zterm-panel-muted)' }}>串流偏好</span>
              <div style={{ display: 'flex', gap: 4 }}>
                {HUD_PREF_OPTIONS.map((opt) => {
                  const active = preference === opt.id;
                  return (
                    <AmbientButton
                      key={opt.id}
                      type="button"
                      data-testid={`remote-window-network-hud-pref-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => onPreferenceChange(opt.id)}
                      style={hudPillStyle(active)}
                    >
                      {opt.label}
                    </AmbientButton>
                  );
                })}
              </div>
            </div>
          ) : null}
          {networkRouteControls && (networkRouteControls.onUseAuto || networkRouteControls.onForceRelay || networkRouteControls.onUseWebSocket) ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 650, color: 'var(--zterm-panel-muted)' }}>控制链路</span>
              <div style={{ display: 'flex', gap: 4 }}>
                {networkRouteControls.onUseAuto ? (
                  <AmbientButton
                    type="button"
                    data-testid="remote-window-network-hud-route-auto"
                    aria-pressed={controlProjection.activeControlMode === 'auto'}
                    onClick={networkRouteControls.onUseAuto}
                    style={hudPillStyle(controlProjection.activeControlMode === 'auto')}
                  >
                    自动
                  </AmbientButton>
                ) : null}
                {networkRouteControls.onForceRelay ? (
                  <AmbientButton
                    type="button"
                    data-testid="remote-window-network-hud-route-relay"
                    aria-pressed={controlProjection.activeControlMode === 'relay'}
                    onClick={networkRouteControls.onForceRelay}
                    style={hudPillStyle(controlProjection.activeControlMode === 'relay')}
                  >
                    中继
                  </AmbientButton>
                ) : null}
                {networkRouteControls.onUseWebSocket ? (
                  <AmbientButton
                    type="button"
                    data-testid="remote-window-network-hud-route-ws"
                    aria-pressed={controlProjection.activeControlMode === 'ws'}
                    onClick={networkRouteControls.onUseWebSocket}
                    style={hudPillStyle(controlProjection.activeControlMode === 'ws')}
                  >
                    WS
                  </AmbientButton>
                ) : null}
              </div>
            </div>
          ) : null}
          {onVideoRouteModeChange ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, fontWeight: 650, color: 'var(--zterm-panel-muted)' }}>视频链路</span>
              <div style={{ display: 'flex', gap: 4 }}>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-network-hud-video-route-auto"
                  aria-pressed={videoProjection.activeVideoMode === 'auto'}
                  onClick={() => onVideoRouteModeChange('auto')}
                  style={hudPillStyle(videoProjection.activeVideoMode === 'auto')}
                >
                  自动直连
                </AmbientButton>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-network-hud-video-route-relay"
                  aria-pressed={videoProjection.activeVideoMode === 'relay'}
                  onClick={() => onVideoRouteModeChange('relay')}
                  style={hudPillStyle(videoProjection.activeVideoMode === 'relay')}
                >
                  强制中继
                </AmbientButton>
              </div>
            </div>
          ) : null}
          {onOpenSettings ? (
            <AmbientButton
              type="button"
              data-testid="remote-window-network-hud-open-settings"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              style={{
                width: '100%',
                minHeight: 32,
                height: 32,
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 650,
              }}
            >
              更多网络与画质设置
            </AmbientButton>
          ) : null}
        </div>
      </details>
      ) : null}
    </div>
  );
}
