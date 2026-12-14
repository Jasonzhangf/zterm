import { useEffect, useRef, useState } from 'react';
import { decideRow, isDesktopDisplayTarget, sessionSemanticOwnersMatch } from '@zterm/shared';
import type { RemoteWindowOverlayProps } from '../lib/plugin-remote-window/remote-window-contract';
import type { WorkspacePreparation } from '../lib/remote-window-message-runtime';
import type { RemoteWindowStreamTargetManifest, WorkspaceContent } from '../lib/types';
import type { TerminalPageProps } from './terminal-page-types';
import { resolveWorkspaceStreamTarget } from './workspace-stream-target';

type Launch = NonNullable<TerminalPageProps['pendingStreamLaunchIntent']>;
type Props = Pick<TerminalPageProps, 'workspaceControls' | 'workspaceHosts' | 'onPrepareStreamHost' |
  'renderRemoteWindow' | 'onRequestRemoteWindowStreamStart' | 'onStreamLaunchIntentConsumed'> & {
  slot: string;
  atlasTargets?: string[];
  atlasSlots?: number[];
  atlasFocus?: string;
  workspaceCandidate?: boolean;
  onWorkspacePrepared?: WorkspacePreparation;
  onWorkspaceFailure?: (message: string) => void;
  onWorkspaceReady?: () => void;
  content: Exclude<WorkspaceContent, { kind: 'tui' }>;
  overlay: RemoteWindowOverlayProps;
  select: () => void;
};

// @table:decision object=WorkspaceStreamSelection module=workspace-stream-pane
type MemberFacts = {
  kind: Props['content']['kind']; count: number; slots: number[]; index: number;
  target: RemoteWindowStreamTargetManifest | null; previous: RemoteWindowStreamTargetManifest[];
};
const MEMBER_CHECKS = [
  { issue: '分区仅支持同主机的 2 至 4 个窗口', pass: (f: MemberFacts) => f.kind === 'stream' && f.count >= 2 && f.count <= 4 },
  { issue: '格号缺失或重复', pass: (f: MemberFacts) => f.slots.length === f.count
    && [1, 2, 3, 4].includes(f.slots[f.index]) && f.slots.indexOf(f.slots[f.index]) === f.index },
  { issue: '窗口已关闭或无法唯一识别', pass: (f: MemberFacts) => !!f.target },
  { issue: '主机不支持可撤销分区', pass: (f: MemberFacts) => f.target?.workspaceTransactions === true },
  { issue: '主机不支持此窗口合流', pass: (f: MemberFacts) => f.target?.workspaceAtlas === true },
  { issue: '主机不支持固定格号', pass: (f: MemberFacts) => f.target?.workspaceAtlasSlots === true },
  { issue: '需要单个应用窗口', pass: (f: MemberFacts) => f.target?.videoTarget.kind === 'app-window'
    && !isDesktopDisplayTarget(f.target) && !f.target.compositeWindows?.length },
  { issue: '窗口身份无效', pass: ({ target }: MemberFacts) => !!target && Number.isSafeInteger(target.videoTarget.pid)
    && target.videoTarget.pid > 0 && /^[1-9]\d*$/.test(target.videoTarget.windowId)
    && Number.isSafeInteger(Number(target.videoTarget.windowId)) },
  { issue: '同一窗口已在其他格中', pass: (f: MemberFacts) => !f.previous.some(item => item.videoTarget.windowId === f.target?.videoTarget.windowId) },
] as const;

export const WORKSPACE_STREAM_SELECTION = MEMBER_CHECKS.flatMap(({ issue, pass }) => [
  { issue, when: pass, op: 'bind' as const },
  { issue, when: (facts: MemberFacts) => !pass(facts), op: 'reject' as const },
]);

