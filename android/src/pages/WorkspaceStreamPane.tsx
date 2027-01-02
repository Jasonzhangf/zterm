import { MEMBER_CHECKS, HOST_DISPLAY, PREPARATION, CONTROL_RECOVER_POLICY, TARGETS_TIMEOUT_POLICY } from './WorkspaceStreamPane.tables.generated';
// @policy-pep
import { decideWorkspaceExact, decideWorkspaceStreamMember } from '@zterm/shared/workspace/workspace-policy-wasm';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  buildMediaSourceKey,
  encoderBudgetConflictSignalChannel,
  globalDecodedFrameSourceHub,
  globalRenderPortRegistry,
  isDesktopDisplayTarget,
  nativeImeInsetsChangeSignalChannel,
  sessionSemanticOwnersMatch,
  type EncoderBudgetConflictSignalPayload,
} from '@zterm/shared';
import type { WorkspaceLayoutConflict } from '../hooks/useWorkspaceEditor';
import type { RemoteWindowOverlayProps } from '../lib/plugin-remote-window/remote-window-contract';
import type { WorkspacePreparation } from '../lib/remote-window-message-runtime';
import type { RemoteWindowStreamTargetManifest, WorkspaceContent } from '../lib/types';
import { resolveWorkspaceHostByConnectionRef } from '../lib/workspace-persistence';
import { resolveCanonicalMachineGroupKey } from '../lib/workspace-composition';
import { subscribeNativeForegroundResume, subscribeNativeNetworkChange } from '../lib/native-lifecycle-channel';
import { recordClientFailureTelemetry } from '../lib/client-failure-telemetry';
import type { TerminalPageProps } from './terminal-page-types';
import { readHarmonyDeviceProfile, subscribeHarmonyDeviceProfile } from '../lib/harmony-continuation';
import { hasDirectIpEndpoint } from '../lib/network-target';
import {
  decideVirtualDisplayTargetSizeAction,
  type VirtualDisplayResizeSource,
  type VirtualDisplayTargetSizeAction,
  type VirtualDisplayTargetSizeSource,
} from '../lib/harmony-continuation-policy';
import {
  computeAdaptiveVirtualDisplaySize,
  isMobileSoftKeyboardActive,
  isWorkspaceVirtualDisplayTarget,
  measureStreamContainerViewport,
  resolveActiveSoftKeyboardInsetPx,
  resolveWorkspaceStreamTarget,
  resolveWorkspaceVirtualDisplaySize,
  type SavedApplication,
  type WorkspaceStreamTargetKind,
} from './workspace-stream-target';

const VIRTUAL_DISPLAY_IME_SETTLE_MS = 800;

const NON_TRANSPORT_CATALOG_ERROR_MARKERS = [
  '当前主机没有可用的应用窗口',
  '分区窗口类型与位置不匹配',
  '无法读取主机的串流窗口列表',
  '主机返回的串流窗口列表格式错误',
  'remote_window_catalog_unavailable',
  'remote_window_catalog_invalid',
  'WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE',
  'Windows 当前已锁屏',
] as const;

function resolveClientVirtualDisplayTarget(input: {
  readonly targets: readonly RemoteWindowStreamTargetManifest[];
  readonly resolvedTarget: RemoteWindowStreamTargetManifest | null;
  readonly kind: WorkspaceStreamTargetKind;
  readonly grouped: boolean;
  readonly hasExplicitSize: boolean;
  readonly isDetachedFloatingHost: boolean;
  readonly imeActive: boolean;
  readonly withinImeSettleWindow: boolean;
  readonly source: VirtualDisplayTargetSizeSource;
}): { readonly target: RemoteWindowStreamTargetManifest | null; readonly action: VirtualDisplayTargetSizeAction } {
  const { targets, resolvedTarget, kind, grouped, hasExplicitSize, isDetachedFloatingHost, imeActive, withinImeSettleWindow, source } = input;
  const isAutoBrowser = resolvedTarget?.videoTarget.windowId === 'browser:auto';
  const isVirtualDisplay = Boolean(resolvedTarget && isWorkspaceVirtualDisplayTarget(resolvedTarget));
  const eligibleVirtual = Boolean(
    resolvedTarget
    && ((kind === 'host-browser' && (isAutoBrowser || isVirtualDisplay)) || (kind === 'stream' && isVirtualDisplay)),
  );
  const action = decideVirtualDisplayTargetSizeAction({
    isVirtualDisplay: eligibleVirtual,
    grouped,
    hasExplicitSize,
    isDetachedFloatingHost,
    imeActive,
    withinImeSettleWindow,
    source,
  });
  if (action !== 'adapt-to-container' || !resolvedTarget) {
    return { target: resolvedTarget, action };
  }
  const virtualTemplates = targets.filter(isWorkspaceVirtualDisplayTarget);
  if (virtualTemplates.length !== 1) {
    return { target: resolvedTarget, action: 'keep-target' };
  }
  const profile = readHarmonyDeviceProfile();
  const container = measureStreamContainerViewport(undefined, {
    keyboardInsetPx: resolveActiveSoftKeyboardInsetPx(),
  });
  const nextSize = computeAdaptiveVirtualDisplaySize(container.width, container.height, profile.deviceType);
  const nextTarget = (isVirtualDisplay
    && resolvedTarget.videoTarget.windowBoundsTopLeftPx?.width === nextSize.width
    && resolvedTarget.videoTarget.windowBoundsTopLeftPx?.height === nextSize.height)
    ? resolvedTarget
    : (resolveWorkspaceVirtualDisplaySize(
        virtualTemplates[0]!,
        nextSize,
        resolvedTarget.adaptedAppTarget ?? (isAutoBrowser ? resolvedTarget : null),
      ) ?? resolvedTarget);
  return { target: nextTarget, action };
}

