import { useCallback, useEffect, useState } from 'react';
import {
  readSharedNetworkHudOpen,
  remoteNetworkHudSignalChannel,
  writeSharedNetworkHudOpen,
} from '@zterm/shared';
import { AmbientButton } from '../ambient';
import type { RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';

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
  transportLabel: string;
  streamStatusText: string;
  sample: RemoteWindowVideoStatsSample | null;
  frameSize?: { width: number; height: number } | null;
  targetBitrateBps: number | null;
  onClose: () => void;
}

export function RemoteWindowNetworkHud({
  transportLabel,
  streamStatusText,
  sample,
  frameSize,
  targetBitrateBps,
  onClose,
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
  const fps = typeof sample?.framesPerSecond === 'number' && Number.isFinite(sample.framesPerSecond)
    ? `${Math.round(sample.framesPerSecond)} FPS`
    : '--';
  const rtt = typeof sample?.rttMs === 'number' && Number.isFinite(sample.rttMs)
    ? `${Math.round(sample.rttMs)} ms`
    : '--';

  return (
    <div
      data-testid="remote-window-network-hud"
      data-no-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        top: 62,
        right: 12,
        zIndex: 135,
        boxSizing: 'border-box',
        width: 'min(236px, calc(100% - 24px))',
        maxHeight: 'calc(100% - 68px)',
        overflow: 'auto',
        overflowWrap: 'anywhere',
        padding: '8px 10px',
        borderRadius: 10,
        border: '1px solid var(--zterm-panel-border)',
        background: 'var(--zterm-panel-bg)',
        color: 'var(--zterm-panel-text)',
        fontSize: 12,
        lineHeight: 1.5,
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.4)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
        <span style={{ fontWeight: 600, color: 'var(--zterm-settings-accent)' }}>{transportLabel || '连接监控'}</span>
        <AmbientButton
          type="button"
          data-testid="remote-window-network-hud-close"
          aria-label="关闭网络状态浮窗"
          onClick={onClose}
          style={{ minWidth: 36, height: 36, padding: '0 4px', fontSize: 18 }}
        >
          ×
        </AmbientButton>
      </div>
      <div>状态：{streamStatusText}</div>
      <div>接收：{downlinkMbps}</div>
      <div>上限：{targetMbps}</div>
      {frameSize && <div>解码：{frameSize.width} × {frameSize.height}</div>}
      <div>丢包：{lossPct} · {fps} · RTT {rtt}</div>
    </div>
  );
}
