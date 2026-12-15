import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

export type MacRemoteWindowRoutePolicyMode =
  | 'auto'
  | 'webrtc-udp-ipv4'
  | 'webrtc-udp-ipv6'
  | 'direct-only'
  | 'relay-only';

export type MacRemoteWindowPhase =
  | 'idle'
  | 'loading-targets'
  | 'connecting'
  | 'streaming'
  | 'stopping'
  | 'cleanup-pending'
  | 'stopped'
  | 'error';

// ---------------------------------------------------------------------------
// 1. Mac Remote Window ICE Candidate Route Policy
//    Chip Spec §2.1 Cold Slot = readonly MacRwIceCandidatePolicyRow[]
// ---------------------------------------------------------------------------

export interface MacRwIceCandidatePolicyRow {
  readonly isEmpty: boolean;
  readonly routePolicy: MacRemoteWindowRoutePolicyMode | undefined;
  readonly isPlainUdpIpv4NonTailscale: boolean | undefined;
  readonly isDirectUdpIpv6: boolean | undefined;
  readonly isDirectIpv4: boolean | undefined;
  readonly isRelay: boolean | undefined;
  readonly isIpv6: boolean | undefined;
  readonly allowed: boolean;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowIceCandidatePolicy
export const MAC_RW_ICE_CANDIDATE_POLICY_TABLE: readonly MacRwIceCandidatePolicyRow[] =
  Object.freeze([
    {
      isEmpty: true,
      routePolicy: undefined,
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: undefined,
      isRelay: undefined,
      isIpv6: undefined,
      allowed: true,
    },
    {
      isEmpty: false,
      routePolicy: 'webrtc-udp-ipv4',
      isPlainUdpIpv4NonTailscale: true,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: undefined,
      isRelay: undefined,
      isIpv6: undefined,
      allowed: true,
    },
    {
      isEmpty: false,
      routePolicy: 'webrtc-udp-ipv4',
      isPlainUdpIpv4NonTailscale: false,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: undefined,
      isRelay: undefined,
      isIpv6: undefined,
      allowed: false,
    },
    {
      isEmpty: false,
      routePolicy: 'webrtc-udp-ipv6',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: true,
      isDirectIpv4: undefined,
      isRelay: undefined,
      isIpv6: undefined,
      allowed: true,
    },
    {
      isEmpty: false,
      routePolicy: 'webrtc-udp-ipv6',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: false,
      isDirectIpv4: undefined,
      isRelay: undefined,
      isIpv6: undefined,
      allowed: false,
    },
    {
      isEmpty: false,
      routePolicy: 'direct-only',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: true,
      isRelay: undefined,
      isIpv6: undefined,
      allowed: true,
    },
    {
      isEmpty: false,
      routePolicy: 'direct-only',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: false,
      isRelay: undefined,
      isIpv6: undefined,
      allowed: false,
    },
    {
      isEmpty: false,
      routePolicy: 'relay-only',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: undefined,
      isRelay: true,
      isIpv6: undefined,
      allowed: true,
    },
    {
      isEmpty: false,
      routePolicy: 'relay-only',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: undefined,
      isRelay: false,
      isIpv6: undefined,
      allowed: false,
    },
    {
      isEmpty: false,
      routePolicy: 'auto',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: undefined,
      isRelay: undefined,
      isIpv6: false,
      allowed: true,
    },
    {
      isEmpty: false,
      routePolicy: 'auto',
      isPlainUdpIpv4NonTailscale: undefined,
      isDirectUdpIpv6: undefined,
      isDirectIpv4: undefined,
      isRelay: undefined,
      isIpv6: true,
      allowed: false,
    },
  ]);

const TAILSCALE_CGNAT_REGEX = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const KNOWN_ROUTE_POLICIES = new Set<MacRemoteWindowRoutePolicyMode>([
  'auto',
  'webrtc-udp-ipv4',
  'webrtc-udp-ipv6',
  'direct-only',
  'relay-only',
]);

export interface MacRwIceCandidatePolicyHotInput {
  readonly candidateStr: string;
  readonly routePolicy: MacRemoteWindowRoutePolicyMode;
}

interface ClassifiedMacRwIceCandidateFacts {
  readonly isEmpty: boolean;
  readonly routePolicy: MacRemoteWindowRoutePolicyMode;
  readonly isPlainUdpIpv4NonTailscale: boolean;
  readonly isDirectUdpIpv6: boolean;
  readonly isDirectIpv4: boolean;
  readonly isRelay: boolean;
  readonly isIpv6: boolean;
}

export const MAC_RW_ICE_CANDIDATE_POLICY_CHIPS: CompositeChip<
  readonly MacRwIceCandidatePolicyRow[],
  MacRwIceCandidatePolicyHotInput,
  boolean
> = bindTypedChips(
  'mac_remote_window.ice_candidate_policy.chips',
  'ice_candidate_route_facts',
  'ice_candidate_allowed',
  [
    chip<
      readonly MacRwIceCandidatePolicyRow[],
      MacRwIceCandidatePolicyHotInput,
      ClassifiedMacRwIceCandidateFacts
    >(
      'parse_ice_candidate_route_traits',
      'ice_candidate_route_facts',
      'classified_ice_candidate_traits',
      'Pure',
      (_table, input) => {
        const trimmed = input.candidateStr.trim();
        const normalizedPolicy = KNOWN_ROUTE_POLICIES.has(input.routePolicy)
          ? input.routePolicy
          : 'auto';
        if (!trimmed) {
          return {
            isEmpty: true,
            routePolicy: normalizedPolicy,
            isPlainUdpIpv4NonTailscale: false,
            isDirectUdpIpv6: false,
            isDirectIpv4: false,
            isRelay: false,
            isIpv6: false,
          };
        }
        const parts = trimmed.split(/\s+/);
        const proto = (parts[2] || '').toLowerCase();
        const ip = parts[4] || '';
        const isIpv6 = ip.includes(':');
        const isRelay = trimmed.includes(' typ relay');
        const isTailscale = TAILSCALE_CGNAT_REGEX.test(ip);
        return {
          isEmpty: false,
          routePolicy: normalizedPolicy,
          isPlainUdpIpv4NonTailscale:
            proto === 'udp' && !isIpv6 && !isRelay && !isTailscale,
          isDirectUdpIpv6: proto === 'udp' && isIpv6 && !isRelay,
          isDirectIpv4: !isRelay && !isIpv6,
          isRelay,
          isIpv6,
        };
      },
    ),
    chip<
      readonly MacRwIceCandidatePolicyRow[],
      ClassifiedMacRwIceCandidateFacts,
      boolean
    >(
      'decide_ice_candidate_route_admission',
      'classified_ice_candidate_traits',
      'ice_candidate_allowed',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (row) =>
            row.isEmpty === facts.isEmpty
            && (row.routePolicy === undefined || row.routePolicy === facts.routePolicy)
            && (
              row.isPlainUdpIpv4NonTailscale === undefined
              || row.isPlainUdpIpv4NonTailscale === facts.isPlainUdpIpv4NonTailscale
            )
            && (
              row.isDirectUdpIpv6 === undefined
              || row.isDirectUdpIpv6 === facts.isDirectUdpIpv6
            )
            && (
              row.isDirectIpv4 === undefined
              || row.isDirectIpv4 === facts.isDirectIpv4
            )
            && (row.isRelay === undefined || row.isRelay === facts.isRelay)
            && (row.isIpv6 === undefined || row.isIpv6 === facts.isIpv6),
        ).allowed,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Mac Remote Window ICE Path Label Classification
//    Chip Spec §2.1 Cold Slot = readonly MacRwIcePathLabelRow[]
// ---------------------------------------------------------------------------

export type MacRwIceIpClass =
  | 'tailscale-ipv6'
  | 'tailscale-ipv4'
  | 'private-lan'
  | 'generic-ipv6'
  | 'public-ipv4';

export interface MacRwIcePathLabelRow {
  readonly isRelayCandidate: boolean;
  readonly hasIpAddress: boolean | undefined;
  readonly ipClass: MacRwIceIpClass | undefined;
  readonly useFallbackCandidateType: boolean;
  readonly staticLabel: string | null;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowIcePathClassification
export const MAC_RW_ICE_PATH_LABEL_TABLE: readonly MacRwIcePathLabelRow[] =
  Object.freeze([
    {
      isRelayCandidate: true,
      hasIpAddress: undefined,
      ipClass: undefined,
      useFallbackCandidateType: false,
      staticLabel: 'Relay (TURN)',
    },
    {
      isRelayCandidate: false,
      hasIpAddress: false,
      ipClass: undefined,
      useFallbackCandidateType: true,
      staticLabel: null,
    },
    {
      isRelayCandidate: false,
      hasIpAddress: true,
      ipClass: 'tailscale-ipv6',
      useFallbackCandidateType: false,
      staticLabel: 'Tailscale IPv6',
    },
    {
      isRelayCandidate: false,
      hasIpAddress: true,
      ipClass: 'tailscale-ipv4',
      useFallbackCandidateType: false,
      staticLabel: 'Tailscale',
    },
    {
      isRelayCandidate: false,
      hasIpAddress: true,
      ipClass: 'private-lan',
      useFallbackCandidateType: false,
      staticLabel: 'LAN',
    },
    {
      isRelayCandidate: false,
      hasIpAddress: true,
      ipClass: 'generic-ipv6',
      useFallbackCandidateType: false,
      staticLabel: 'IPv6',
    },
    {
      isRelayCandidate: false,
      hasIpAddress: true,
      ipClass: 'public-ipv4',
      useFallbackCandidateType: false,
      staticLabel: 'IPv4',
    },
  ]);

const PRIVATE_172_REGEX = /^172\.(1[6-9]|2\d|3[01])\./;

export interface MacRwIcePathLabelHotInput {
  readonly localIp: string | null;
  readonly remoteIp: string | null;
  readonly candidateType: string | null;
  readonly remoteCandidateType: string | null;
}

interface ClassifiedMacRwIcePathFacts {
  readonly isRelayCandidate: boolean;
  readonly hasIpAddress: boolean;
  readonly ipClass: MacRwIceIpClass;
  readonly fallbackCandidateType: string | null;
}

export const MAC_RW_ICE_PATH_LABEL_CHIPS: CompositeChip<
  readonly MacRwIcePathLabelRow[],
  MacRwIcePathLabelHotInput,
  string | null
> = bindTypedChips(
  'mac_remote_window.ice_path_label.chips',
  'ice_pair_address_facts',
  'ice_pair_path_label',
  [
    chip<
      readonly MacRwIcePathLabelRow[],
      MacRwIcePathLabelHotInput,
      ClassifiedMacRwIcePathFacts
    >(
      'extract_ice_pair_network_traits',
      'ice_pair_address_facts',
      'classified_ice_pair_traits',
      'Pure',
      (_table, input) => {
        const isRelayCandidate =
          input.candidateType === 'relay' || input.remoteCandidateType === 'relay';
        const ip = (input.remoteIp || input.localIp || '').trim().toLowerCase();
        if (!ip) {
          return {
            isRelayCandidate,
            hasIpAddress: false,
            ipClass: 'public-ipv4',
            fallbackCandidateType: input.candidateType || null,
          };
        }
        const ipClass: MacRwIceIpClass =
          ip.startsWith('fd7a:115c:a1e0:') || ip.startsWith('fd7a:')
            ? 'tailscale-ipv6'
            : TAILSCALE_CGNAT_REGEX.test(ip)
              ? 'tailscale-ipv4'
              : ip.startsWith('192.168.') || ip.startsWith('10.') || PRIVATE_172_REGEX.test(ip)
                ? 'private-lan'
                : ip.includes(':')
                  ? 'generic-ipv6'
                  : 'public-ipv4';
        return {
          isRelayCandidate,
          hasIpAddress: true,
          ipClass,
          fallbackCandidateType: input.candidateType || null,
        };
      },
    ),
    chip<
      readonly MacRwIcePathLabelRow[],
      ClassifiedMacRwIcePathFacts,
      string | null
    >(
      'decide_ice_pair_path_label',
      'classified_ice_pair_traits',
      'ice_pair_path_label',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isRelayCandidate === facts.isRelayCandidate
            && (
              candidate.hasIpAddress === undefined
              || candidate.hasIpAddress === facts.hasIpAddress
            )
            && (candidate.ipClass === undefined || candidate.ipClass === facts.ipClass),
        );
        return row.useFallbackCandidateType
          ? facts.fallbackCandidateType
          : row.staticLabel;
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Mac Remote Window Transport Recovery Policy
//    Chip Spec §2.1 Cold Slot = readonly MacRwTransportRecoveryRow[]
// ---------------------------------------------------------------------------

export type MacRwTransportRecoveryAction =
  | 'noop'
  | 'request-targets'
  | 'restart-stream'
  | 'surface-transport-error';

export interface MacRwTransportRecoveryRow {
  readonly statusClass: 'connected' | 'error' | 'other';
  readonly userStopped: boolean | undefined;
  readonly needsTargetCatalogReload: boolean | undefined;
  readonly needsDeadStreamRestart: boolean | undefined;
  readonly canSurfaceTransportError: boolean | undefined;
  readonly action: MacRwTransportRecoveryAction;
  readonly allowRouteMemoryReset: boolean;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowTransportRecoveryPolicy
export const MAC_RW_TRANSPORT_RECOVERY_TABLE: readonly MacRwTransportRecoveryRow[] =
  Object.freeze([
    {
      statusClass: 'other',
      userStopped: undefined,
      needsTargetCatalogReload: undefined,
      needsDeadStreamRestart: undefined,
      canSurfaceTransportError: undefined,
      action: 'noop',
      allowRouteMemoryReset: false,
    },
    {
      statusClass: 'connected',
      userStopped: true,
      needsTargetCatalogReload: undefined,
      needsDeadStreamRestart: undefined,
      canSurfaceTransportError: undefined,
      action: 'noop',
      allowRouteMemoryReset: false,
    },
    {
      statusClass: 'connected',
      userStopped: false,
      needsTargetCatalogReload: true,
      needsDeadStreamRestart: undefined,
      canSurfaceTransportError: undefined,
      action: 'request-targets',
      allowRouteMemoryReset: true,
    },
    {
      statusClass: 'connected',
      userStopped: false,
      needsTargetCatalogReload: false,
      needsDeadStreamRestart: true,
      canSurfaceTransportError: undefined,
      action: 'restart-stream',
      allowRouteMemoryReset: true,
    },
    {
      statusClass: 'connected',
      userStopped: false,
      needsTargetCatalogReload: false,
      needsDeadStreamRestart: false,
      canSurfaceTransportError: undefined,
      action: 'noop',
      allowRouteMemoryReset: true,
    },
    {
      statusClass: 'error',
      userStopped: true,
      needsTargetCatalogReload: undefined,
      needsDeadStreamRestart: undefined,
      canSurfaceTransportError: undefined,
      action: 'noop',
      allowRouteMemoryReset: false,
    },
    {
      statusClass: 'error',
      userStopped: false,
      needsTargetCatalogReload: undefined,
      needsDeadStreamRestart: undefined,
      canSurfaceTransportError: true,
      action: 'surface-transport-error',
      allowRouteMemoryReset: false,
    },
    {
      statusClass: 'error',
      userStopped: false,
      needsTargetCatalogReload: undefined,
      needsDeadStreamRestart: undefined,
      canSurfaceTransportError: false,
      action: 'noop',
      allowRouteMemoryReset: false,
    },
  ]);

export interface MacRwTransportRecoveryHotInput {
  readonly nextStatus?: string | null;
  readonly userStopped: boolean;
  readonly phase: MacRemoteWindowPhase;
  readonly hasActiveTarget: boolean;
  readonly hasPeerConnection: boolean;
  readonly peerConnectionState?: string | null;
  readonly peerIceConnectionState?: string | null;
  readonly routeState: string;
}

interface ClassifiedMacRwTransportRecoveryFacts {
  readonly statusClass: 'connected' | 'error' | 'other';
  readonly userStopped: boolean;
  readonly needsTargetCatalogReload: boolean;
  readonly needsDeadStreamRestart: boolean;
  readonly canSurfaceTransportError: boolean;
  readonly routeMemoryResetEligible: boolean;
}

export interface MacRwTransportRecoveryOutput {
  readonly action: MacRwTransportRecoveryAction;
  readonly resetRouteMemory: boolean;
}

export const MAC_RW_TRANSPORT_RECOVERY_CHIPS: CompositeChip<
  readonly MacRwTransportRecoveryRow[],
  MacRwTransportRecoveryHotInput,
  MacRwTransportRecoveryOutput
> = bindTypedChips(
  'mac_remote_window.transport_recovery.chips',
  'transport_status_transition_facts',
  'transport_recovery_plan',
  [
    chip<
      readonly MacRwTransportRecoveryRow[],
      MacRwTransportRecoveryHotInput,
      ClassifiedMacRwTransportRecoveryFacts
    >(
      'classify_transport_recovery_facts',
      'transport_status_transition_facts',
      'classified_transport_recovery_facts',
      'Pure',
      (_table, input) => {
        const statusClass: 'connected' | 'error' | 'other' =
          input.nextStatus === 'connected'
            ? 'connected'
            : input.nextStatus === 'error'
              ? 'error'
              : 'other';
        const peerDeadOrMissing =
          !input.hasPeerConnection
          || input.peerConnectionState === 'failed'
          || input.peerConnectionState === 'closed'
          || input.peerIceConnectionState === 'failed'
          || input.peerIceConnectionState === 'closed';
        return {
          statusClass,
          userStopped: input.userStopped,
          needsTargetCatalogReload:
            input.phase === 'loading-targets'
            || (input.phase === 'error' && !input.hasActiveTarget),
          needsDeadStreamRestart:
            input.hasActiveTarget
            && (
              input.phase === 'error'
              || input.phase === 'connecting'
              || input.phase === 'streaming'
            )
            && peerDeadOrMissing,
          canSurfaceTransportError:
            !input.hasPeerConnection && input.phase !== 'streaming',
          routeMemoryResetEligible:
            input.routeState === 'IDLE' || input.routeState === 'FAILED_EXHAUSTED',
        };
      },
    ),
    chip<
      readonly MacRwTransportRecoveryRow[],
      ClassifiedMacRwTransportRecoveryFacts,
      MacRwTransportRecoveryOutput
    >(
      'decide_transport_recovery_action',
      'classified_transport_recovery_facts',
      'transport_recovery_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.statusClass === facts.statusClass
            && (
              candidate.userStopped === undefined
              || candidate.userStopped === facts.userStopped
            )
            && (
              candidate.needsTargetCatalogReload === undefined
              || candidate.needsTargetCatalogReload === facts.needsTargetCatalogReload
            )
            && (
              candidate.needsDeadStreamRestart === undefined
              || candidate.needsDeadStreamRestart === facts.needsDeadStreamRestart
            )
            && (
              candidate.canSurfaceTransportError === undefined
              || candidate.canSurfaceTransportError === facts.canSurfaceTransportError
            ),
        );
        return {
          action: row.action,
          resetRouteMemory:
            row.allowRouteMemoryReset && facts.routeMemoryResetEligible,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Mac Remote Window Stream Start Execution Mode Policy
//    Chip Spec §2.1 Cold Slot = readonly MacRwStreamStartModeRow[]
// ---------------------------------------------------------------------------

export type MacRwStreamStartExecutionMode =
  | 'reject-op-disabled'
  | 'local-atlas-crop-switch'
  | 'hot-switch-desktop-target'
  | 'cold-start-v2';

export interface MacRwStreamStartModeRow {
  readonly opPermitted: boolean;
  readonly canLocalAtlasCropSwitch: boolean | undefined;
  readonly canHotSwitchDesktop: boolean | undefined;
  readonly mode: MacRwStreamStartExecutionMode;
}

// @table:decisions module=mac_remote_window_client_chips object=MacRemoteWindowStreamStartModePolicy
export const MAC_RW_STREAM_START_MODE_TABLE: readonly MacRwStreamStartModeRow[] =
  Object.freeze([
    {
      opPermitted: false,
      canLocalAtlasCropSwitch: undefined,
      canHotSwitchDesktop: undefined,
      mode: 'reject-op-disabled',
    },
    {
      opPermitted: true,
      canLocalAtlasCropSwitch: true,
      canHotSwitchDesktop: undefined,
      mode: 'local-atlas-crop-switch',
    },
    {
      opPermitted: true,
      canLocalAtlasCropSwitch: false,
      canHotSwitchDesktop: true,
      mode: 'hot-switch-desktop-target',
    },
    {
      opPermitted: true,
      canLocalAtlasCropSwitch: false,
      canHotSwitchDesktop: false,
      mode: 'cold-start-v2',
    },
  ]);

export interface MacRwStreamStartModeHotInput {
  readonly opPermitted: boolean;
  readonly takeover: boolean;
  readonly phase: MacRemoteWindowPhase;
  readonly hasStreamId: boolean;
  readonly hasPeerConnection: boolean;
  readonly targetIsDesktopDisplay: boolean;
  readonly effectiveSelectedCount: number;
  readonly targetInTiledSlots: boolean;
  readonly isAppStream: boolean;
  readonly wantFullscreenApp: boolean;
  readonly snapshotSelectedCount: number;
  readonly hasPrevTarget: boolean;
  readonly targetChangedFromPrev: boolean;
  readonly targetWindowIsDisplayPrefix: boolean;
  readonly prevWindowIsDisplayPrefix: boolean;
}

interface ClassifiedMacRwStreamStartModeFacts {
  readonly opPermitted: boolean;
  readonly canLocalAtlasCropSwitch: boolean;
  readonly canHotSwitchDesktop: boolean;
}

export const MAC_RW_STREAM_START_MODE_CHIPS: CompositeChip<
  readonly MacRwStreamStartModeRow[],
  MacRwStreamStartModeHotInput,
  MacRwStreamStartExecutionMode
> = bindTypedChips(
  'mac_remote_window.stream_start_mode.chips',
  'stream_start_transition_facts',
  'stream_start_execution_mode',
  [
    chip<
      readonly MacRwStreamStartModeRow[],
      MacRwStreamStartModeHotInput,
      ClassifiedMacRwStreamStartModeFacts
    >(
      'classify_stream_start_transition_facts',
      'stream_start_transition_facts',
      'classified_stream_start_mode_facts',
      'Pure',
      (_table, input) => {
        const liveStreamingWithPeer =
          !input.takeover
          && input.phase === 'streaming'
          && input.hasStreamId
          && input.hasPeerConnection;
        return {
          opPermitted: input.opPermitted,
          canLocalAtlasCropSwitch:
            liveStreamingWithPeer
            && !input.targetIsDesktopDisplay
            && input.effectiveSelectedCount <= 1
            && input.targetInTiledSlots,
          canHotSwitchDesktop:
            liveStreamingWithPeer
            && !input.isAppStream
            && !input.wantFullscreenApp
            && input.snapshotSelectedCount === 0
            && input.hasPrevTarget
            && input.targetChangedFromPrev
            && input.targetIsDesktopDisplay
            && !input.targetWindowIsDisplayPrefix
            && !input.prevWindowIsDisplayPrefix,
        };
      },
    ),
    chip<
      readonly MacRwStreamStartModeRow[],
      ClassifiedMacRwStreamStartModeFacts,
      MacRwStreamStartExecutionMode
    >(
      'decide_stream_start_execution_mode',
      'classified_stream_start_mode_facts',
      'stream_start_execution_mode',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.opPermitted === facts.opPermitted
            && (
              candidate.canLocalAtlasCropSwitch === undefined
              || candidate.canLocalAtlasCropSwitch === facts.canLocalAtlasCropSwitch
            )
            && (
              candidate.canHotSwitchDesktop === undefined
              || candidate.canHotSwitchDesktop === facts.canHotSwitchDesktop
            ),
        ).mode,
    ),
  ],
);