type Launch = NonNullable<TerminalPageProps['pendingStreamLaunchIntent']>;
type Props = Pick<TerminalPageProps, 'workspaceControls' | 'workspaceHosts' | 'onPrepareStreamHost' |
  'renderRemoteWindow' | 'onRequestRemoteWindowStreamStart' | 'onStreamLaunchIntentConsumed'> & {
  slot: string;
  isDetachedFloatingHost?: boolean;
  detachedToFloating?: boolean;
  atlasTargets?: string[];
  atlasBindings?: SavedApplication[];
  atlasKinds?: WorkspaceStreamTargetKind[];
  atlasSlots?: number[];
  atlasFocus?: string;
  atlasPrimaryRefs?: string[];
  workspaceCandidate?: boolean;
  onSingleWindowMode?: (active: boolean) => void;
  onWorkspacePrepared?: WorkspacePreparation;
  onWorkspaceFailure?: (message: string, conflict?: WorkspaceLayoutConflict) => void;
  onWorkspaceReady?: () => void;
  onAcceptSupportedGroup?: (
    group: import('@zterm/shared').RemoteWindowActiveEncoderGroup,
    targets: readonly RemoteWindowStreamTargetManifest[],
  ) => void;
  onSharedGroupMembersChanged?: (
    members: readonly import('@zterm/shared').RemoteWindowActiveEncoderGroupMember[],
    targets: readonly RemoteWindowStreamTargetManifest[],
  ) => void;
  consumePendingJoinGroupId?: () => string | undefined;
  content: Exclude<WorkspaceContent, { kind: 'tui' }>;
  overlay: RemoteWindowOverlayProps;
  select: () => void;
};


export const WORKSPACE_STREAM_SELECTION = MEMBER_CHECKS.flatMap(({ issue, check }) => [
  { issue, check, accept: true, op: 'bind' as const },
  { issue, check, accept: false, op: 'reject' as const },
]);


function resolveGroup(targets: RemoteWindowStreamTargetManifest[], ids: string[], slots: number[],
  kinds: WorkspaceStreamTargetKind[], bindings: SavedApplication[]) {
const reserved = new Set(ids.filter((id, i) => {
    const matched = resolveWorkspaceStreamTarget(targets.filter(t => t.streamTargetId === id), id, kinds[i], bindings[i]);
    return matched?.streamTargetId === id && matched.videoTarget.isOnScreen !== false;
  }));
const refs: string[] = [];
const activeSlots: number[] = [];
if ((kinds.length !== ids.length)) throw new Error('分区窗口类型与位置不匹配，请重新选择');
{
  const windows: RemoteWindowStreamTargetManifest[] = [];
  const hostHasMultiWindow = targets.some(item => item.workspaceAtlas === true);
  const hostHasPositions = targets.some(item => item.workspaceAtlasSlots === true);
  const display = decideWorkspaceExact(HOST_DISPLAY, { multi: hostHasMultiWindow, positions: hostHasPositions });
    if ((display.mode === 'reject')) throw new Error(display.issue);
  flowLabel1: for (const [index, id] of ids.entries()) {
      const kind = kinds[index];
      const target = resolveWorkspaceStreamTarget(targets, id, kind, bindings[index], reserved);
            if ((!target)) continue flowLabel1;
      const facts = {
        target: target!,
        targetIsDesktop: isDesktopDisplayTarget(target!),
        index,
        count: ids.length,
        slots,
        previous: windows,
        kind,
        mode: display.mode,
      };
      for (const [checkIndex, check] of MEMBER_CHECKS.entries()) {
        const plan = decideWorkspaceStreamMember(WORKSPACE_STREAM_SELECTION, {
          ...facts,
          checkIndex,
          issue: check.issue,
        });
        if ((plan.op === 'reject')) { throw new Error(`第 ${slots[index] ?? '?'} 格：${plan.issue}`); }
      }
      windows.push(target!);
      reserved.add(target!.streamTargetId);
      activeSlots.push(slots[index]);
      refs.push(id);
    }
  return { windows, refs, activeSlots, mode: windows.length === 1 ? 'solo' as const : display.mode };
}
}


export function WorkspaceStreamPane(props: Props) {
  const { content, atlasTargets } = props;
  const [attempt, setAttempt] = useState(0);
  // Decode scope depends ONLY on source identity, never on panel container slot position.
  const ids = atlasTargets ?? [content.targetRef];
  const kinds = props.atlasKinds ?? ids.map(() => content.kind);
  const canonicalHostKey = resolveCanonicalMachineGroupKey(content.connectionRef, props.workspaceHosts);
  const sourceScope = JSON.stringify([
    canonicalHostKey,
    kinds.length,
    ids.map((id, index) => [id, kinds[index]]).sort(),
    ids.length === 1 ? (content.virtualDisplaySizeMode ?? 'adaptive') : 'atlas',
  ]);
  const containerKind = ids.length > 1 ? 'split-panel' : 'tab-panel';
  useEffect(() => {
    const portId = `android-slot:${props.slot}`;
    globalRenderPortRegistry.attachPort(portId, sourceScope, containerKind);
    return () => {
      globalRenderPortRegistry.detachPort(portId);
    };
  }, [containerKind, props.slot, sourceScope]);
  const key = JSON.stringify([sourceScope, attempt]);
  return <WorkspaceStreamSelection key={key} {...props} atlasTargets={ids} atlasKinds={kinds} canonicalHostKey={canonicalHostKey}
    retry={() => setAttempt(value => value + 1)} retrying={attempt > 0} />;
}

