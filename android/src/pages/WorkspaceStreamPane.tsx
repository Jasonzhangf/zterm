// @policy-table
import { decideWorkspaceExact, decideWorkspaceStreamMember } from '@zterm/shared/workspace/workspace-policy-wasm';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  encoderBudgetConflictSignalChannel,
  globalRenderPortRegistry,
  isDesktopDisplayTarget,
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
import type { TerminalPageProps } from './terminal-page-types';
import {
  computePhoneVirtualDisplaySize,
  isWorkspaceVirtualDisplayTarget,
  measureStreamContainerViewport,
  resolveWorkspaceStreamTarget,
  resolveWorkspaceVirtualDisplaySize,
  type SavedApplication,
  type WorkspaceStreamTargetKind,
} from './workspace-stream-target';

function adaptPhoneBrowserTargetIfNeeded(
  targets: readonly RemoteWindowStreamTargetManifest[],
  resolvedTarget: RemoteWindowStreamTargetManifest | null,
  kind: WorkspaceStreamTargetKind,
  grouped: boolean,
): RemoteWindowStreamTargetManifest | null {
const isAutoBrowser = resolvedTarget?.videoTarget.windowId === 'browser:auto';
const isVirtualBrowser = Boolean(resolvedTarget && isWorkspaceVirtualDisplayTarget(resolvedTarget));
return (!resolvedTarget
    || grouped
    || kind !== 'host-browser'
    || (!isAutoBrowser && !isVirtualBrowser)
    || typeof window === 'undefined') ? (() => {
    return resolvedTarget;
  })() : (() => {
const virtualTemplates = targets.filter(isWorkspaceVirtualDisplayTarget);
return (virtualTemplates.length !== 1) ? (() => {
    return resolvedTarget;
  })() : (() => {
const container = measureStreamContainerViewport();
const nextSize = computePhoneVirtualDisplaySize(container.width, container.height);
return (isVirtualBrowser
    && resolvedTarget.videoTarget.windowBoundsTopLeftPx?.width === nextSize.width
    && resolvedTarget.videoTarget.windowBoundsTopLeftPx?.height === nextSize.height) ? (() => {
    return resolvedTarget;
  })() : (() => {
return resolveWorkspaceVirtualDisplaySize(
    virtualTemplates[0]!,
    nextSize,
    resolvedTarget.adaptedAppTarget ?? (isAutoBrowser ? resolvedTarget : null),
  ) ?? resolvedTarget;
})();
})();
})();
}

