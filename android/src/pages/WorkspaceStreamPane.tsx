import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  HOST_MAX_ATLAS_SLOTS,
  decideRow,
  encoderBudgetConflictSignalChannel,
  isDesktopDisplayTarget,
  l0TableDecide,
  sessionSemanticOwnersMatch,
  type EncoderBudgetConflictSignalPayload,
} from '@zterm/shared';
import type { WorkspaceLayoutConflict } from '../hooks/useWorkspaceEditor';
import type { RemoteWindowOverlayProps } from '../lib/plugin-remote-window/remote-window-contract';
import type { WorkspacePreparation } from '../lib/remote-window-message-runtime';
import type { RemoteWindowStreamTargetManifest, WorkspaceContent } from '../lib/types';
import { resolveWorkspaceHostByConnectionRef } from '../lib/workspace-persistence';
import { resolveCanonicalMachineGroupKey } from '../lib/workspace-composition';
import type { TerminalPageProps } from './terminal-page-types';
import {
  computePhoneVirtualDisplaySize,
  isWorkspaceVirtualDisplayTarget,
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
  if (
    !resolvedTarget
    || grouped
    || kind !== 'host-browser'
    || resolvedTarget.videoTarget.windowId !== 'browser:auto'
    || typeof window === 'undefined'
    || window.innerHeight <= window.innerWidth
  ) {
    return resolvedTarget;
  }
  const virtualTemplates = targets.filter(isWorkspaceVirtualDisplayTarget);
  if (virtualTemplates.length !== 1) {
    return resolvedTarget;
  }
  return resolveWorkspaceVirtualDisplaySize(
    virtualTemplates[0]!,
    computePhoneVirtualDisplaySize(window.innerWidth, window.innerHeight),
    resolvedTarget,
  ) ?? resolvedTarget;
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

type MemberFacts = {
  kind: Props['content']['kind']; count: number; slots: number[]; index: number;
  target: RemoteWindowStreamTargetManifest | null; previous: RemoteWindowStreamTargetManifest[];
  mode: 'single' | 'atlas';
};
// @table:decisions object=WorkspaceStreamSelection module=workspace-stream-pane
const MEMBER_CHECKS = [
  { issue: '分区仅支持同主机的 2 至 5 个窗口', pass: (f: MemberFacts) => (f.kind === 'stream' || f.kind === 'host-browser') && f.count >= 2 && f.count <= HOST_MAX_ATLAS_SLOTS },
  { issue: '位置无效或重复，请重新选择', pass: (f: MemberFacts) => f.slots.length === f.count
    && Number.isInteger(f.slots[f.index])
    && f.slots[f.index] >= 1
    && f.slots[f.index] <= HOST_MAX_ATLAS_SLOTS
    && f.slots.indexOf(f.slots[f.index]) === f.index },
  { issue: '主机返回的窗口像素尺寸不完整', pass: ({ target }: MemberFacts) =>
    (target?.sourcePixelWidth === undefined && target?.sourcePixelHeight === undefined)
    || [target?.sourcePixelWidth, target?.sourcePixelHeight].every(v => typeof v === 'number' && Number.isSafeInteger(v) && v > 0) },
  { issue: '请选择单个应用窗口', pass: (f: MemberFacts) => f.target?.videoTarget.kind === 'app-window'
    && !isDesktopDisplayTarget(f.target) && !f.target.compositeWindows?.length },
  { issue: '无法识别这个窗口，请重新选择', pass: ({ target }: MemberFacts) => !!target && Number.isSafeInteger(target.videoTarget.pid)
    && target.videoTarget.pid > 0 && /^[1-9]\d*$/.test(target.videoTarget.windowId)
    && Number.isSafeInteger(Number(target.videoTarget.windowId)) },
  { issue: '同一窗口已在其他格中', pass: (f: MemberFacts) => !f.previous.some(item => item.videoTarget.windowId === f.target?.videoTarget.windowId) },
  { issue: '这个窗口无法与其他窗口一起显示，请换一个窗口', pass: (f: MemberFacts) => f.mode === 'single' || f.target?.workspaceAtlas === true },
  { issue: '这个窗口无法放在指定位置，请换一个窗口', pass: (f: MemberFacts) => f.mode === 'single' || f.target?.workspaceAtlasSlots === true },
] as const;

export const WORKSPACE_STREAM_SELECTION = MEMBER_CHECKS.flatMap(({ issue, pass }) => [
  { issue, when: pass, op: 'bind' as const },
  { issue, when: (facts: MemberFacts) => !pass(facts), op: 'reject' as const },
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
  if (kinds.length !== ids.length) throw new Error('分区窗口类型与位置不匹配，请重新选择');
  const windows: RemoteWindowStreamTargetManifest[] = [];
  const hostHasMultiWindow = targets.some(item => item.workspaceAtlas === true);
  const hostHasPositions = targets.some(item => item.workspaceAtlasSlots === true);
  const display = l0TableDecide(HOST_DISPLAY, { multi: hostHasMultiWindow, positions: hostHasPositions });
  if (display.mode === 'reject') throw new Error(display.issue);
  for (const [index, id] of ids.entries()) {
    const kind = kinds[index];
    const target = resolveWorkspaceStreamTarget(targets, id, kind, bindings[index], reserved);
    if (!target) continue;
    const facts = { target, index, count: ids.length, slots, previous: windows, kind, mode: display.mode };
    for (const check of MEMBER_CHECKS) {
      const plan = decideRow(WORKSPACE_STREAM_SELECTION, row => row.issue === check.issue && row.when(facts));
      if (plan.op === 'reject') throw new Error(`第 ${slots[index] ?? '?'} 格：${plan.issue}`);
    }
    windows.push(target);
    reserved.add(target.streamTargetId);
    activeSlots.push(slots[index]);
    refs.push(id);
  }
  return { windows, refs, activeSlots, mode: windows.length === 1 ? 'solo' as const : display.mode };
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
  // Reordering the same pane set or choosing a different primary must not
  // destroy the receiver. Membership changes invalidate all pending reads.
  const ids = atlasTargets ?? [content.targetRef];
  const kinds = props.atlasKinds ?? ids.map(() => content.kind);
  const canonicalHostKey = resolveCanonicalMachineGroupKey(content.connectionRef, props.workspaceHosts);
  const key = JSON.stringify([canonicalHostKey, kinds.length, ids.map((id, index) => [id, props.atlasSlots?.[index], kinds[index]]).sort(), attempt]);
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
    if (!singleWindow) return;
    reportMode.current?.(true);
    return () => reportMode.current?.(false);
  }, [singleWindow]);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [registrationExpired, setRegistrationExpired] = useState(false);
  const [error, setError] = useState('');
  const session = controls.find(item => item.id === (launch?.sessionId ?? pendingId))
    ?? (!pendingId && !launch ? controls.find(item => item.state === 'connected') : undefined);
  const connectedId = session?.state === 'connected' ? session.id : null;
  // Transport state owns the connection deadline. Do not latch a transient
  // failure in the pane: a successful reconnect can arrive without remounting.
  const pendingError = !launch && (session?.state === 'error' || session?.state === 'disconnected' || session?.state === 'closed')
    && (session.lastError?.trim() || '主机连接已中断');
  const requested = useRef<string | null>(null);
  const catalogTargetsRef = useRef<readonly RemoteWindowStreamTargetManifest[]>([]);
  const activeStartStreamIdRef = useRef<string | null>(null);
  const latestConflictRef = useRef<EncoderBudgetConflictSignalPayload | null>(null);
  const requestTargets = overlay.requestTargets;
  useEffect(() => {
    if (!workspaceCandidate) return;
    return encoderBudgetConflictSignalChannel.subscribe((detail) => {
      if (detail && detail.failedStreamId === activeStartStreamIdRef.current) {
        latestConflictRef.current = detail;
      }
    });
  }, [workspaceCandidate]);
  useEffect(() => {
    if (launch || connectedId || !host || error) return;
    try {
      const id = requested.current ?? onPrepareStreamHost?.(host);
      if (!id) throw new Error('无法建立主机连接');
      requested.current = id;
      setPendingId(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法连接主机');
    }
  }, [host, connectedId, launch, error, onPrepareStreamHost]);
  // Bound only the wait for the requested control ID to appear in the
  // session store. A registered control may still be racing network paths.
  const awaitingRegistration = Boolean(pendingId && !launch && !session);
  useEffect(() => {
    if (!awaitingRegistration) return;
    setRegistrationExpired(false);
    const timer = window.setTimeout(() => setRegistrationExpired(true), 12000);
    return () => window.clearTimeout(timer);
  }, [awaitingRegistration, pendingId]);
  useEffect(() => {
    if (launch || !connectedId || error || !requestTargets) return;
    let current = true;
    void requestTargets(connectedId).then(({ targets }) => {
      if (!current || !mounted.current) return;
      catalogTargetsRef.current = targets;
      const selection = grouped ? resolveGroup(targets, members, slots, kinds, bindings) : undefined;
      const baseTarget = selection ? selection.windows[selection.refs.indexOf(primary)] ?? selection.windows[0]
        : resolveWorkspaceStreamTarget(targets, primary, kinds[0], bindings[0]);
      const target = adaptPhoneBrowserTargetIfNeeded(targets, baseTarget, kinds[0], grouped);
      if (!target) throw new Error('当前主机没有可用的应用窗口，请打开应用后重试');
      setGroup(selection);
      setLaunch({ nonce: Date.now(), sessionId: connectedId, target });
    }).catch(cause => {
      if (current) setError(cause instanceof Error ? cause.message : '无法读取主机窗口');
    });
    return () => { current = false; };
  }, [connectedId, kinds, error, grouped, launch, members, primary, requestTargets, slots, bindings]);
  const savedFocus = atlasFocus ?? content.targetRef;
  const currentMember = group?.windows[group.refs.indexOf(savedFocus)] ?? launch?.target;
  const focus = currentMember?.streamTargetId ?? savedFocus;
  const focused = singleWindow ? currentMember : undefined;
  const savedRef = (id: string) => group ? group.refs[group.windows.findIndex(item => item.streamTargetId === id)] : primary;
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!launch || workspaceCandidate) return;
    const changes = members.flatMap((id, i) => {
      const target = group ? group.windows[group.refs.indexOf(id)] : launch.target;
      const label = group ? `第 ${slots[i]} 格` : '';
      if (!target) return [`${label}暂时没有可用窗口`];
      if (target.streamTargetId === id) return [];
      return [`${label}已切换到 ${target.videoTarget.ownerName || target.videoTarget.title || '应用'} 的当前窗口`];
    });
    if (!changes.length) return;
    setNotice(changes.join('，'));
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [launch, group, workspaceCandidate, members, slots]);
  useEffect(() => {
    if (overlay.workspaceFocused && !workspaceCandidate && group && members.includes(savedFocus) && !group.refs.includes(savedFocus)) {
      overlay.workspaceAtlasSelect?.(savedRef(focus));
    }
  }, [workspaceCandidate, group, savedFocus, focus, members, overlay.workspaceFocused, overlay.workspaceAtlasSelect]);
  const livePreviews = useMemo(() => {
    const previews = overlay.workspaceAtlasPreviews;
    if (!previews || !group) return undefined;
    const liveToSaved = new Map(group.windows.map((item, i) => [item.streamTargetId, group.refs[i]]));
    return { get(id: string) {
      const ref = liveToSaved.get(id);
      return ref ? previews.get(ref) : undefined;
    } };
  }, [overlay.workspaceAtlasPreviews, group]);
  const intent = useMemo(() => launch && focused ? { ...launch, target: focused } : launch, [launch, focused]);
  // A delayed frame from the first A must not count after A → B → A.
  const currentIntent = useRef(intent);
  useLayoutEffect(() => { currentIntent.current = intent; }, [intent]);
  const message = !host ? '找不到上次连接的主机' : !requestTargets || !renderRemoteWindow || !onRequestRemoteWindowStreamStart
    ? '当前版本不支持串流' : pendingError || error || (!members.includes(savedFocus) && '所选窗口不在分区中')
      || (awaitingRegistration && registrationExpired && '连接主机超时');
  const phase = useRef<'waiting' | 'ready' | 'failed' | 'cancelled'>('waiting');
  // Only a failed receiver consumes a new selection of the same saved slot.
  // A healthy receiver must survive focus changes and title updates.
  const failedSelection = useRef<{ nonce: number | null; targetRef: string; canonicalHostKey: string } | null>(null);
  useEffect(() => {
    const failed = failedSelection.current;
    if (!workspaceCandidate && failed && (
      (overlay.pendingStreamLaunchIntent && overlay.pendingStreamLaunchIntent.nonce !== failed.nonce)
      || (!grouped && content.targetRef !== failed.targetRef)
      || canonicalHostKey !== failed.canonicalHostKey
    )) {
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
  function failure(reason: string) {
    if (currentIntent.current !== intent || phase.current === 'failed' || phase.current === 'cancelled' || !mounted.current || !onWorkspaceFailure) return;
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
    if (conflict) {
      onWorkspaceFailure(reason, conflict);
    } else {
      onWorkspaceFailure(reason);
    }
  }
  useEffect(() => {
    if (message) failure(message);
    else if (workspaceCandidate && launch && !connectedId) failure('应用布局时与主机的连接已中断');
  }, [message, onWorkspaceFailure, workspaceCandidate, launch, connectedId]);
  if (message || !intent || !renderRemoteWindow || !onRequestRemoteWindowStreamStart) {
    return <div className="workspace-empty">
      {overlay.workspaceTabs}
      <span role={message ? 'alert' : 'status'}>{message || '正在恢复串流…'}</span>
      {message && !workspaceCandidate && <button type="button" onClick={retry}>重试</button>}
      <button type="button" onClick={select}>重新选择</button>
    </div>;
  }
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
    onStreamPlaying: (id, target) => {
      if (!matchesReceiver(id, target)) return;
      failedSelection.current = null;
      if (!workspaceCandidate) return overlay.onStreamPlaying?.(id, target);
      if (phase.current !== 'waiting' || target.streamTargetId !== focus) return;
      phase.current = 'ready';
      onWorkspaceReady?.();
    },
    workspaceAtlasTargets: shared, workspaceAtlasFocus: shared ? focus : undefined,
    workspaceAtlasPreviews: shared ? livePreviews : undefined,
    workspaceAtlasSelect: shared && overlay.workspaceAtlasSelect
      ? id => { const ref = savedRef(id); if (ref) overlay.workspaceAtlasSelect?.(ref); } : undefined,
    onAcceptSupportedGroup,
    onSharedGroupMembersChanged,
    resolveLaunchTarget: (selected, targets) => {
      const memberIndex = members.indexOf(savedRef(selected.streamTargetId));
      const kind = kinds[memberIndex];
      const saved = memberIndex >= 0 ? bindings[memberIndex] : undefined;
      if (!kind) return null;
      const base = resolveWorkspaceStreamTarget(targets, selected.streamTargetId, kind, saved)
        ?? (kind === 'host-browser' && selected.adaptedAppTarget
          ? resolveWorkspaceStreamTarget(targets, selected.adaptedAppTarget.streamTargetId, kind, saved)
          : null);
      return adaptPhoneBrowserTargetIfNeeded(targets, base, kind, grouped);
    },
    hostId: host?.daemonHostId || content.connectionRef,
    browserOnly: shared ? kinds.every(kind => kind === 'host-browser') : kinds[members.indexOf(savedRef(focus))] === 'host-browser',
    pendingStreamLaunchIntent: intent, onStreamLaunchIntentConsumed,
    sessionTransportReady: Boolean(connectedId),
    startStream: async (id, target, streamId, options) => {
      try {
        if (workspaceCandidate && (streamOwner.current || phase.current !== 'waiting')) {
          throw new Error('窗口连接已变化，请重新应用布局');
        }
        if (!matchesReceiver(id, target) || (shared && isDesktopDisplayTarget(target))) {
          throw new Error('会话或窗口不在当前分区中');
        }
        // A candidate must neither replace nor explicitly evict the live receiver.
        // Keep this owner after promotion so recovery reuses the confirmed stream.
        streamOwner.current ??= workspaceCandidate ? `${slot}/candidate/${streamId}` : slot;
        // Fixed positions and host-side undo are independent capabilities.
        const transactions = (shared ?? [intent.target]).every(item => item.workspaceTransactions === true);
        const policy = decideRow(PREPARATION, row => row.candidate === Boolean(workspaceCandidate)
          && (row.transactions === null || row.transactions === transactions));
        if (policy.op !== 'live') {
          if (!onWorkspacePrepared) throw new Error('暂时无法应用布局，请重新打开布局设置');
          onWorkspacePrepared({
            commit: async () => {
              if (!mounted.current || phase.current !== 'ready') throw new Error('窗口画面尚未就绪，请重试');
              if (policy.op === 'local') return;
              if (!transaction.current) throw new Error('主机尚未准备分区');
              await transaction.current.commit();
              if (phase.current !== 'ready') throw new Error('应用布局时窗口连接已中断');
            },
            cancel: async () => {
              phase.current = 'cancelled';
              await transaction.current?.cancel();
            },
          });
        }
        const register: WorkspacePreparation = control => {
          if (!mounted.current || phase.current !== 'waiting' || transaction.current) throw new Error('本次布局已失效，请重新应用');
          transaction.current = control;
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
}