function WorkspaceStreamSelection({ slot, content, overlay, isDetachedFloatingHost = false, detachedToFloating = false, atlasTargets, atlasFocus, atlasPrimaryRefs, atlasSlots, atlasKinds, workspaceControls = [], workspaceHosts = [],
  atlasBindings, workspaceCandidate, onWorkspaceFailure, onWorkspaceReady, onWorkspacePrepared, onSingleWindowMode,
  onAcceptSupportedGroup, onSharedGroupMembersChanged, consumePendingJoinGroupId,
  onPrepareStreamHost, renderRemoteWindow, onRequestRemoteWindowStreamStart, onStreamLaunchIntentConsumed, select, canonicalHostKey,
  retry, retrying }: Props & { atlasTargets: string[]; atlasKinds: WorkspaceStreamTargetKind[]; canonicalHostKey: string; retry: () => void; retrying: boolean }) {
const members = useRef(atlasTargets).current;
const kinds = useRef(atlasKinds).current;
const slots = useRef(atlasSlots ?? []).current;
const streamOwner = useRef<string | null>(null);
const primary = useRef(content.targetRef).current;
const bindings = useRef<SavedApplication[]>(atlasBindings ?? [content]).current;
const grouped = members.length !== 1;
const hasExplicitVirtualSize = Boolean(content.explicitVirtualSize || content.virtualDisplaySizeMode === 'manual');
const floatingDetached = Boolean(isDetachedFloatingHost || detachedToFloating);
const host = resolveWorkspaceHostByConnectionRef(workspaceHosts, content.connectionRef);
const controls = workspaceControls.filter(item => host && sessionSemanticOwnersMatch(host, item));
const incoming = retrying ? null : overlay.pendingStreamLaunchIntent;
const explicitLaunchRef = useRef<boolean>(
  Boolean(hasExplicitVirtualSize || (!grouped && !workspaceCandidate && incoming && incoming.target.streamTargetId === content.targetRef)),
);
const [launch, setLaunch] = useState<Launch | null>(() => !grouped && !workspaceCandidate && incoming && incoming.target.streamTargetId === content.targetRef
    && controls.some(item => item.id === incoming.sessionId) ? incoming : null);
const [group, setGroup] = useState<ReturnType<typeof resolveGroup>>();
const shared = group?.mode === 'atlas' ? group.windows : undefined;
const singleWindow = group?.mode === 'single';
const reportMode = useRef(onSingleWindowMode);
useLayoutEffect(() => { reportMode.current = onSingleWindowMode; }, [onSingleWindowMode]);
useLayoutEffect(() => (!singleWindow) ? undefined : (() => {
reportMode.current?.(true);
return () => reportMode.current?.(false);
})(), [singleWindow]);
const [pendingId, setPendingId] = useState<string | null>(null);
const [registrationExpired, setRegistrationExpired] = useState(false);
const [error, setError] = useState('');
const [initialTargetsRetryTick, setInitialTargetsRetryTick] = useState(0);
const initialTargetsRecoveryAttemptRef = useRef(0);
const triggerControlRecoverRef = useRef<(forceReconnect?: boolean) => void>(() => undefined);
const boundSession = controls.find(item => item.id === (launch?.sessionId ?? pendingId));
const fallbackConnectedControl = !workspaceCandidate ? controls.find(item => item.state === 'connected') : undefined;
const session = boundSession
    ?? (!pendingId && !launch ? controls.find(item => item.state === 'connected') : undefined)
    ?? fallbackConnectedControl;
const connectedId = session?.state === 'connected' ? session.id : null;
const pendingError = !launch && (session?.state === 'error' || session?.state === 'disconnected' || session?.state === 'closed')
    && (session.lastError?.trim() || '主机连接已中断');
const imeActive = isMobileSoftKeyboardActive(overlay);
const imeActiveRef = useRef(imeActive);
const nativeImeActiveRef = useRef(false);
const lastImeActiveAtRef = useRef(imeActive ? Date.now() : 0);
const pendingProfileResizeRef = useRef(false);
const flushProfileResizeRef = useRef<(() => void) | null>(null);
const prevImeActiveRef = useRef(imeActive);
imeActiveRef.current = imeActive;
const isImeNow = () => imeActiveRef.current || nativeImeActiveRef.current || isMobileSoftKeyboardActive(overlay);
useEffect(() => {
  const transitionedToClosed = prevImeActiveRef.current && !imeActive;
  prevImeActiveRef.current = imeActive;
  imeActive && (lastImeActiveAtRef.current = Date.now());
  transitionedToClosed && (lastImeActiveAtRef.current = Date.now());
  const shouldScheduleFlush = !imeActive && pendingProfileResizeRef.current;
  const flushTimer = shouldScheduleFlush
    ? window.setTimeout(() => {
      const canFlush = mounted.current && pendingProfileResizeRef.current && !isImeNow();
      canFlush && (pendingProfileResizeRef.current = false, flushProfileResizeRef.current?.());
    }, VIRTUAL_DISPLAY_IME_SETTLE_MS + 50)
    : null;
  return () => {
    void (flushTimer !== null && window.clearTimeout(flushTimer));
  };
}, [imeActive]);
useEffect(() => {
  return nativeImeInsetsChangeSignalChannel.subscribe(({ bottomPx }) => {
    const wasActive = nativeImeActiveRef.current;
    nativeImeActiveRef.current = bottomPx > 0;
    (bottomPx > 0 || wasActive) && (lastImeActiveAtRef.current = Date.now());
  });
}, []);
const requested = useRef<string | null>(null);
const catalogTargetsRef = useRef<readonly RemoteWindowStreamTargetManifest[]>([]);
const activeStartStreamIdRef = useRef<string | null>(null);
const latestConflictRef = useRef<EncoderBudgetConflictSignalPayload | null>(null);
const requestTargets = overlay.requestTargets;
useEffect(() => (!workspaceCandidate) ? undefined : (encoderBudgetConflictSignalChannel.subscribe((detail) => {
            if ((detail && detail.failedStreamId === activeStartStreamIdRef.current)) latestConflictRef.current = detail;
    })), [workspaceCandidate]);
useEffect(() => (launch || connectedId || !host || error) ? undefined : (() => {
try {
      const id = requested.current ?? onPrepareStreamHost?.(host);
      if ((!id)) { throw new Error('无法建立主机连接'); }
      requested.current = id;
      setPendingId(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法连接主机');
    }
})(), [host, connectedId, launch, error, onPrepareStreamHost]);
const awaitingRegistration = Boolean(pendingId && !launch && !session);
useEffect(() => (!awaitingRegistration) ? undefined : (() => {
setRegistrationExpired(false);
const timer = window.setTimeout(() => setRegistrationExpired(true), 12000);
return () => window.clearTimeout(timer);
})(), [awaitingRegistration, pendingId]);
const initialTargetsPolicy = decideWorkspaceExact(TARGETS_TIMEOUT_POLICY, { scope: 'initial' });
const INITIAL_TARGETS_REQUEST_TIMEOUT_MS = initialTargetsPolicy.timeoutMs;
const INITIAL_TARGETS_MAX_AUTO_RECOVERIES = initialTargetsPolicy.maxAutoRecoveries;
const INITIAL_TARGETS_RETRY_DELAY_MS = initialTargetsPolicy.retryDelayMs;
useEffect(() => {
  initialTargetsRecoveryAttemptRef.current = 0;
}, [launch, canonicalHostKey]);
useEffect(() => (launch || !connectedId || error || !requestTargets) ? undefined : (() => {
let current = true;
let timeoutId: number | null = null;
let retryTimerId: number | null = null;
const timeoutPromise = new Promise<never>((_resolve, reject) => {
  timeoutId = window.setTimeout(() => reject(new Error('读取主机窗口超时')), INITIAL_TARGETS_REQUEST_TIMEOUT_MS);
});
void Promise.race([requestTargets(connectedId), timeoutPromise]).then(({ targets }) => (!current || !mounted.current) ? undefined : (() => {
initialTargetsRecoveryAttemptRef.current = 0;
catalogTargetsRef.current = targets;
const selection = grouped ? resolveGroup(targets, members, slots, kinds, bindings) : undefined;
const baseTarget = selection ? selection.windows[selection.refs.indexOf(primary)] ?? selection.windows[0]
        : resolveWorkspaceStreamTarget(targets, primary, kinds[0], bindings[0]);
const target = resolveClientVirtualDisplayTarget({
  targets,
  resolvedTarget: baseTarget,
  kind: kinds[0],
  grouped,
  hasExplicitSize: hasExplicitVirtualSize,
  isDetachedFloatingHost: floatingDetached,
  imeActive: isImeNow(),
  withinImeSettleWindow: lastImeActiveAtRef.current > 0 && (Date.now() - lastImeActiveAtRef.current) < VIRTUAL_DISPLAY_IME_SETTLE_MS,
  source: 'initial',
}).target;
if ((!target)) throw new Error('当前主机没有可用的应用窗口，请打开应用后重试');
setGroup(selection);
setLaunch({ nonce: Date.now(), sessionId: connectedId, target });
})()).catch(cause => {
      if (!current || !mounted.current) return;
      const errMessage = cause instanceof Error ? cause.message : '无法读取主机窗口';
      const deterministicCatalogError = NON_TRANSPORT_CATALOG_ERROR_MARKERS.some((marker) => errMessage.includes(marker));
      if (errMessage.includes('超时') || /timeout/i.test(errMessage)) {
        recordClientFailureTelemetry({
          trigger: 'connect-timeout',
          targetHostId: host?.relayHostId || host?.daemonHostId,
          targetHostName: host?.name,
          reason: errMessage,
          extra: { grouped },
        });
      }
      const canAutoRecover = !workspaceCandidate
        && Boolean(host)
        && Boolean(onPrepareStreamHost)
        && !deterministicCatalogError
        && initialTargetsRecoveryAttemptRef.current < INITIAL_TARGETS_MAX_AUTO_RECOVERIES;
      if (canAutoRecover) {
        initialTargetsRecoveryAttemptRef.current += 1;
        triggerControlRecoverRef.current(true);
        retryTimerId = window.setTimeout(() => {
          retryTimerId = null;
          mounted.current && setInitialTargetsRetryTick((n) => n + 1);
        }, INITIAL_TARGETS_RETRY_DELAY_MS);
        return;
      }
      setError(errMessage);
    }).finally(() => {
      timeoutId !== null && (window.clearTimeout(timeoutId), timeoutId = null);
    });
return () => {
  current = false;
  timeoutId !== null && (window.clearTimeout(timeoutId), timeoutId = null);
  retryTimerId !== null && (window.clearTimeout(retryTimerId), retryTimerId = null);
};
})(), [bindings, connectedId, floatingDetached, hasExplicitVirtualSize, error, grouped, host, initialTargetsRetryTick, kinds, launch, members, onPrepareStreamHost, primary, requestTargets, slots, workspaceCandidate]);
const savedFocus = atlasFocus ?? content.targetRef;
const currentMember = group?.windows[group.refs.indexOf(savedFocus)] ?? launch?.target;
const focus = currentMember?.streamTargetId ?? savedFocus;
const livePrimaryTargetIds = useMemo(() => {
  const refs = atlasPrimaryRefs?.length ? atlasPrimaryRefs : [savedFocus];
  const mapped = refs
    .map((ref) => {
      const idx = group ? group.refs.indexOf(ref) : -1;
      return idx >= 0 ? group!.windows[idx]!.streamTargetId : ref;
    })
    .filter((id): id is string => Boolean(id));
  return Array.from(new Set(mapped));
}, [atlasPrimaryRefs, savedFocus, group]);
const focused = singleWindow ? currentMember : undefined;
const savedRef = (id: string) => group ? group.refs[group.windows.findIndex(item => item.streamTargetId === id)] : primary;
const [notice, setNotice] = useState('');
useEffect(() => {
  const canAdapt = !grouped && !workspaceCandidate && !hasExplicitVirtualSize && !floatingDetached && Boolean(launch) && Boolean(connectedId) && Boolean(launch && isWorkspaceVirtualDisplayTarget(launch.target));
  let timer: number | null = null;
  let lastSource: VirtualDisplayResizeSource = 'window-resize';
  const applyResize = (source: VirtualDisplayResizeSource) => {
    timer = null;
    const nowIme = isImeNow();
    const withinSettle = lastImeActiveAtRef.current > 0
      && (Date.now() - lastImeActiveAtRef.current) < VIRTUAL_DISPLAY_IME_SETTLE_MS;
    const targets = catalogTargetsRef.current;
    const resolved = mounted.current && targets.length > 0 && launch
      ? resolveClientVirtualDisplayTarget({
          targets,
          resolvedTarget: launch.target,
          kind: kinds[0],
          grouped: false,
          hasExplicitSize: hasExplicitVirtualSize,
          isDetachedFloatingHost: floatingDetached,
          imeActive: nowIme,
          withinImeSettleWindow: withinSettle,
          source,
        })
      : { target: null, action: 'keep-target' as const };
    const shouldDefer = resolved.action === 'defer-until-ime-close';
    shouldDefer && (pendingProfileResizeRef.current = true);
    const next = resolved.action === 'adapt-to-container' ? resolved.target : null;
    void (next && launch && connectedId && next.streamTargetId !== launch.target.streamTargetId
      && (pendingProfileResizeRef.current = false, setLaunch({ nonce: Date.now(), sessionId: connectedId, target: next })));
  };
  flushProfileResizeRef.current = canAdapt ? () => applyResize('device-profile') : null;
  const unsub = canAdapt
    ? subscribeHarmonyDeviceProfile((_profile, source) => {
      const nowIme = isImeNow();
      const withinSettle = lastImeActiveAtRef.current > 0
        && (Date.now() - lastImeActiveAtRef.current) < VIRTUAL_DISPLAY_IME_SETTLE_MS;
      const preview = resolveClientVirtualDisplayTarget({
        targets: catalogTargetsRef.current,
        resolvedTarget: launch?.target ?? null,
        kind: kinds[0],
        grouped: false,
        hasExplicitSize: hasExplicitVirtualSize,
        isDetachedFloatingHost: floatingDetached,
        imeActive: nowIme,
        withinImeSettleWindow: withinSettle,
        source,
      });
      void (preview.action === 'defer-until-ime-close' && (pendingProfileResizeRef.current = true));
      lastSource = source;
      void (timer !== null && window.clearTimeout(timer));
      timer = preview.action === 'adapt-to-container' ? window.setTimeout(() => applyResize(lastSource), 200) : null;
    })
    : () => {};
  return () => {
    flushProfileResizeRef.current = null;
    unsub();
    void (timer !== null && window.clearTimeout(timer));
  };
}, [connectedId, floatingDetached, grouped, hasExplicitVirtualSize, kinds, launch, workspaceCandidate]);
useEffect(() => (!launch || workspaceCandidate) ? undefined : (() => {
const changes = members.flatMap((id, i) => {
const target = group ? group.windows[group.refs.indexOf(id)] : launch.target;
const label = group ? `第 ${slots[i]} 格` : '';
return (!target) ? ([`${label}暂时没有可用窗口`]) : (target.streamTargetId === id) ? ([]) : ([`${label}已切换到 ${target.videoTarget.ownerName || target.videoTarget.title || '应用'} 的当前窗口`]);
});
if ((!changes.length)) return undefined;
{
  setNotice(changes.join('，'));
  const timer = window.setTimeout(() => setNotice(''), 4000);
  return () => window.clearTimeout(timer);
}
})(), [launch, group, workspaceCandidate, members, slots]);
useEffect(() => {
        if ((overlay.workspaceFocused && !workspaceCandidate && group && members.includes(savedFocus) && !group.refs.includes(savedFocus))) overlay.workspaceAtlasSelect?.(savedRef(focus));
  }, [workspaceCandidate, group, savedFocus, focus, members, overlay.workspaceFocused, overlay.workspaceAtlasSelect]);
const livePreviews = useMemo(() => {
const previews = overlay.workspaceAtlasPreviews;
if ((!previews || !group)) return undefined;
{
  const liveToSaved = new Map(group.windows.map((item, i) => [item.streamTargetId, group.refs[i]]));
  return { get(id: string) {
        const isRail = id.startsWith('rail:');
        const baseId = isRail ? id.slice(5) : id;
        const ref = liveToSaved.get(baseId);
        return ref ? previews.get(isRail ? `rail:${ref}` : ref) : undefined;
      } };
}
}, [overlay.workspaceAtlasPreviews, group]);
useEffect(() => {
  if (!group) return undefined;
  const hostKey = (host?.daemonHostId || content.connectionRef).trim();
  if (!hostKey) return undefined;
  const cleanups: Array<() => void> = [];
  group.windows.forEach((win, i) => {
    const saved = group.refs[i]?.trim();
    const live = win.streamTargetId?.trim();
    if (saved && live && saved !== live) {
      cleanups.push(
        globalDecodedFrameSourceHub.publishAlias(
          buildMediaSourceKey(hostKey, saved),
          buildMediaSourceKey(hostKey, live),
        ),
      );
    }
  });
  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}, [content.connectionRef, group, host?.daemonHostId]);
const intent = useMemo(() => launch && focused ? { ...launch, target: focused } : launch, [launch, focused]);
const currentIntent = useRef(intent);
useLayoutEffect(() => { currentIntent.current = intent; }, [intent]);
const message = !host ? '找不到上次连接的主机' : !requestTargets || !renderRemoteWindow || !onRequestRemoteWindowStreamStart
    ? '当前版本不支持串流' : pendingError || error || (!members.includes(savedFocus) && '所选窗口不在分区中')
      || (awaitingRegistration && registrationExpired && '连接主机超时');
const phase = useRef<'waiting' | 'ready' | 'failed' | 'cancelled'>('waiting');
const failedSelection = useRef<{ nonce: number | null; targetRef: string; canonicalHostKey: string } | null>(null);
useEffect(() => {
    const failed = failedSelection.current;
        if ((!workspaceCandidate && failed && (
      (overlay.pendingStreamLaunchIntent && overlay.pendingStreamLaunchIntent.nonce !== failed.nonce)
      || (!grouped && content.targetRef !== failed.targetRef)
      || canonicalHostKey !== failed.canonicalHostKey
    ))) {
    failedSelection.current = null;
    retry();
    }
  }, [canonicalHostKey, content.targetRef, grouped, overlay.pendingStreamLaunchIntent, retry, workspaceCandidate]);
const transaction = useRef<Parameters<WorkspacePreparation>[0] | null>(null);
const mounted = useRef(true);
useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
const controlRecoverAttemptRef = useRef(0);
const controlRecoverTimerRef = useRef<number | null>(null);
const escalatingRef = useRef(false);
const latestRecoveryRef = useRef({ host, launch, session, connectedId, pendingId, onPrepareStreamHost });
latestRecoveryRef.current = { host, launch, session, connectedId, pendingId, onPrepareStreamHost };
const clearControlRecoverTimer = () => {
  const timerId = controlRecoverTimerRef.current;
  timerId !== null && (window.clearTimeout(timerId), controlRecoverTimerRef.current = null);
};
const triggerControlRecover = (forceReconnect = false) => {
  const { host: h, launch: l, session: s, pendingId: pId, onPrepareStreamHost: prepare } = latestRecoveryRef.current;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false && !(h && hasDirectIpEndpoint(h));
  const busyOrReady = !forceReconnect && (s?.state === 'connected' || s?.state === 'connecting' || s?.state === 'reconnecting');
  const blocked = !h || !prepare || workspaceCandidate || offline || busyOrReady;
  const nextId = blocked ? undefined : prepare(h, forceReconnect ? { forceReconnect: true } : undefined);
  const shouldRebindLaunch = Boolean(l && typeof nextId === 'string' && nextId && nextId !== l.sessionId);
  const shouldRebindPending = Boolean(!l && typeof nextId === 'string' && nextId && nextId !== pId);
  shouldRebindLaunch && (setPendingId(nextId!), setLaunch((prev) => prev ? { ...prev, sessionId: nextId! } : prev));
  shouldRebindPending && setPendingId(nextId!);
};
triggerControlRecoverRef.current = triggerControlRecover;
useEffect(() => {
  const shouldRebindFallback = Boolean(
    launch && !workspaceCandidate && (!boundSession || boundSession.state !== 'connected') && fallbackConnectedControl,
  );
  shouldRebindFallback && (
    setPendingId(fallbackConnectedControl!.id),
    setLaunch((prev) => prev && prev.sessionId !== fallbackConnectedControl!.id
      ? { ...prev, sessionId: fallbackConnectedControl!.id }
      : prev)
  );
}, [boundSession, fallbackConnectedControl, launch, workspaceCandidate]);
const setupControlRecoverEffect = () => {
  const isConnecting = session?.state === 'connecting' || session?.state === 'reconnecting';
  const attempt = controlRecoverAttemptRef.current;
  const maxRecoverAttempts = CONTROL_RECOVER_POLICY.filter((row) => row.isConnecting === isConnecting).length;
  const delay = attempt < maxRecoverAttempts
    ? decideWorkspaceExact(CONTROL_RECOVER_POLICY, { isConnecting, attempt }).delayMs
    : null;
  clearControlRecoverTimer();
  delay !== null && (controlRecoverTimerRef.current = window.setTimeout(() => {
    controlRecoverTimerRef.current = null;
    controlRecoverAttemptRef.current += 1;
    triggerControlRecover(isConnecting);
  }, delay));
  const onWake = () => {
    const latest = latestRecoveryRef.current;
    const latestConnecting = latest.session?.state === 'connecting' || latest.session?.state === 'reconnecting';
    !latest.connectedId && !latestConnecting && (
      controlRecoverAttemptRef.current = 0,
      clearControlRecoverTimer(),
      triggerControlRecover(false)
    );
  };
  window.addEventListener('online', onWake);
  const unsubNet = subscribeNativeNetworkChange(onWake);
  const unsubFg = subscribeNativeForegroundResume(onWake);
  return () => {
    clearControlRecoverTimer();
    window.removeEventListener('online', onWake);
    unsubNet();
    unsubFg();
  };
};
const resetControlRecoverEffect = () => {
  connectedId && (controlRecoverAttemptRef.current = 0);
  clearControlRecoverTimer();
  return undefined;
};
useEffect(() => {
  const preLaunchErrorRefusal = Boolean(!launch && session?.state === 'error');
  const canRecover = Boolean(!workspaceCandidate && host && onPrepareStreamHost && !error && !awaitingRegistration && !preLaunchErrorRefusal);
  return !canRecover || connectedId ? resetControlRecoverEffect() : setupControlRecoverEffect();
}, [awaitingRegistration, connectedId, error, host, launch, onPrepareStreamHost, session?.state, workspaceCandidate]);
const applyEscalatedTargets = (sessionId: string, targets: RemoteWindowStreamTargetManifest[]) => {
  explicitLaunchRef.current = false;
  catalogTargetsRef.current = targets;
  const selection = grouped ? resolveGroup(targets, members, slots, kinds, bindings) : undefined;
  const baseTarget = selection ? selection.windows[selection.refs.indexOf(primary)] ?? selection.windows[0]
    : resolveWorkspaceStreamTarget(targets, primary, kinds[0], bindings[0]);
  const target = resolveClientVirtualDisplayTarget({
    targets,
    resolvedTarget: baseTarget,
    kind: kinds[0],
    grouped,
    hasExplicitSize: hasExplicitVirtualSize,
    isDetachedFloatingHost: floatingDetached,
    imeActive: isImeNow(),
    withinImeSettleWindow: lastImeActiveAtRef.current > 0 && (Date.now() - lastImeActiveAtRef.current) < VIRTUAL_DISPLAY_IME_SETTLE_MS,
    source: 'recovery',
  }).target;
  return target
    ? (setGroup(selection), setLaunch({ nonce: Date.now(), sessionId, target }))
    : triggerControlRecover(true);
};
const startEscalatedTargetRefresh = (sessionId: string): boolean => {
  escalatingRef.current = true;
  let timeoutId: number | null = null;
  const escalatedTargetsPolicy = decideWorkspaceExact(TARGETS_TIMEOUT_POLICY, { scope: 'escalated' });
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error('targets-timeout')), escalatedTargetsPolicy.timeoutMs);
  });
  void Promise.race([requestTargets!(sessionId), timeoutPromise])
    .then(({ targets }) => { mounted.current && applyEscalatedTargets(sessionId, targets); })
    .catch((cause) => {
      const reason = cause instanceof Error ? cause.message : 'targets-timeout';
      recordClientFailureTelemetry({
        trigger: 'connect-timeout',
        targetHostId: host?.relayHostId || host?.daemonHostId,
        targetHostName: host?.name,
        reason,
        extra: { grouped, escalated: true },
      });
      mounted.current && triggerControlRecover(true);
    })
    .finally(() => {
      timeoutId !== null && (window.clearTimeout(timeoutId), timeoutId = null);
      escalatingRef.current = false;
    });
  return true;
};
const forceEscalatedReconnect = (): boolean => {
  triggerControlRecover(true);
  return true;
};
const escalateRecovery = (attempt: number): boolean => {
  const skip = workspaceCandidate || escalatingRef.current;
  const forceNow = attempt >= 4 || !connectedId || !requestTargets;
  return skip ? false : forceNow ? forceEscalatedReconnect() : startEscalatedTargetRefresh(connectedId!);
};
function failure(reason: string) {
if ((currentIntent.current !== intent || phase.current === 'failed' || phase.current === 'cancelled' || !mounted.current || !onWorkspaceFailure)) return undefined;
{
  phase.current = 'failed';
  const captured = latestConflictRef.current;
  const conflict: WorkspaceLayoutConflict | undefined = captured && (
        (captured.activeGroups?.length ?? 0) > 0 || (captured.activeStreams?.length ?? 0) > 0
      )
        ? {
            failedStreamId: captured.failedStreamId,
            connectionRef: content.connectionRef,
            maxEncoders: captured.maxEncoders ?? 2,
            message: captured.message || reason,
            ...(captured.activeGroups?.length
              ? {
                  activeGroups: captured.activeGroups.map((group) => ({
                    ...group,
                    streamIds: [...group.streamIds],
                    members: group.members.map((member) => ({ ...member })),
                  })),
                }
              : {}),
            ...(captured.activeStreams?.length ? { activeStreams: [...captured.activeStreams] } : {}),
            ...(catalogTargetsRef.current.length ? { catalogTargets: catalogTargetsRef.current } : {}),
          }
        : undefined;
    if ((conflict)) onWorkspaceFailure(reason, conflict); else onWorkspaceFailure(reason);
}
}
useEffect(() => {
    if ((message)) { failure(message); } else { if ((workspaceCandidate && launch && !connectedId)) { failure('应用布局时与主机的连接已中断'); } }
  }, [message, onWorkspaceFailure, workspaceCandidate, launch, connectedId]);