function resolveGroup(targets: RemoteWindowStreamTargetManifest[], ids: string[], slots: number[], kind: Props['content']['kind']) {
  const windows: RemoteWindowStreamTargetManifest[] = [];
  for (const [index, id] of ids.entries()) {
    const target = resolveWorkspaceStreamTarget(targets, id, kind);
    const facts = { target, index, count: ids.length, slots, previous: windows, kind };
    for (const check of MEMBER_CHECKS) {
      const plan = decideRow(WORKSPACE_STREAM_SELECTION, row => row.issue === check.issue && row.when(facts));
      if (plan.op === 'reject') throw new Error(`第 ${slots[index] ?? '?'} 格：${plan.issue}`);
    }
    windows.push(target!);
  }
  return windows;
}

// @table:decision object=WorkspacePreparation module=workspace-stream-pane
const PREPARATION = [
  { candidate: false, transactions: null, op: 'live' },
  { candidate: true, transactions: true, op: 'host' },
  { candidate: true, transactions: false, op: 'local' },
] as const;

export function WorkspaceStreamPane(props: Props) {
  const { content, atlasTargets } = props;
  // Reordering the same pane set or choosing a different primary must not
  // destroy the receiver. Membership changes invalidate all pending reads.
  const ids = atlasTargets ?? [content.targetRef];
  const key = JSON.stringify([content.connectionRef, content.kind, ids.map((id, index) => [id, props.atlasSlots?.[index]]).sort()]);
  return <WorkspaceStreamSelection key={key} {...props} atlasTargets={ids} />;
}

