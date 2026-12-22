import { describe, expect, it } from 'vitest';
import {
  areHostStreamControlsEqual,
  extractHostStreamControlFromRelayApps,
  normalizeHostStreamControlDescriptor,
  resolveHostStreamControlDescriptor,
} from './host-stream-control';

const SAMPLE_CONTROL = {
  schemaVersion: 1,
  revision: 3,
  digest: 'abc123',
  capabilities: ['remote-window-stream', 'codec:h264', 'codec:hevc'],
  groupControls: [
    {
      key: 'atlasBandwidthStrategy',
      label: '组合带宽策略',
      scope: 'group',
      kind: 'enum',
      options: [
        { value: 'primary-high-fps', label: '同分辨率 · 非焦点降帧' },
      ],
      currentValue: 'primary-high-fps',
    },
  ],
  streamControls: [
    {
      key: 'preferredCodec',
      label: '编码器',
      scope: 'stream',
      kind: 'enum',
      options: [
        { value: 'preset', label: '跟随预设' },
        { value: 'h264', label: 'H.264' },
        { value: 'hevc', label: 'H.265 / HEVC' },
      ],
      currentValue: 'preset',
    },
  ],
  virtualDisplayPresets: [{ label: '600×800', width: 600, height: 800 }],
};

describe('host-stream-control', () => {
  it('extracts normalized descriptor from zterm-media relay app metadata', () => {
    const parsed = extractHostStreamControlFromRelayApps([
      {
        appId: 'zterm-media',
        instanceId: 'media-sidecar',
        version: '0.1.6',
        protocolVersion: 1,
        status: 'online',
        capabilities: ['remote-window-stream'],
        metadata: { streamControl: SAMPLE_CONTROL },
        updatedAt: '2026-12-22T00:00:00Z',
      },
    ]);
    expect(parsed).not.toBeNull();
    expect(parsed?.digest).toBe('abc123');
    expect(parsed?.groupControls[0]?.key).toBe('atlasBandwidthStrategy');
    expect(parsed?.streamControls[0]?.options.map((o) => o.value)).toEqual(['preset', 'h264', 'hevc']);
    expect(parsed?.virtualDisplayPresets).toEqual([{ label: '600×800', width: 600, height: 800 }]);
  });

  it('returns null when relay app is offline or schema missing', () => {
    expect(extractHostStreamControlFromRelayApps([
      {
        appId: 'zterm-media',
        instanceId: 'media-sidecar',
        version: '0.1.6',
        protocolVersion: 1,
        status: 'offline',
        capabilities: [],
        metadata: { streamControl: SAMPLE_CONTROL },
        updatedAt: '2026-12-22T00:00:00Z',
      },
    ])).toBeNull();
    expect(normalizeHostStreamControlDescriptor({ schemaVersion: 0 })).toBeNull();
  });

  it('prefers live stream control over relay heartbeat and reports awaiting-host-sync when absent', () => {
    const relay = normalizeHostStreamControlDescriptor(SAMPLE_CONTROL)!;
    const live = normalizeHostStreamControlDescriptor({ ...SAMPLE_CONTROL, revision: 4, digest: 'def456' })!;

    expect(resolveHostStreamControlDescriptor(null, null)).toEqual({
      status: 'awaiting-host-sync',
      source: 'none',
      descriptor: null,
    });
    expect(resolveHostStreamControlDescriptor(null, relay)).toEqual({
      status: 'host-authoritative',
      source: 'relay-heartbeat',
      descriptor: relay,
    });
    expect(resolveHostStreamControlDescriptor(live, relay)).toEqual({
      status: 'host-authoritative',
      source: 'live-stream',
      descriptor: live,
    });
    expect(areHostStreamControlsEqual(relay, { ...relay })).toBe(true);
    expect(areHostStreamControlsEqual(relay, live)).toBe(false);
  });
});