if ((message || !intent || !renderRemoteWindow || !onRequestRemoteWindowStreamStart)) return <div className="workspace-empty">
      {overlay.workspaceTabs}
      <span role={message ? 'alert' : 'status'}>{message || '正在恢复串流…'}</span>
      {message && !workspaceCandidate && <button type="button" onClick={retry}>重试</button>}
      <button type="button" onClick={select}>重新选择</button>
    </div>;
{
  const matchesReceiver = (id: string, target: RemoteWindowStreamTargetManifest) =>
      mounted.current && currentIntent.current === intent && id === intent.sessionId && (shared ?? [intent.target]).some(item =>
        item.streamTargetId === target.streamTargetId && item.videoTarget.kind === target.videoTarget.kind
        && item.videoTarget.pid === target.videoTarget.pid && item.videoTarget.windowId === target.videoTarget.windowId
        && !target.compositeWindows?.some(extra => !item.compositeWindows?.some(allowed => allowed.windowId === extra.windowId)));
  return <Fragment key={intent.target.streamTargetId}>{renderRemoteWindow({
      ...overlay, workspacePane: true, activeSessionId: intent.sessionId,
      workspaceCandidate, workspaceSlotId: slot,
      onWorkspaceFailure: workspaceCandidate
        ? failure
        : () => {
            failedSelection.current = {
              nonce: incoming?.nonce ?? null,
              targetRef: content.targetRef,
              canonicalHostKey,
            };
          },
      onWorkspaceRetry: workspaceCandidate ? undefined : retry,
      onWorkspaceEscalateRecovery: workspaceCandidate ? undefined : escalateRecovery,
      onStreamPlaying: (id, target) => (!matchesReceiver(id, target)) ? undefined : (() => {
  failedSelection.current = null;
    if ((!workspaceCandidate)) return overlay.onStreamPlaying?.(id, target);
  if ((phase.current !== 'waiting' || target.streamTargetId !== focus)) return undefined;
  phase.current = 'ready';
  onWorkspaceReady?.();
  })(),
      workspaceAtlasTargets: shared, workspaceAtlasFocus: shared ? focus : undefined,
      workspaceAtlasPrimaryTargetIds: shared ? livePrimaryTargetIds : undefined,
      workspaceAtlasPreviews: shared ? livePreviews : undefined,
      workspaceAtlasSelect: shared && overlay.workspaceAtlasSelect
        ? id => { const ref = savedRef(id); if ((ref)) { overlay.workspaceAtlasSelect?.(ref); } } : undefined,
      onAcceptSupportedGroup,
      onSharedGroupMembersChanged: onSharedGroupMembersChanged
        ? (incomingMembers) => {
            const incomingIds = new Set(incomingMembers.map((member) => member.targetId));
            const liveWindows = shared ?? [];
            const hasLiveRemoval = liveWindows.some((win) => !incomingIds.has(win.streamTargetId));
            if (liveWindows.length > 0 && !hasLiveRemoval) return;
            onSharedGroupMembersChanged(
              incomingMembers,
              catalogTargetsRef.current.length > 0 ? catalogTargetsRef.current : liveWindows,
            );
          }
        : undefined,
      resolveLaunchTarget: (selected, targets) => {
  const memberIndex = members.indexOf(savedRef(selected.streamTargetId));
  const kind = kinds[memberIndex];
  const saved = memberIndex >= 0 ? bindings[memberIndex] : undefined;
    if ((!kind)) return null;
  {
    const base = resolveWorkspaceStreamTarget(targets, selected.streamTargetId, kind, saved)
            ?? (kind === 'host-browser' && selected.adaptedAppTarget
              ? resolveWorkspaceStreamTarget(targets, selected.adaptedAppTarget.streamTargetId, kind, saved)
              : null);
    return resolveClientVirtualDisplayTarget({
      targets,
      resolvedTarget: base,
      kind,
      grouped,
      hasExplicitSize: hasExplicitVirtualSize,
      isDetachedFloatingHost: floatingDetached,
      imeActive: isImeNow(),
      withinImeSettleWindow: lastImeActiveAtRef.current > 0 && (Date.now() - lastImeActiveAtRef.current) < VIRTUAL_DISPLAY_IME_SETTLE_MS,
      source: 'initial',
    }).target;
  }
  },
      hostId: host?.daemonHostId || content.connectionRef,
      browserOnly: shared ? kinds.every(kind => kind === 'host-browser') : kinds[members.indexOf(savedRef(focus))] === 'host-browser',
      pendingStreamLaunchIntent: intent, onStreamLaunchIntentConsumed,
      sessionTransportReady: Boolean(connectedId),
      startStream: async (id, target, streamId, options) => {
        try {
                    if ((workspaceCandidate && (streamOwner.current || phase.current !== 'waiting'))) throw new Error('窗口连接已变化，请重新应用布局');
                    if ((!matchesReceiver(id, target) || (shared && isDesktopDisplayTarget(target)))) throw new Error('会话或窗口不在当前分区中');
          // A candidate must neither replace nor explicitly evict the live receiver.
          // Keep this owner after promotion so recovery reuses the confirmed stream.
          streamOwner.current ??= workspaceCandidate ? `${slot}/candidate/${streamId}` : slot;
          // Fixed positions and host-side undo are independent capabilities.
          const transactions = (shared ?? [intent.target]).every(item => item.workspaceTransactions === true);
          const policy = decideWorkspaceExact(PREPARATION, {
            candidate: Boolean(workspaceCandidate),
            transactions,
          });
                    if ((policy.op !== 'live')) {
          if ((!onWorkspacePrepared)) { throw new Error('暂时无法应用布局，请重新打开布局设置'); }
                    onWorkspacePrepared({
                      commit: async () => (!mounted.current || phase.current !== 'ready') ? (() => { throw new Error('窗口画面尚未就绪，请重试'); })() : (policy.op === 'local') ? undefined : (!transaction.current) ? (() => { throw new Error('主机尚未准备分区'); })() : (async () => {
          await transaction.current!.commit();
                    if ((phase.current !== 'ready')) throw new Error('应用布局时窗口连接已中断');
          })(),
                      cancel: async () => {
                        phase.current = 'cancelled';
                        await transaction.current?.cancel();
                      },
                    });
          }
          const register: WorkspacePreparation = control => (!mounted.current || phase.current !== 'waiting' || transaction.current) ? (() => { throw new Error('本次布局已失效，请重新应用'); })() : (() => {
  transaction.current = control;
  })();
          const consumedJoinGroupId = !options.joinGroupId ? consumePendingJoinGroupId?.() : undefined;
          const effectiveJoinGroupId = options.joinGroupId || consumedJoinGroupId;
          const joiningExistingGroup = Boolean(effectiveJoinGroupId);
          activeStartStreamIdRef.current = streamId;
          latestConflictRef.current = null;
          const explicitManualConnect = explicitLaunchRef.current;
          explicitLaunchRef.current = false;
          return await onRequestRemoteWindowStreamStart(id, target, streamId, {
            ...options,
            ...(explicitManualConnect ? { manualConnect: true } : {}),
            ...(effectiveJoinGroupId ? { joinGroupId: effectiveJoinGroupId } : {}),
            ...(shared && livePrimaryTargetIds.length ? { primaryTargetIds: livePrimaryTargetIds } : {}),
            ...(overlay.atlasPolicyOverride ? { atlasPolicyOverride: overlay.atlasPolicyOverride } : {}),
            workspaceSlotId: streamOwner.current,
            ...(joiningExistingGroup
              ? { takeover: undefined, evictStreamId: undefined, workspacePreparation: undefined, selectedTargets: undefined, workspaceAtlasSlots: undefined }
              : {
                  ...(policy.op === 'host' ? { workspacePreparation: register } : {}),
                  ...(workspaceCandidate ? { takeover: undefined, evictStreamId: undefined } : {}),
                  ...(shared
                    ? { selectedTargets: shared, workspaceAtlasSlots: group!.activeSlots }
                    : target.adaptedAppTarget
                      ? { selectedTargets: [target.adaptedAppTarget] }
                      : {}),
                }),
          });
        } catch (cause) {
          failure(cause instanceof Error ? cause.message : '无法启动分区串流');
          throw cause;
        }
      },
    })}{notice && <span className="workspace-binding-notice" role="status">{notice}</span>}</Fragment>;
}
}

export { MEMBER_CHECKS, HOST_DISPLAY, PREPARATION, CONTROL_RECOVER_POLICY, TARGETS_TIMEOUT_POLICY };
