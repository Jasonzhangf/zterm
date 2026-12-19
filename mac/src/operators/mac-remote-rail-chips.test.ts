import { describe, expect, it } from 'vitest';
import { REMOTE_WINDOW_QUALITY_PRESETS } from '@zterm/shared';
import {
  DEFAULT_MAC_RAIL_STATUS_TONE_POLICY,
  DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY,
  MAC_RAIL_ACTION_ROUTE_CHIPS,
  MAC_RAIL_ACTION_ROUTE_TABLE,
  MAC_RAIL_KEYBOARD_MODE_META_TABLE,
  MAC_RAIL_ROUTE_META_TABLE,
  MAC_RAIL_RTT_TONE_TABLE,
  MAC_RAIL_SOURCE_LABEL_CHIPS,
  MAC_RAIL_SOURCE_LABEL_TABLE,
  MAC_RAIL_STATUS_TONE_CHIPS,
  MAC_RAIL_VIDEO_OPTION_CHIPS,
  MAC_RAIL_VIDEO_OPTION_TABLE,
  resolveRailDiagToneColor,
} from './mac-remote-rail-chips';

describe('mac-remote-rail-chips decision tables & Pure chip circuits', () => {
  it('freezes all @table:decisions tables and exposes 2-stage Pure circuits', () => {
    for (const table of [
      MAC_RAIL_SOURCE_LABEL_TABLE,
      MAC_RAIL_ACTION_ROUTE_TABLE,
      MAC_RAIL_RTT_TONE_TABLE,
      MAC_RAIL_ROUTE_META_TABLE,
      MAC_RAIL_KEYBOARD_MODE_META_TABLE,
      MAC_RAIL_VIDEO_OPTION_TABLE,
    ]) {
      expect(Object.isFrozen(table)).toBe(true);
    }

    for (const circuit of [
      MAC_RAIL_SOURCE_LABEL_CHIPS,
      MAC_RAIL_ACTION_ROUTE_CHIPS,
      MAC_RAIL_STATUS_TONE_CHIPS,
      MAC_RAIL_VIDEO_OPTION_CHIPS,
    ]) {
      const inspected = circuit.inspect();
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((stage) => stage.effect === 'Pure')).toBe(true);
    }
  });

  it('resolves source switcher label and active state across corner & sidebar layouts', () => {
    expect(
      MAC_RAIL_SOURCE_LABEL_CHIPS.run(MAC_RAIL_SOURCE_LABEL_TABLE, {
        layout: 'corner',
        activeSourceLabel: '  Chrome  ',
        selectedAppCount: 2,
        appsMenuOpen: false,
      }),
    ).toEqual({ text: 'Chrome', active: false });

    expect(
      MAC_RAIL_SOURCE_LABEL_CHIPS.run(MAC_RAIL_SOURCE_LABEL_TABLE, {
        layout: 'sidebar',
        selectedAppCount: 3,
        appsMenuOpen: false,
      }),
    ).toEqual({ text: '拼图·3', active: true });

    expect(
      MAC_RAIL_SOURCE_LABEL_CHIPS.run(MAC_RAIL_SOURCE_LABEL_TABLE, {
        layout: 'corner',
        selectedAppCount: 1,
        appsMenuOpen: true,
      }),
    ).toEqual({ text: '单应用', active: true });

    expect(
      MAC_RAIL_SOURCE_LABEL_CHIPS.run(MAC_RAIL_SOURCE_LABEL_TABLE, {
        layout: 'corner',
        selectedAppCount: 0,
        appsMenuOpen: false,
      }),
    ).toEqual({ text: '目标', active: false });

    expect(
      MAC_RAIL_SOURCE_LABEL_CHIPS.run(MAC_RAIL_SOURCE_LABEL_TABLE, {
        layout: 'sidebar',
        selectedAppCount: 0,
        appsMenuOpen: false,
      }),
    ).toEqual({ text: '选择来源', active: false });
  });

  it('routes every rail action ID cleanly and gates anchor updates on hasAnchorRect', () => {
    for (const row of MAC_RAIL_ACTION_ROUTE_TABLE) {
      const withRect = MAC_RAIL_ACTION_ROUTE_CHIPS.run(MAC_RAIL_ACTION_ROUTE_TABLE, {
        actionId: row.actionId,
        hasAnchorRect: true,
      });
      const withoutRect = MAC_RAIL_ACTION_ROUTE_CHIPS.run(MAC_RAIL_ACTION_ROUTE_TABLE, {
        actionId: row.actionId,
        hasAnchorRect: false,
      });
      expect(withRect.shouldUpdateAnchor).toBe(row.updateAnchor);
      expect(withoutRect.shouldUpdateAnchor).toBe(false);
      expect(withRect.shouldCloseRailPanel).toBe(row.closeRailPanel);
      expect(withRect.shouldDismissOuterMenus).toBe(row.dismissOuterMenus);
      expect(withRect.togglePanel).toBe(row.togglePanel);
    }
  });

  it('classifies RTT bands, route policy metadata, and keyboard mode titles', () => {
    expect(
      MAC_RAIL_STATUS_TONE_CHIPS.run(DEFAULT_MAC_RAIL_STATUS_TONE_POLICY, {
        netStatsRttMs: null,
        routePolicy: 'auto',
        routeMenuOpen: false,
        keyboardMode: 'auto',
        layout: 'corner',
      }),
    ).toEqual({
      rttColor: '#64748b',
      rttLabel: '网络',
      routeIconName: 'globe',
      routeShortLabel: '自动',
      routeSidebarActive: false,
      keyboardLabel: '键码:自动',
      keyboardTitle: '当前：自动识别（普通应用支持输入法）',
      keyboardActive: false,
    });

    expect(
      MAC_RAIL_STATUS_TONE_CHIPS.run(DEFAULT_MAC_RAIL_STATUS_TONE_POLICY, {
        netStatsRttMs: 28,
        routePolicy: 'direct-only',
        routeMenuOpen: false,
        keyboardMode: 'hardware',
        layout: 'sidebar',
      }),
    ).toEqual({
      rttColor: '#22c55e',
      rttLabel: '28ms',
      routeIconName: 'bolt',
      routeShortLabel: '仅直连',
      routeSidebarActive: true,
      keyboardLabel: '键码:直通',
      keyboardTitle: '当前：硬件键码直通（适配虚拟机）',
      keyboardActive: true,
    });

    expect(
      MAC_RAIL_STATUS_TONE_CHIPS.run(DEFAULT_MAC_RAIL_STATUS_TONE_POLICY, {
        netStatsRttMs: 90,
        routePolicy: 'relay-only',
        routeMenuOpen: true,
        keyboardMode: 'auto',
        layout: 'sidebar',
      }).rttColor,
    ).toBe('#f59e0b');

    expect(
      MAC_RAIL_STATUS_TONE_CHIPS.run(DEFAULT_MAC_RAIL_STATUS_TONE_POLICY, {
        netStatsRttMs: 240,
        routePolicy: 'auto',
        routeMenuOpen: false,
        keyboardMode: 'auto',
        layout: 'corner',
      }).rttColor,
    ).toBe('#ef4444');

    expect(
      MAC_RAIL_STATUS_TONE_CHIPS.run(DEFAULT_MAC_RAIL_STATUS_TONE_POLICY, {
        netStatsRttMs: 12,
        routePolicy: 'webrtc-udp-ipv4',
        routeMenuOpen: false,
        keyboardMode: 'auto',
        layout: 'sidebar',
      }),
    ).toMatchObject({
      routeIconName: 'globe',
      routeShortLabel: '自动',
      routeSidebarActive: true,
    });
  });

  it('builds video option patches for every option kind and honors game mode cold policy', () => {
    const presetKey = Object.keys(REMOTE_WINDOW_QUALITY_PRESETS)[0] as keyof typeof REMOTE_WINDOW_QUALITY_PRESETS;
    const expectedFps = REMOTE_WINDOW_QUALITY_PRESETS[presetKey].targetFps;

    expect(
      MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, {
        kind: 'quality-preset',
        presetKey,
      }),
    ).toEqual({
      qualityPreset: presetKey,
      maxBitrateBps: null,
      keyframeIntervalSec: null,
      preferredCodec: null,
      maxFrameRateFps: expectedFps,
    });

    expect(
      MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, {
        kind: 'resolution-mode',
        resolutionMode: '1080p',
      }),
    ).toEqual({ resolutionMode: '1080p' });

    expect(
      MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, {
        kind: 'bitrate-cap',
        bps: 0,
      }),
    ).toEqual({ maxBitrateBps: null });

    expect(
      MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, {
        kind: 'bitrate-cap',
        bps: 16_000_000,
      }),
    ).toEqual({ maxBitrateBps: 16_000_000 });

    expect(
      MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, {
        kind: 'frame-rate',
        fps: 60,
      }),
    ).toEqual({ maxFrameRateFps: 60 });

    expect(
      MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, {
        kind: 'toggle-game-mode',
        currentGameMode: false,
        qualityPreset: presetKey,
      }),
    ).toEqual({ gameMode: true, maxFrameRateFps: 144 });

    expect(
      MAC_RAIL_VIDEO_OPTION_CHIPS.run(DEFAULT_MAC_RAIL_VIDEO_OPTION_POLICY, {
        kind: 'toggle-game-mode',
        currentGameMode: true,
        qualityPreset: presetKey,
      }),
    ).toEqual({ gameMode: false, maxFrameRateFps: expectedFps });

    expect(resolveRailDiagToneColor('pass')).toBe('#86efac');
    expect(resolveRailDiagToneColor('fail')).toBe('#fca5a5');
    expect(resolveRailDiagToneColor('warn')).toBe('#fbbf24');
  });
});
