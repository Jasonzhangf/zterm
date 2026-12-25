// @policy-table
import { decideWorkspaceExact, decideWorkspaceRange } from '@zterm/shared/workspace/workspace-policy-wasm';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { generateWorkspaceId } from '@zterm/shared';
import type { AndroidWorkspaceState, Host, WorkspaceBookPage, WorkspaceContent } from '../lib/types';
import { MAX_QUAD_PANES, MIN_QUAD_PANES, reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import { workspaceComposition } from '../lib/workspace-composition';
import { releaseRecycledWindow, sameApplication } from '../pages/workspace-stream-target';

export interface WorkspaceLayoutConflict {
  readonly failedStreamId: string;
  readonly connectionRef: string;
  readonly maxEncoders: number;
  readonly message: string;
  readonly activeGroups?: ReadonlyArray<import('@zterm/shared').RemoteWindowActiveEncoderGroup>;
  readonly activeStreams?: ReadonlyArray<{
    streamId: string;
    targetId: string;
    title?: string;
    ownerName?: string;
  }>;
  readonly catalogTargets?: readonly import('../lib/types').RemoteWindowStreamTargetManifest[];
}

type Draft = { layout: AndroidWorkspaceState; page: string; newTab?: string; pane?: string; error?: string; conflict?: WorkspaceLayoutConflict };
export type WorkspaceControl = { commit: () => Promise<void>; cancel: () => Promise<void> };
type Attempt = {
  id: string;
  layout: AndroidWorkspaceState;
  pending: Set<string>;
  candidateGroupIds: ReadonlySet<string>;
  unchangedGroupCount: number;
  phase: 'pending' | 'committing' | 'withdrawing';
  controls: Map<string, WorkspaceControl>;
};
type Editor = Draft & { attempt?: Attempt; notice?: string };

// @table:decisions id=workspace_editor.candidate_group_policy object=WorkspaceCommit module=workspace_editor
const CANDIDATE_GROUP_POLICY = [
  { newTab: true, unchangedInLive: null, op: 'prepare' },
  { newTab: false, unchangedInLive: true, op: 'reuse-live' },
  { newTab: false, unchangedInLive: false, op: 'prepare' },
] as const;

// @table:decisions object=WorkspaceFlow module=workspace_editor
const FLOW = [
  { from: 'live', event: 'edit', op: 'copy' },
  { from: 'live', event: 'choose', op: 'copy-select' },
  { from: 'live', event: 'load', op: 'load-apply' },
  { from: 'overview', event: 'choose', op: 'select' },
  { from: 'overview', event: 'change', op: 'replace' },
  { from: 'overview', event: 'load', op: 'load-apply' },
  { from: 'overview', event: 'apply', op: 'prepare' },
  { from: 'picker', event: 'bind', op: 'bind' },
  { from: 'picker', event: 'bind-batch', op: 'bind-batch' },
  { from: 'picker', event: 'back', op: 'overview' },
  { from: 'overview', event: 'back', op: 'discard' },
  { from: 'pending', event: 'back', op: 'withdraw', message: '正在准备窗口，可以取消。' },
  { from: 'pending', event: 'failed', op: 'withdraw' },
  { from: 'pending', event: 'ready', op: 'ack' },
  { from: 'pending', event: 'prepared', op: 'register' },
  { from: 'committing', event: 'failed', op: 'withdraw' },
  { from: 'committing', event: 'back', op: 'inform', message: '已发送提交，正在等待主机确认，当前无法撤销。' },
  { from: 'committing', event: 'ready', op: 'wait' },
  { from: 'committing', event: 'prepared', op: 'wait' },
  { from: 'withdrawing', event: 'ready', op: 'wait' },
  { from: 'withdrawing', event: 'prepared', op: 'cancelLate' },
  { from: 'withdrawing', event: 'back', op: 'inform', message: '正在撤销，请等待主机确认。' },
  { from: 'withdrawing', event: 'failed', op: 'wait' },
] as const;

export function workspaceBackAction(phase: Attempt['phase']) {
const action = decideWorkspaceExact(FLOW, { from: phase, event: 'back' });
return (!('message' in action)) ? (() => { throw new Error('布局阶段缺少返回提示'); })() : (() => {
return action;
})();
}

const PRIMARY: readonly { readonly occupied: boolean; readonly focused: boolean; readonly allow: boolean }[] = [
  { occupied: false, focused: false, allow: true },
  { occupied: true, focused: false, allow: false },
  { occupied: true, focused: true, allow: true },
];

// @table:decisions object=WorkspaceTerminalTarget module=workspace_editor
const TERMINAL_TARGET = [
  { editing: true, terminal: null, matches: null, allow: false },
  { editing: false, terminal: false, matches: null, allow: false },
  { editing: false, terminal: true, matches: false, allow: false },
  { editing: false, terminal: true, matches: true, allow: true },
] as const;

export function workspacePrimaryAllowed(layout: AndroidWorkspaceState) {
  const occupied = layout.panes.filter(p => p.tabs.length);
  const focused = occupied.some(p => p.id === layout.activePaneId);
  return decideWorkspaceExact(PRIMARY, { occupied: Boolean(occupied.length), focused }).allow;
}

// @table:decisions id=workspace_editor.commit object=WorkspaceCommit module=workspace_editor
const COMMIT = [
  { error: true, direct: null, groups: null, changed: null, op: 'reject' },
  { error: false, direct: true, groups: null, changed: null, op: 'commit' },
  { error: false, direct: false, groups: 0, changed: null, op: 'commit' },
  { error: false, direct: false, groups: 'some', changed: false, op: 'commit' },
  { error: false, direct: false, groups: 'some', changed: true, op: 'prepare' },
] as const;
const DISPLAY = [
  { mode: 'left', enoughPanes: true, op: 'grid' },
  { mode: 'left', enoughPanes: false, op: 'single' },
  { mode: 'bottom', enoughPanes: true, op: 'grid' },
  { mode: 'bottom', enoughPanes: false, op: 'single' },
  { mode: 'none', enoughPanes: null, op: 'single' },
] as const;

// @table:decisions id=workspace_editor.bind_target object=WorkspaceBinding module=workspace_editor
const BIND_TARGET = [
  { exact: true, uniqueMissing: null, op: 'refresh' },
  { exact: false, uniqueMissing: true, op: 'reopen' },
  { exact: false, uniqueMissing: false, op: 'assign' },
] as const;

type StreamContent = Exclude<WorkspaceContent, { kind: 'tui' }>;

function boundPane(layout: AndroidWorkspaceState, selected: WorkspaceContent, available?: readonly StreamContent[]) {
return (selected.kind === 'tui') ? (() => { return { layout, existing: undefined }; })() : (() => {
const candidates = layout.panes.flatMap(pane => {
    const saved = pane.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    return saved && saved.kind !== 'tui' && saved.connectionRef === selected.connectionRef ? [{ pane, saved }] : [];
  });
const sameWindow = (saved: StreamContent, live: StreamContent) => saved.connectionRef === live.connectionRef
    && saved.targetRef === live.targetRef && sameApplication(saved, live) !== false;
const exact = candidates.find(({ saved }) => sameWindow(saved, selected));
const catalog = available?.some(item => sameWindow(selected, item)) ? available : undefined;
const missing = candidates.filter(({ saved }) => catalog && !catalog.some(item => sameWindow(saved, item))
    && sameApplication(saved, selected) === true);
layout = releaseRecycledWindow(layout, selected);
const plan = decideWorkspaceExact(BIND_TARGET, { exact: Boolean(exact), uniqueMissing: missing.length === 1 });
return plan.op === 'refresh' ? { layout, existing: exact!.pane } : plan.op === 'reopen' ? { layout, existing: missing[0]!.pane } : { layout, existing: undefined };
})();
}

// @table:decisions object=WorkspaceMutation module=workspace_editor
const MUTATIONS = [
  { changed: null, lostPrimary: true, minCount: 1, maxCount: 1, op: 'confirm-only' },
  { changed: null, lostPrimary: true, minCount: 2, maxCount: MAX_QUAD_PANES, op: 'choose-focus' },
  { changed: null, lostPrimary: true, minCount: 0, maxCount: 0, op: 'project' },
  { changed: false, lostPrimary: false, minCount: null, maxCount: null, op: 'project' },
  { changed: true, lostPrimary: false, minCount: null, maxCount: null, op: 'apply' },
] as const;

export const APPEND_WORKSPACE_PANE_ID = '__append__';

function draftLayout(layout: AndroidWorkspaceState) {
const occupied = layout.panes.filter((pane) => pane.tabs.length > 0);
return (occupied.length === 0) ? (() => {
    const first = layout.panes[0]!;
    return { ...layout, panes: [{ ...first, size: 1 }], activePaneId: first.id };
  })() : (() => {
const activePaneId = occupied.some((pane) => pane.id === layout.activePaneId)
    ? layout.activePaneId
    : occupied[0]!.id;
const normalized = occupied.map((pane) => ({ ...pane, size: 1 / occupied.length }));
return {
    ...layout,
    panes: normalized,
    activePaneId,
    ...(occupied.length >= 2 ? { quadLayout: layout.quadLayout ?? 'bottom' } : {}),
  };
})();
}

function appliedLayout(layout: AndroidWorkspaceState) {
const enoughPanes = layout.panes.length >= MIN_QUAD_PANES;
const display = decideWorkspaceExact(DISPLAY, { mode: layout.quadLayout ?? 'none', enoughPanes });
const main = layout.panes.find(pane => pane.id === layout.activePaneId);
return (!main) ? (() => { throw new Error('主位已不存在'); })() : (() => {
return reconcileWorkspaceSplitTree(display.op === 'single'
    ? { activePaneId: main.id, panes: [{ ...main, size: 1 }] } : layout);
})();
}

export function useWorkspaceEditor(
  page: WorkspaceBookPage,
  commit: (layout: AndroidWorkspaceState, newTab?: string) => void,
  hosts?: readonly Host[],
  options?: { readonly directCommit?: boolean },
) {
  const [editor, setEditor] = useState<Editor>();
  const [liveKey, setLiveKey] = useState('initial');
  const [groupRevisions, setGroupRevisions] = useState<Record<string, string>>({});
  const current = useRef<Editor | undefined>(undefined);
  const pane = page.layout.panes.find(item => item.id === page.layout.activePaneId);
  const tab = pane?.tabs.find(item => item.id === pane.activeTabId);
  const terminal = tab && (!tab.content || tab.content.kind === 'tui') ? tab.sessionId : undefined;
  const latest = useRef<typeof terminal>(undefined);
  useLayoutEffect(() => {
    latest.current = terminal;
    return () => { latest.current = undefined; };
  }, [page.id, terminal]);
  const terminalTarget = useCallback((requested?: string) => {
    const target = latest.current;
    const matches = target === terminal && (requested === undefined || requested === target);
    const plan = decideWorkspaceExact(TERMINAL_TARGET, {
      editing: Boolean(current.current),
      terminal: Boolean(target),
      matches,
    });
    return plan.allow ? target : undefined;
  }, [terminal]);
  function update(next?: Editor) {
    current.current = next;
    setEditor(next);
  }
  function send(event: typeof FLOW[number]['event'], data: {
    pane?: string; layout?: AndroidWorkspaceState; content?: WorkspaceContent;
    contents?: readonly WorkspaceContent[];
    autoApply?: boolean;
    /** Complete target directory for the selected host, before picker filtering. */
    catalog?: readonly StreamContent[];
    attempt?: string; group?: string; error?: string; conflict?: WorkspaceLayoutConflict; page?: WorkspaceBookPage; control?: WorkspaceControl;
  } = {}) {
const prev = current.current;
const origin = data.page ?? page;
return (data.attempt && (prev?.attempt?.id !== data.attempt || prev.page !== page.id)) ? (() => { return; })() : (() => {
const state = !prev ? 'live' : prev.attempt?.phase ?? (prev.pane ? 'picker' : 'overview');
const plan = decideWorkspaceExact(FLOW, { from: state, event });
__policyT1: __policySw1001: {
const __policyDisc1001 = (plan.op);
let __policyActive1001 = false;
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('copy');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('copy-select');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        update({ page: page.id, newTab: data.page && data.page.id !== page.id ? data.page.id : undefined, pane: data.pane,
          layout: draftLayout(origin.layout) });
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('select');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
update({ ...prev!, pane: data.pane, error: undefined, conflict: undefined });
break __policyT1;
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('replace');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
update({ ...prev!, layout: data.layout!, error: undefined, conflict: undefined });
break __policyT1;
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('load-apply');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        const nextLayout = { ...draftLayout(data.layout!), quadLayout: data.layout!.quadLayout };
        ((!prev) ? (() => {
          update({
            page: page.id,
            newTab: data.page && data.page.id !== page.id ? data.page.id : undefined,
            layout: nextLayout,
          });
        })() : (() => {
          send('change', { layout: nextLayout });
        })());
        send('apply');
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('overview');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
update({ ...prev!, pane: undefined });
break __policyT1;
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('discard');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
update();
break __policyT1;
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('wait');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
break __policyT1;
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('inform');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
update({ ...prev!, notice: (plan as { message: string }).message });
break __policyT1;
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('register');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        const attempt = prev!.attempt!;
        ((attempt.pending.has(data.group!)) ? (() => { attempt.controls.set(data.group!, data.control!); })() : undefined);
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('cancelLate');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        void data.control!.cancel().catch(error => console.error('取消延迟的布局请求失败', error));
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('withdraw');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        const attempt = prev!.attempt!;
        const cancelling = { ...attempt, phase: 'withdrawing' as const };
        update({ ...prev!, notice: undefined, attempt: cancelling });
        void Promise.allSettled(Array.from(attempt.controls.values(), control => control.cancel())).then(results => {
return (current.current?.attempt !== cancelling) ? (() => { return; })() : (() => {
const failed = results.find(r => r.status === 'rejected');
((failed) ? (() => {
            console.warn('布局撤销通知未确认', failed.reason);
          })() : undefined);
update({ ...prev!, notice: undefined, attempt: undefined, error: data.error, conflict: data.conflict });
})();
});
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('bind');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        const { pane } = prev!;
        const content = data.content!;
        const { layout, existing } = boundPane(prev!.layout, content, data.catalog);
        for (let __policyOnce4 = (existing) ? 1 : 0; __policyOnce4-- > 0;) {
          const tabs = existing!.tabs.map(tab => tab.id === existing!.activeTabId ? { ...tab, content } : tab);
          const panes = layout.panes.map(p => p === existing ? { ...p, tabs } : p);
          update({ page: prev!.page, newTab: prev!.newTab, conflict: undefined, layout: { ...layout, panes, activePaneId: existing!.id } });
          break __policyT1;
        }
        const id = content.kind === 'tui' ? 'tab-' + content.sessionId : generateWorkspaceId('stream');
        const tab = { id, sessionId: content.kind === 'tui' ? content.sessionId : id, content };
        let panes = layout.panes;
        let boundPaneId = pane!;
        for (const __policyCond1 of [(pane === APPEND_WORKSPACE_PANE_ID)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
          const emptyIdx = panes.findIndex(p => p.tabs.length === 0);
          for (const __policyCond1 of [(emptyIdx >= 0)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
            boundPaneId = panes[emptyIdx]!.id;
            panes = panes.map((p, idx) => idx === emptyIdx ? { ...p, activeTabId: id, tabs: [tab] } : p);
          } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond5 of [(panes.length < MAX_QUAD_PANES)]) { for (let __policyOnce5 = __policyCond5 ? 1 : 0; __policyOnce5-- > 0;) {
            boundPaneId = generateWorkspaceId('pane');
            panes = [...panes, { id: boundPaneId, size: 1, activeTabId: id, tabs: [tab] }];
          } for (let __policyElse5 = __policyCond5 ? 0 : 1; __policyElse5-- > 0;) {
            update({ ...prev!, pane: undefined, error: `最多支持 ${MAX_QUAD_PANES} 个槽位` });
            break __policyT1;
          } } } }
        } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
          panes = layout.panes.map(p => p.id === pane ? { ...p, activeTabId: id, tabs: [tab] } : p);
        } }
        const occupied = panes.filter(p => p.tabs.length);
        const binding = decideWorkspaceRange(BIND, { mode: layout.quadLayout ?? 'none' }, occupied.length, 'minCount', 'maxCount');
        const normalizedPanes = panes.map(p => ({ ...p, size: 1 / panes.length }));
        update({ page: prev!.page, newTab: prev!.newTab, conflict: undefined, layout: { ...layout, panes: normalizedPanes,
          activePaneId: binding.focus === 'selected' ? boundPaneId : layout.activePaneId,
          quadLayout: binding.orientation === 'expand' ? 'bottom' : layout.quadLayout } });
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('bind-batch');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        const items = data.contents ?? [];
        for (let __policyOnce6 = (items.length === 0) ? 1 : 0; __policyOnce6-- > 0;) {
          update({ ...prev!, pane: undefined });
          break __policyT1;
        }
        let layout = prev!.layout;
        let panes = layout.panes.map(p => ({ ...p, tabs: [...p.tabs] }));
        let activePaneId = layout.activePaneId;
        let firstFilledPaneId: string | undefined;
        let startPaneConsumed = false;

        __policyT2: for (const content of items) {
          const { layout: dedupedLayout, existing } = boundPane({ ...layout, panes, activePaneId }, content, data.catalog);
          layout = dedupedLayout;
          panes = layout.panes.map(p => ({ ...p, tabs: [...p.tabs] }));
          for (let __policyOnce2 = (existing) ? 1 : 0; __policyOnce2-- > 0;) {
            const idx = panes.findIndex(p => p.id === existing!.id);
            ((idx >= 0) ? (() => {
              panes[idx] = {
                ...panes[idx]!,
                tabs: panes[idx]!.tabs.map(tab => tab.id === panes[idx]!.activeTabId ? { ...tab, content } : tab),
              };
              ((!firstFilledPaneId) ? (() => { firstFilledPaneId = panes[idx]!.id; })() : undefined);
            })() : undefined);
            continue __policyT2;
          }
          // Prefer requested empty pane first, then next empty pane, else append up to MAX_QUAD_PANES.
          let targetIdx = -1;
          ((!startPaneConsumed && prev!.pane && prev!.pane !== APPEND_WORKSPACE_PANE_ID) ? (() => {
            const requestedIdx = panes.findIndex(p => p.id === prev!.pane);
            ((requestedIdx >= 0 && panes[requestedIdx]!.tabs.length === 0) ? (() => {
              targetIdx = requestedIdx;
              startPaneConsumed = true;
            })() : undefined);
          })() : undefined);
          ((targetIdx < 0) ? (() => {
            targetIdx = panes.findIndex(p => p.tabs.length === 0);
          })() : undefined);
          ((targetIdx < 0 && panes.length < MAX_QUAD_PANES) ? (() => {
            const newPane = { id: generateWorkspaceId('pane'), size: 1, tabs: [], activeTabId: '' };
            panes.push(newPane);
            targetIdx = panes.length - 1;
          })() : undefined);
          ((targetIdx < 0 && !startPaneConsumed && prev!.pane && prev!.pane !== APPEND_WORKSPACE_PANE_ID) ? (() => {
            targetIdx = panes.findIndex(p => p.id === prev!.pane);
            startPaneConsumed = true;
          })() : undefined);
          for (let __policyOnce12 = (targetIdx < 0) ? 1 : 0; __policyOnce12-- > 0;) { break __policyT2; }
          const id = content.kind === 'tui' ? 'tab-' + content.sessionId : generateWorkspaceId('stream');
          const tab = { id, sessionId: content.kind === 'tui' ? content.sessionId : id, content };
          panes[targetIdx] = { ...panes[targetIdx]!, activeTabId: id, tabs: [tab] };
          ((!firstFilledPaneId) ? (() => { firstFilledPaneId = panes[targetIdx]!.id; })() : undefined);
        }

        const occupied = panes.filter(p => p.tabs.length);
        const activeIsOccupied = occupied.some(p => p.id === activePaneId);
        const nextActivePaneId = activeIsOccupied ? activePaneId : (firstFilledPaneId ?? occupied[0]?.id ?? activePaneId);
        const binding = decideWorkspaceRange(BIND, { mode: layout.quadLayout ?? 'none' }, occupied.length, 'minCount', 'maxCount');
        const normalizedPanes = panes.map(p => ({ ...p, size: 1 / panes.length }));
        update({
          page: prev!.page,
          newTab: prev!.newTab,
          conflict: undefined,
          layout: {
            ...layout,
            panes: normalizedPanes,
            activePaneId: binding.focus === 'selected' && firstFilledPaneId ? firstFilledPaneId : nextActivePaneId,
            quadLayout: binding.orientation === 'expand' ? 'bottom' : layout.quadLayout,
          },
        });
        ((data.autoApply) ? (() => {
          send('apply');
        })() : undefined);
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('prepare');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        const draft = prev!.layout;
        for (let __policyOnce15 = (!workspacePrimaryAllowed(draft)) ? 1 : 0; __policyOnce15-- > 0;) {
          update({ ...prev!, error: '请选择新的主位' });
          break __policyT1;
        }
        const layout = appliedLayout(prev!.layout);
        const next = workspaceComposition(layout, hosts);
        const old = workspaceComposition(page.layout, hosts);
        const plan = decideWorkspaceExact(COMMIT, {
          error: Boolean(next.error),
          direct: Boolean(options?.directCommit),
          groups: next.groups.length > 0 ? 'some' : 0,
          changed: Boolean(prev!.newTab) || old.signature !== next.signature,
        });
        __policyT3: __policySw2: {
const __policyDisc2 = (plan.op);
let __policyActive2 = false;
__policyActive2 = __policyActive2 || __policyDisc2 === ('reject');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
update({ ...prev!, error: next.error });
break __policyT3;
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('commit');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
update();
commit(layout, prev!.newTab);
break __policyT3;
}
__policyActive2 = __policyActive2 || __policyDisc2 === ('prepare');
for (let __policyRun2 = __policyActive2 ? 1 : 0; __policyRun2-- > 0;) {
{
            const oldSignatures = new Set(Object.values(old.groupSignatures));
            const isNewTab = Boolean(prev!.newTab);
            const groupsToPrepare = next.groups.filter((group) => {
              const unchangedInLive = oldSignatures.has(next.groupSignatures[group.id] ?? '');
              return decideWorkspaceExact(CANDIDATE_GROUP_POLICY, {
                newTab: isNewTab,
                unchangedInLive,
              }).op === 'prepare';
            });
            for (let __policyOnce16 = (groupsToPrepare.length === 0) ? 1 : 0; __policyOnce16-- > 0;) {
              update();
              commit(layout, prev!.newTab);
              break __policyT3;
            }
            const candidateIds = new Set(groupsToPrepare.map(group => group.id));
            update({ ...prev!, error: undefined, conflict: undefined, attempt: {
              id: generateWorkspaceId('apply'),
              layout,
              pending: new Set(candidateIds),
              candidateGroupIds: candidateIds,
              unchangedGroupCount: next.groups.length - groupsToPrepare.length,
              phase: 'pending',
              controls: new Map(),
            } });
            break __policyT3;
          }
}
}
        break __policyT1;
      }
}
__policyActive1001 = __policyActive1001 || __policyDisc1001 === ('ack');
for (let __policyRun1001 = __policyActive1001 ? 1 : 0; __policyRun1001-- > 0;) {
{
        const attempt = prev!.attempt!;
        const pending = new Set(attempt.pending);
        for (let __policyOnce17 = (!pending.delete(data.group!)) ? 1 : 0; __policyOnce17-- > 0;) { return; }
        for (let __policyOnce18 = (!attempt.controls.has(data.group!)) ? 1 : 0; __policyOnce18-- > 0;) {
          send('failed', { attempt: attempt.id, error: '主机未提供布局确认通道' });
          return;
        }
        for (let __policyOnce19 = (pending.size) ? 1 : 0; __policyOnce19-- > 0;) { update({ ...prev!, attempt: { ...attempt, pending } }); return; }
        const committing = { ...attempt, phase: 'committing' as const, pending };
        update({ ...prev!, attempt: committing });
        void Promise.allSettled(Array.from(attempt.controls.values(), control => control.commit())).then(results => {
return (current.current?.attempt !== committing) ? (() => { return; })() : (() => {
const failed = results.find(r => r.status === 'rejected');
return (failed) ? (() => {
            const partial = results.some(r => r.status === 'fulfilled');
            send('failed', { attempt: attempt.id, error:
              (partial ? '部分主机已提交，请核对远端布局 · ' : '布局未确认 · ') + String(failed.reason) });
            return;
          })() : (() => {
update();
((attempt.unchangedGroupCount === 0) ? (() => {
            setLiveKey(attempt.id);
          })() : (() => {
            setGroupRevisions((prevRevisions) => {
              const nextRevisions = { ...prevRevisions };
              for (const gid of attempt.candidateGroupIds) {
                nextRevisions[gid] = attempt.id;
              }
              return nextRevisions;
            });
          })());
commit(attempt.layout, prev!.newTab);
})();
})();
});
        break __policyT1;
      }
}
}
})();
}
  function changeLayout(layout: AndroidWorkspaceState) {
return (current.current) ? (() => { return; })() : (() => {
const old = workspaceComposition(page.layout, hosts);
const next = workspaceComposition(layout, hosts);
const remaining = layout.panes.filter(pane => pane.tabs.length);
const focused = page.layout.activePaneId;
const lostPrimary = page.layout.panes.some(p => p.id === focused && p.tabs.length)
      && !remaining.some(pane => pane.id === focused);
const nextPrimaryAlreadyResolved = lostPrimary
      && layout.activePaneId !== focused
      && remaining.some(pane => pane.id === layout.activePaneId);
const plan = decideWorkspaceRange(
      MUTATIONS,
      {
        changed: old.signature !== next.signature,
        lostPrimary: lostPrimary && !nextPrimaryAlreadyResolved,
      },
      remaining.length,
      'minCount',
      'maxCount',
    );
__policyT4: __policySw3: {
const __policyDisc3 = (plan.op);
let __policyActive3 = false;
__policyActive3 = __policyActive3 || __policyDisc3 === ('project');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
commit(layout);
break __policyT4;
}
__policyActive3 = __policyActive3 || __policyDisc3 === ('confirm-only');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
update({ page: page.id, layout: draftLayout(layout) });
break __policyT4;
}
__policyActive3 = __policyActive3 || __policyDisc3 === ('choose-focus');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
update({ page: page.id, layout: { ...layout, activePaneId: page.layout.activePaneId },
          error: '主位已移除，请选择新的主位' });
break __policyT4;
}
__policyActive3 = __policyActive3 || __policyDisc3 === ('apply');
for (let __policyRun3 = __policyActive3 ? 1 : 0; __policyRun3-- > 0;) {
send('edit');
send('change', { layout: draftLayout(layout) });
send('apply');
break __policyT4;
}
}
})();
}
  return { editor, liveKey, groupRevisions, send, changeLayout, terminalTarget, discard: () => update() };
}

// @table:decisions id=workspace_editor.bind object=WorkspaceBinding module=workspace_editor
const BIND = [
  { minCount: 1, maxCount: 1, mode: '*', focus: 'selected', orientation: 'retain' },
  { minCount: 2, maxCount: MAX_QUAD_PANES, mode: 'none', focus: 'retain', orientation: 'expand' },
  { minCount: 2, maxCount: MAX_QUAD_PANES, mode: 'left', focus: 'retain', orientation: 'retain' },
  { minCount: 2, maxCount: MAX_QUAD_PANES, mode: 'bottom', focus: 'retain', orientation: 'retain' },
] as const;