type Launch = NonNullable<TerminalPageProps['pendingStreamLaunchIntent']>;
type Props = Pick<TerminalPageProps, 'workspaceControls' | 'workspaceHosts' | 'onPrepareStreamHost' |
  'renderRemoteWindow' | 'onRequestRemoteWindowStreamStart' | 'onStreamLaunchIntentConsumed'> & {
  slot: string;
  atlasTargets?: string[];
  atlasBindings?: SavedApplication[];
  atlasKinds?: WorkspaceStreamTargetKind[];
  atlasSlots?: number[];
  atlasFocus?: string;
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

// @table:decisions object=WorkspaceStreamSelection module=workspace-stream-pane
const MEMBER_CHECKS = [
  { issue: '分区仅支持同主机的 2 至 5 个窗口', check: 'kind-count' },
  { issue: '位置无效或重复，请重新选择', check: 'slot-pattern' },
  { issue: '主机返回的窗口像素尺寸不完整', check: 'pixel-size' },
  { issue: '请选择单个应用窗口', check: 'app-window' },
  { issue: '无法识别这个窗口，请重新选择', check: 'window-identity' },
  { issue: '同一窗口已在其他格中', check: 'duplicate' },
  { issue: '这个窗口无法与其他窗口一起显示，请换一个窗口', check: 'atlas-capable' },
  { issue: '这个窗口无法放在指定位置，请换一个窗口', check: 'slot-capable' },
] as const;

export const WORKSPACE_STREAM_SELECTION = MEMBER_CHECKS.flatMap(({ issue, check }) => [
  { issue, check, accept: true, op: 'bind' as const },
  { issue, check, accept: false, op: 'reject' as const },
]);

// @table:decisions object=WorkspaceHostDisplay module=workspace-stream-pane
const HOST_DISPLAY = [
  { multi: false, positions: false, mode: 'single' },
  { multi: true, positions: true, mode: 'atlas' },
  { multi: true, positions: false, mode: 'reject', issue: '这台主机暂时无法按指定位置显示多个窗口。请更新主机上的 ZTerm，或只选择一个窗口。' },
  { multi: false, positions: true, mode: 'reject', issue: '这台主机返回的窗口信息不完整。请更新主机上的 ZTerm，再重新选择窗口。' },
] as const;

function resolveGroup(targets: RemoteWindowStreamTargetManifest[], ids: string[], slots: number[],
  kinds: WorkspaceStreamTargetKind[], bindings: SavedApplication[]) {
const reserved = new Set(ids.filter((id, i) => {
    const matched = resolveWorkspaceStreamTarget(targets.filter(t => t.streamTargetId === id), id, kinds[i], bindings[i]);
    return matched?.streamTargetId === id && matched.videoTarget.isOnScreen !== false;
  }));
const refs: string[] = [];
const activeSlots: number[] = [];
return (kinds.length !== ids.length) ? (() => { throw new Error('分区窗口类型与位置不匹配，请重新选择'); })() : (() => {
const windows: RemoteWindowStreamTargetManifest[] = [];
const hostHasMultiWindow = targets.some(item => item.workspaceAtlas === true);
const hostHasPositions = targets.some(item => item.workspaceAtlasSlots === true);
const display = decideWorkspaceExact(HOST_DISPLAY, { multi: hostHasMultiWindow, positions: hostHasPositions });
return (display.mode === 'reject') ? (() => { throw new Error(display.issue); })() : (() => {
__policyT1: for (const [index, id] of ids.entries()) {
    const kind = kinds[index];
    const target = resolveWorkspaceStreamTarget(targets, id, kind, bindings[index], reserved);
    for (let __policyOnce1 = (!target) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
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
      ((plan.op === 'reject') ? (() => { throw new Error(`第 ${slots[index] ?? '?'} 格：${plan.issue}`); })() : undefined);
    }
    windows.push(target!);
    reserved.add(target!.streamTargetId);
    activeSlots.push(slots[index]);
    refs.push(id);
  }
return { windows, refs, activeSlots, mode: windows.length === 1 ? 'solo' as const : display.mode };
})();
})();
}

// @table:decisions object=WorkspacePreparation module=workspace-stream-pane
const PREPARATION = [
  { candidate: false, transactions: null, op: 'live' },
  { candidate: true, transactions: true, op: 'host' },
  { candidate: true, transactions: false, op: 'local' },
] as const;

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

function WorkspaceStreamSelection({ slot, content, overlay, atlasTargets, atlasFocus, atlasSlots, atlasKinds, workspaceControls = [], workspaceHosts = [],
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
const host = resolveWorkspaceHostByConnectionRef(workspaceHosts, content.connectionRef);
const controls = workspaceControls.filter(item => host && sessionSemanticOwnersMatch(host, item));
const incoming = retrying ? null : overlay.pendingStreamLaunchIntent;
const [launch, setLaunch] = useState<Launch | null>(() => !grouped && !workspaceCandidate && incoming && incoming.target.streamTargetId === content.targetRef
    && controls.some(item => item.id === incoming.sessionId) ? incoming : null);
const [group, setGroup] = useState<ReturnType<typeof resolveGroup>>();
const shared = group?.mode === 'atlas' ? group.windows : undefined;
const singleWindow = group?.mode === 'single';
const reportMode = useRef(onSingleWindowMode);
useLayoutEffect(() => { reportMode.current = onSingleWindowMode; }, [onSingleWindowMode]);
useLayoutEffect(() => {
return (!singleWindow) ? (() => { return; })() : (() => {
reportMode.current?.(true);
return () => reportMode.current?.(false);
})();
}, [singleWindow]);
const [pendingId, setPendingId] = useState<string | null>(null);
const [registrationExpired, setRegistrationExpired] = useState(false);
const [error, setError] = useState('');
const boundSession = controls.find(item => item.id === (launch?.sessionId ?? pendingId));
const fallbackConnectedControl = !workspaceCandidate ? controls.find(item => item.state === 'connected') : undefined;
const session = boundSession
    ?? (!pendingId && !launch ? controls.find(item => item.state === 'connected') : undefined)
    ?? fallbackConnectedControl;
const connectedId = session?.state === 'connected' ? session.id : null;
const pendingError = !launch && (session?.state === 'error' || session?.state === 'disconnected' || session?.state === 'closed')
    && (session.lastError?.trim() || '主机连接已中断');
const requested = useRef<string | null>(null);
const catalogTargetsRef = useRef<readonly RemoteWindowStreamTargetManifest[]>([]);
const activeStartStreamIdRef = useRef<string | null>(null);
const latestConflictRef = useRef<EncoderBudgetConflictSignalPayload | null>(null);
const requestTargets = overlay.requestTargets;
useEffect(() => {
return (!workspaceCandidate) ? (() => { return; })() : (() => {
return encoderBudgetConflictSignalChannel.subscribe((detail) => {
      ((detail && detail.failedStreamId === activeStartStreamIdRef.current) ? (() => {
        latestConflictRef.current = detail;
      })() : undefined);
    });
})();
}, [workspaceCandidate]);
useEffect(() => {
return (launch || connectedId || !host || error) ? (() => { return; })() : (() => {
try {
      const id = requested.current ?? onPrepareStreamHost?.(host);
      ((!id) ? (() => { throw new Error('无法建立主机连接'); })() : undefined);
      requested.current = id;
      setPendingId(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法连接主机');
    }
})();
}, [host, connectedId, launch, error, onPrepareStreamHost]);
const awaitingRegistration = Boolean(pendingId && !launch && !session);
useEffect(() => {
return (!awaitingRegistration) ? (() => { return; })() : (() => {
setRegistrationExpired(false);
const timer = window.setTimeout(() => setRegistrationExpired(true), 12000);
return () => window.clearTimeout(timer);
})();
}, [awaitingRegistration, pendingId]);
useEffect(() => {
return (launch || !connectedId || error || !requestTargets) ? (() => { return; })() : (() => {
let current = true;
void requestTargets(connectedId).then(({ targets }) => {
return (!current || !mounted.current) ? (() => { return; })() : (() => {
catalogTargetsRef.current = targets;
const selection = grouped ? resolveGroup(targets, members, slots, kinds, bindings) : undefined;
const baseTarget = selection ? selection.windows[selection.refs.indexOf(primary)] ?? selection.windows[0]
        : resolveWorkspaceStreamTarget(targets, primary, kinds[0], bindings[0]);
const target = adaptPhoneBrowserTargetIfNeeded(targets, baseTarget, kinds[0], grouped);
return (!target) ? (() => { throw new Error('当前主机没有可用的应用窗口，请打开应用后重试'); })() : (() => {
setGroup(selection);
setLaunch({ nonce: Date.now(), sessionId: connectedId, target });
})();
})();
}).catch(cause => {
      ((current) ? (() => { setError(cause instanceof Error ? cause.message : '无法读取主机窗口'); })() : undefined);
    });
return () => { current = false; };
})();
}, [connectedId, kinds, error, grouped, launch, members, primary, requestTargets, slots, bindings]);
const savedFocus = atlasFocus ?? content.targetRef;
const currentMember = group?.windows[group.refs.indexOf(savedFocus)] ?? launch?.target;
const focus = currentMember?.streamTargetId ?? savedFocus;
const focused = singleWindow ? currentMember : undefined;
const savedRef = (id: string) => group ? group.refs[group.windows.findIndex(item => item.streamTargetId === id)] : primary;
const [notice, setNotice] = useState('');
useEffect(() => {
return (!launch || workspaceCandidate) ? (() => { return; })() : (() => {
const changes = members.flatMap((id, i) => {
const target = group ? group.windows[group.refs.indexOf(id)] : launch.target;
const label = group ? `第 ${slots[i]} 格` : '';
return (!target) ? (() => { return [`${label}暂时没有可用窗口`]; })() : (target.streamTargetId === id) ? (() => { return []; })() : (() => {
return [`${label}已切换到 ${target.videoTarget.ownerName || target.videoTarget.title || '应用'} 的当前窗口`];
})();
});
return (!changes.length) ? (() => { return; })() : (() => {
setNotice(changes.join('，'));
const timer = window.setTimeout(() => setNotice(''), 4000);
return () => window.clearTimeout(timer);
})();
})();
}, [launch, group, workspaceCandidate, members, slots]);
useEffect(() => {
    ((overlay.workspaceFocused && !workspaceCandidate && group && members.includes(savedFocus) && !group.refs.includes(savedFocus)) ? (() => {
      overlay.workspaceAtlasSelect?.(savedRef(focus));
    })() : undefined);
  }, [workspaceCandidate, group, savedFocus, focus, members, overlay.workspaceFocused, overlay.workspaceAtlasSelect]);
const livePreviews = useMemo(() => {
const previews = overlay.workspaceAtlasPreviews;
return (!previews || !group) ? (() => { return undefined; })() : (() => {
const liveToSaved = new Map(group.windows.map((item, i) => [item.streamTargetId, group.refs[i]]));
return { get(id: string) {
      const ref = liveToSaved.get(id);
      return ref ? previews.get(ref) : undefined;
    } };
})();
}, [overlay.workspaceAtlasPreviews, group]);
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
    ((!workspaceCandidate && failed && (
      (overlay.pendingStreamLaunchIntent && overlay.pendingStreamLaunchIntent.nonce !== failed.nonce)
      || (!grouped && content.targetRef !== failed.targetRef)
      || canonicalHostKey !== failed.canonicalHostKey
    )) ? (() => {
      failedSelection.current = null;
      retry();
    })() : undefined);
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
const latestRecoveryRef = useRef({ host, launch, session, connectedId, onPrepareStreamHost });
latestRecoveryRef.current = { host, launch, session, connectedId, onPrepareStreamHost };
const clearControlRecoverTimer = () => {
  const timerId = controlRecoverTimerRef.current;
  timerId !== null && (window.clearTimeout(timerId), controlRecoverTimerRef.current = null);
};
const triggerControlRecover = (forceReconnect = false) => {
  const { host: h, launch: l, session: s, onPrepareStreamHost: prepare } = latestRecoveryRef.current;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const busyOrReady = !forceReconnect && (s?.state === 'connected' || s?.state === 'connecting' || s?.state === 'reconnecting');
  const blocked = !h || !l || !prepare || workspaceCandidate || offline || busyOrReady;
  const nextId = blocked ? undefined : prepare(h, forceReconnect ? { forceReconnect: true } : undefined);
  const shouldRebind = Boolean(l && typeof nextId === 'string' && nextId && nextId !== l.sessionId);
  shouldRebind && (setPendingId(nextId!), setLaunch((prev) => prev ? { ...prev, sessionId: nextId! } : prev));
};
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
const CONTROL_RECOVER_DELAYS_MS = [0, 1500, 3000, 5000] as const;
const setupControlRecoverEffect = () => {
  const isConnecting = session?.state === 'connecting' || session?.state === 'reconnecting';
  const attempt = controlRecoverAttemptRef.current;
  const delay = !isConnecting && attempt < CONTROL_RECOVER_DELAYS_MS.length
    ? CONTROL_RECOVER_DELAYS_MS[attempt]!
    : null;
  clearControlRecoverTimer();
  delay !== null && (controlRecoverTimerRef.current = window.setTimeout(() => {
    controlRecoverTimerRef.current = null;
    controlRecoverAttemptRef.current += 1;
    triggerControlRecover(false);
  }, delay));
  const onWake = () => {
    !latestRecoveryRef.current.connectedId && (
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
  const canRecover = Boolean(launch && !workspaceCandidate && host && onPrepareStreamHost);
  return !canRecover || connectedId ? resetControlRecoverEffect() : setupControlRecoverEffect();
}, [connectedId, host, launch, onPrepareStreamHost, session?.state, workspaceCandidate]);
const applyEscalatedTargets = (sessionId: string, targets: RemoteWindowStreamTargetManifest[]) => {
  catalogTargetsRef.current = targets;
  const selection = grouped ? resolveGroup(targets, members, slots, kinds, bindings) : undefined;
  const baseTarget = selection ? selection.windows[selection.refs.indexOf(primary)] ?? selection.windows[0]
    : resolveWorkspaceStreamTarget(targets, primary, kinds[0], bindings[0]);
  const target = adaptPhoneBrowserTargetIfNeeded(targets, baseTarget, kinds[0], grouped);
  return target
    ? (setGroup(selection), setLaunch({ nonce: Date.now(), sessionId, target }))
    : triggerControlRecover(true);
};
const startEscalatedTargetRefresh = (sessionId: string): boolean => {
  escalatingRef.current = true;
  let timeoutId: number | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error('targets-timeout')), 4000);
  });
  void Promise.race([requestTargets!(sessionId), timeoutPromise])
    .then(({ targets }) => { mounted.current && applyEscalatedTargets(sessionId, targets); })
    .catch(() => { mounted.current && triggerControlRecover(true); })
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
return (currentIntent.current !== intent || phase.current === 'failed' || phase.current === 'cancelled' || !mounted.current || !onWorkspaceFailure) ? (() => { return; })() : (() => {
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
((conflict) ? (() => {
      onWorkspaceFailure(reason, conflict);
    })() : (() => {
      onWorkspaceFailure(reason);
    })());
})();
}
useEffect(() => {
    ((message) ? (() => { failure(message); })() : (() => { ((workspaceCandidate && launch && !connectedId) ? (() => { failure('应用布局时与主机的连接已中断'); })() : undefined); })());
  }, [message, onWorkspaceFailure, workspaceCandidate, launch, connectedId]);
return (message || !intent || !renderRemoteWindow || !onRequestRemoteWindowStreamStart) ? (() => {
    return <div className="workspace-empty">
      {overlay.workspaceTabs}
      <span role={message ? 'alert' : 'status'}>{message || '正在恢复串流…'}</span>
      {message && !workspaceCandidate && <button type="button" onClick={retry}>重试</button>}
      <button type="button" onClick={select}>重新选择</button>
    </div>;
  })() : (() => {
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
    onStreamPlaying: (id, target) => {
return (!matchesReceiver(id, target)) ? (() => { return; })() : (() => {
failedSelection.current = null;
return (!workspaceCandidate) ? (() => { return overlay.onStreamPlaying?.(id, target); })() : (phase.current !== 'waiting' || target.streamTargetId !== focus) ? (() => { return; })() : (() => {
phase.current = 'ready';
onWorkspaceReady?.();
})();
})();
},
    workspaceAtlasTargets: shared, workspaceAtlasFocus: shared ? focus : undefined,
    workspaceAtlasPreviews: shared ? livePreviews : undefined,
    workspaceAtlasSelect: shared && overlay.workspaceAtlasSelect
      ? id => { const ref = savedRef(id); ((ref) ? (() => { overlay.workspaceAtlasSelect?.(ref); })() : undefined); } : undefined,
    onAcceptSupportedGroup,
    onSharedGroupMembersChanged,
    resolveLaunchTarget: (selected, targets) => {
const memberIndex = members.indexOf(savedRef(selected.streamTargetId));
const kind = kinds[memberIndex];
const saved = memberIndex >= 0 ? bindings[memberIndex] : undefined;
return (!kind) ? (() => { return null; })() : (() => {
const base = resolveWorkspaceStreamTarget(targets, selected.streamTargetId, kind, saved)
        ?? (kind === 'host-browser' && selected.adaptedAppTarget
          ? resolveWorkspaceStreamTarget(targets, selected.adaptedAppTarget.streamTargetId, kind, saved)
          : null);
return adaptPhoneBrowserTargetIfNeeded(targets, base, kind, grouped);
})();
},
    hostId: host?.daemonHostId || content.connectionRef,
    browserOnly: shared ? kinds.every(kind => kind === 'host-browser') : kinds[members.indexOf(savedRef(focus))] === 'host-browser',
    pendingStreamLaunchIntent: intent, onStreamLaunchIntentConsumed,
    sessionTransportReady: Boolean(connectedId),
    startStream: async (id, target, streamId, options) => {
      try {
        ((workspaceCandidate && (streamOwner.current || phase.current !== 'waiting')) ? (() => {
          throw new Error('窗口连接已变化，请重新应用布局');
        })() : undefined);
        ((!matchesReceiver(id, target) || (shared && isDesktopDisplayTarget(target))) ? (() => {
          throw new Error('会话或窗口不在当前分区中');
        })() : undefined);
        // A candidate must neither replace nor explicitly evict the live receiver.
        // Keep this owner after promotion so recovery reuses the confirmed stream.
        streamOwner.current ??= workspaceCandidate ? `${slot}/candidate/${streamId}` : slot;
        // Fixed positions and host-side undo are independent capabilities.
        const transactions = (shared ?? [intent.target]).every(item => item.workspaceTransactions === true);
        const policy = decideWorkspaceExact(PREPARATION, {
          candidate: Boolean(workspaceCandidate),
          transactions,
        });
        ((policy.op !== 'live') ? (() => {
          ((!onWorkspacePrepared) ? (() => { throw new Error('暂时无法应用布局，请重新打开布局设置'); })() : undefined);
          onWorkspacePrepared({
            commit: async () => {
return (!mounted.current || phase.current !== 'ready') ? (() => { throw new Error('窗口画面尚未就绪，请重试'); })() : (policy.op === 'local') ? (() => { return; })() : (!transaction.current) ? (() => { throw new Error('主机尚未准备分区'); })() : (async () => {
await transaction.current!.commit();
return (phase.current !== 'ready') ? (() => { throw new Error('应用布局时窗口连接已中断'); })() : (() => {
})();
})();
},
            cancel: async () => {
              phase.current = 'cancelled';
              await transaction.current?.cancel();
            },
          });
        })() : undefined);
        const register: WorkspacePreparation = control => {
return (!mounted.current || phase.current !== 'waiting' || transaction.current) ? (() => { throw new Error('本次布局已失效，请重新应用'); })() : (() => {
transaction.current = control;
})();
};
        const consumedJoinGroupId = !options.joinGroupId ? consumePendingJoinGroupId?.() : undefined;
        const effectiveJoinGroupId = options.joinGroupId || consumedJoinGroupId;
        const joiningExistingGroup = Boolean(effectiveJoinGroupId);
        activeStartStreamIdRef.current = streamId;
        latestConflictRef.current = null;
        return await onRequestRemoteWindowStreamStart(id, target, streamId, {
          ...options,
          ...(effectiveJoinGroupId ? { joinGroupId: effectiveJoinGroupId } : {}),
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
})();
}