function WorkspaceStreamSelection({ slot, content, overlay, atlasTargets, atlasFocus, atlasSlots, workspaceControls = [], workspaceHosts = [],
  workspaceCandidate, onWorkspaceFailure, onWorkspaceReady, onWorkspacePrepared,
  onPrepareStreamHost, renderRemoteWindow, onRequestRemoteWindowStreamStart, onStreamLaunchIntentConsumed, select }: Props & { atlasTargets: string[] }) {
  const members = useRef(atlasTargets).current;
  const slots = useRef(atlasSlots ?? []).current;
  const streamOwner = useRef<string | null>(null);
  const primary = useRef(content.targetRef).current;
  const grouped = members.length !== 1;
  const host = workspaceHosts.find(item => item.id === content.connectionRef);
  const controls = workspaceControls.filter(item => host && sessionSemanticOwnersMatch(host, item));
  const incoming = overlay.pendingStreamLaunchIntent;
  const [launch, setLaunch] = useState<Launch | null>(() => !grouped && !workspaceCandidate && incoming && incoming.target.streamTargetId === content.targetRef
    && controls.some(item => item.id === incoming.sessionId) ? incoming : null);
  const [shared, setShared] = useState<RemoteWindowStreamTargetManifest[]>();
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
  const requestTargets = overlay.requestTargets;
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
      if (!current) return;
      const windows = grouped ? resolveGroup(targets, members, slots, content.kind) : undefined;
      const target = windows ? windows.find(item => item.streamTargetId === primary)
        : resolveWorkspaceStreamTarget(targets, primary, content.kind);
      if (!target) throw new Error('上次的窗口已关闭或无法唯一识别');
      setShared(windows);
      setLaunch({ nonce: Date.now(), sessionId: connectedId, target });
    }).catch(cause => {
      if (current) setError(cause instanceof Error ? cause.message : '无法读取主机窗口');
    });
    return () => { current = false; };
  }, [connectedId, content.kind, error, grouped, launch, members, primary, requestTargets, slots]);
  const focus = atlasFocus ?? content.targetRef;
  const message = !host ? '找不到上次连接的主机' : !requestTargets || !renderRemoteWindow || !onRequestRemoteWindowStreamStart
    ? '当前版本不支持串流' : pendingError || error || (!members.includes(focus) && '所选窗口不在分区中')
      || (awaitingRegistration && registrationExpired && '连接主机超时');
  const phase = useRef<'waiting' | 'ready' | 'failed' | 'cancelled'>('waiting');
  const transaction = useRef<Parameters<WorkspacePreparation>[0] | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  function failure(reason: string) {
    if (phase.current === 'failed' || phase.current === 'cancelled' || !mounted.current || !onWorkspaceFailure) return;
    phase.current = 'failed';
    onWorkspaceFailure(reason);
  }
  useEffect(() => {
    if (message) failure(message);
    else if (workspaceCandidate && launch && !connectedId) failure('候选串流连接已中断');
  }, [message, onWorkspaceFailure, workspaceCandidate, launch, connectedId]);
  if (message || !launch || !renderRemoteWindow || !onRequestRemoteWindowStreamStart) {
    return <div className="workspace-empty">
      {overlay.workspaceTabs}
      <span role={message ? 'alert' : 'status'}>{message || '正在恢复串流…'}</span>
      <button type="button" onClick={select}>重新选择</button>
    </div>;
  }
  return renderRemoteWindow({
    ...overlay, workspacePane: true, activeSessionId: launch.sessionId,
    workspaceCandidate, workspaceSlotId: slot, onWorkspaceFailure: failure,
    onStreamPlaying: (id, target) => {
      if (!workspaceCandidate) return overlay.onStreamPlaying?.(id, target);
      if (phase.current !== 'waiting' || !mounted.current || id !== launch.sessionId || target.streamTargetId !== focus) return;
      phase.current = 'ready';
      onWorkspaceReady?.();
    },
    workspaceAtlasTargets: shared, workspaceAtlasFocus: shared ? focus : undefined,
    resolveLaunchTarget: (selected, targets) => resolveWorkspaceStreamTarget(targets, selected.streamTargetId, content.kind),
    hostId: host?.daemonHostId || content.connectionRef, browserOnly: content.kind === 'host-browser',
    pendingStreamLaunchIntent: launch, onStreamLaunchIntentConsumed,
    sessionTransportReady: Boolean(connectedId),
    startStream: async (id, target, streamId, options) => {
      try {
        if (workspaceCandidate && (streamOwner.current || !mounted.current || phase.current !== 'waiting')) {
          throw new Error('候选串流已重建或失效');
        }
        if (shared && (id !== launch.sessionId || !shared.some(item => item.streamTargetId === target.streamTargetId
          && item.videoTarget.pid === target.videoTarget.pid && item.videoTarget.windowId === target.videoTarget.windowId))) {
          throw new Error('会话或窗口不在当前分区中');
        }
        // A candidate must neither replace nor explicitly evict the live receiver.
        // Keep this owner after promotion so recovery reuses the confirmed stream.
        streamOwner.current ??= workspaceCandidate ? `${slot}/candidate/${streamId}` : slot;
        const policy = decideRow(PREPARATION, row => row.candidate === Boolean(workspaceCandidate)
          && (row.transactions === null || row.transactions === (launch.target.workspaceTransactions === true)));
        if (policy.op !== 'live') {
          if (!onWorkspacePrepared) throw new Error('分区未注册提交和撤销处理');
          onWorkspacePrepared({
            commit: async () => {
              if (!mounted.current || phase.current !== 'ready') throw new Error('候选串流未就绪或已失效');
              if (policy.op === 'local') return;
              if (!transaction.current) throw new Error('主机尚未准备分区');
              await transaction.current.commit();
              if (phase.current !== 'ready') throw new Error('提交期间候选串流已失效');
            },
            cancel: async () => {
              phase.current = 'cancelled';
              await transaction.current?.cancel();
            },
          });
        }
        const register: WorkspacePreparation = control => {
          if (!mounted.current || phase.current !== 'waiting' || transaction.current) throw new Error('候选分区已失效');
          transaction.current = control;
        };
        return await onRequestRemoteWindowStreamStart(id, target, streamId, {
          ...options, workspaceSlotId: streamOwner.current,
          ...(policy.op === 'host' ? { workspacePreparation: register } : {}),
          ...(workspaceCandidate ? { takeover: undefined, evictStreamId: undefined } : {}),
          ...(shared ? { selectedTargets: shared, workspaceAtlasSlots: slots } : {}),
        });
      } catch (cause) {
        failure(cause instanceof Error ? cause.message : '无法启动分区串流');
        throw cause;
      }
    },
  });
}
