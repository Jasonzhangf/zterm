import { useEffect, useState } from 'react';
import {
  normalizeAtlasBandwidthStrategy,
  normalizeAtlasPolicyOverride,
  normalizeHostStreamControlDescriptor,
  normalizeStageFontTierConfig,
  normalizeStageFontTierId,
  readAtlasBandwidthStrategy,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  type AtlasBandwidthStrategy,
  type AtlasPolicyOverride,
  type HostStreamControlDescriptor,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
} from '@zterm/shared';
import type { RemoteWindowControlMessage } from '../../lib/remote-window-message-runtime';

export interface HostControlProjectionState {
  readonly stageFontTier: RemoteWindowStageFontTierId;
  readonly stageTiers: RemoteWindowStageFontTierConfig;
  readonly atlasBandwidthStrategy: AtlasBandwidthStrategy;
  readonly atlasPolicyOverride: AtlasPolicyOverride;
  readonly hostPrivacyScreen: boolean;
  readonly hostMuteLocalAudio: boolean;
  readonly hostStreamControl: HostStreamControlDescriptor | null;
}

const DEFAULT_HOST_CONTROL_STATE = (): HostControlProjectionState => ({
  stageFontTier: readSelectedStageFontTier(),
  stageTiers: readStageFontTierConfig(),
  atlasBandwidthStrategy: readAtlasBandwidthStrategy(),
  atlasPolicyOverride: 'auto',
  hostPrivacyScreen: true,
  hostMuteLocalAudio: true,
  hostStreamControl: null,
});

function applyControlUpdate(
  prev: HostControlProjectionState,
  control: HostStreamControlDescriptor,
): HostControlProjectionState {
  const cs = control.currentState ?? {};
  return {
    ...prev,
    stageFontTier: typeof cs.stageFontTier === 'string'
      ? normalizeStageFontTierId(cs.stageFontTier)
      : prev.stageFontTier,
    atlasBandwidthStrategy: typeof cs.atlasBandwidthStrategy === 'string'
      ? normalizeAtlasBandwidthStrategy(cs.atlasBandwidthStrategy)
      : prev.atlasBandwidthStrategy,
    atlasPolicyOverride: typeof cs.atlasPolicyOverride === 'string'
      ? normalizeAtlasPolicyOverride(cs.atlasPolicyOverride)
      : prev.atlasPolicyOverride,
    hostPrivacyScreen: typeof cs.privacyScreen === 'boolean'
      ? cs.privacyScreen
      : prev.hostPrivacyScreen,
    hostMuteLocalAudio: typeof cs.muteLocalAudio === 'boolean'
      ? cs.muteLocalAudio
      : prev.hostMuteLocalAudio,
    hostStreamControl: control,
  };
}

type ProjectionReducer = (
  prev: HostControlProjectionState,
  msg: RemoteWindowControlMessage,
) => HostControlProjectionState;

const HOST_CONTROL_REDUCERS: Readonly<Record<string, ProjectionReducer>> = Object.freeze({
  'remote-window-stage-layout-state': (prev, raw) => {
    const payload = (raw as Extract<RemoteWindowControlMessage, { type: 'remote-window-stage-layout-state' }>).payload;
    const stage = payload?.stage as {
      activeTier?: string;
      tiers?: Partial<RemoteWindowStageFontTierConfig>;
    } | undefined;
    const liveControl = normalizeHostStreamControlDescriptor(payload?.streamControl);
    const base = liveControl ? applyControlUpdate(prev, liveControl) : prev;
    return {
      ...base,
      stageFontTier: stage?.activeTier ? normalizeStageFontTierId(stage.activeTier) : base.stageFontTier,
      stageTiers: stage?.tiers ? normalizeStageFontTierConfig(stage.tiers) : base.stageTiers,
    };
  },
  'remote-window-atlas-bandwidth-state': (prev, raw) => {
    const payload = (raw as Extract<RemoteWindowControlMessage, { type: 'remote-window-atlas-bandwidth-state' }>).payload;
    const liveControl = normalizeHostStreamControlDescriptor(payload?.streamControl);
    const base = liveControl ? applyControlUpdate(prev, liveControl) : prev;
    return {
      ...base,
      atlasBandwidthStrategy: payload?.atlasBandwidthStrategy
        ? normalizeAtlasBandwidthStrategy(payload.atlasBandwidthStrategy)
        : base.atlasBandwidthStrategy,
      atlasPolicyOverride: payload?.atlasPolicyOverride
        ? normalizeAtlasPolicyOverride(payload.atlasPolicyOverride)
        : base.atlasPolicyOverride,
    };
  },
  'remote-window-host-privacy-state': (prev, raw) => {
    const payload = (raw as Extract<RemoteWindowControlMessage, { type: 'remote-window-host-privacy-state' }>).payload;
    const liveControl = normalizeHostStreamControlDescriptor(payload?.streamControl);
    const base = liveControl ? applyControlUpdate(prev, liveControl) : prev;
    return {
      ...base,
      hostPrivacyScreen: typeof payload?.privacyScreen === 'boolean'
        ? payload.privacyScreen
        : base.hostPrivacyScreen,
      hostMuteLocalAudio: typeof payload?.muteLocalAudio === 'boolean'
        ? payload.muteLocalAudio
        : base.hostMuteLocalAudio,
    };
  },
});

/**
 * Single read-only projection hook on Android/HarmonyOS subscribing to host-authoritative
 * `remote-window-stage-layout-state`, `remote-window-atlas-bandwidth-state`, and
 * `remote-window-host-privacy-state` broadcasts (plus embedded `HostStreamControl`).
 */
export function useHostControlProjection(
  onRemoteWindowMessage?: (handler: (msg: RemoteWindowControlMessage) => void) => () => void,
): HostControlProjectionState {
  const [projection, setProjection] = useState<HostControlProjectionState>(DEFAULT_HOST_CONTROL_STATE);

  useEffect(() => {
    return onRemoteWindowMessage
      ? onRemoteWindowMessage((msg) => {
          const reducer = HOST_CONTROL_REDUCERS[msg.type];
          reducer && setProjection((prev) => reducer(prev, msg));
        })
      : undefined;
  }, [onRemoteWindowMessage]);

  return projection;
}
