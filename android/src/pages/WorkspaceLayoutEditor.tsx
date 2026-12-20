import type { ReactNode } from 'react';
import { decideRow, l0TableDecide } from '@zterm/shared';
import type { AndroidWorkspacePane, AndroidWorkspaceState, Host } from '../lib/types';
import { resolveCanonicalMachineGroupKey } from '../lib/workspace-composition';
import { closeQuadPane, MAX_QUAD_PANES } from '../lib/workspace-split-tree';
import { APPEND_WORKSPACE_PANE_ID, workspaceBackAction, workspacePrimaryAllowed } from '../hooks/useWorkspaceEditor';
import { WorkspaceLayoutLibrary } from './WorkspaceLayoutLibrary';
import './WorkspaceLayoutEditor.css';

interface Props {
  layout: AndroidWorkspaceState;
  onChange: (layout: AndroidWorkspaceState) => void;
  onChoose: (paneId: string, options?: { multiSelect?: boolean }) => void;
  onCancel: () => void;
  onBack?: () => void;
  onExit?: () => void;
  onApply: () => void;
  onLoad: (layout: AndroidWorkspaceState) => void;
  picker?: ReactNode;
  editingPaneId?: string;
  editingMultiSelect?: boolean;
  phase?: Parameters<typeof workspaceBackAction>[0];
  notice?: string;
  error?: string;
  hostName?: (connectionRef: string) => string | undefined;
  hosts?: readonly Host[];
  relayBaseUrl?: string;
  relayAccessToken?: string;
}

// @table:ui object=WorkspaceLayoutEditor kind=display_options module=WorkspaceLayoutEditor
const DISPLAY_OPTIONS = [
  { mode: 'left', label: '左大右三', lines: 'M15 2v16M15 7h8M15 13h8' },
  { mode: 'bottom', label: '上三下大', lines: 'M1 8h22M8 2v6M16 2v6' },
  { mode: undefined, label: '单屏', lines: '' },
] as const;

// @table:decisions object=WorkspaceLayoutEditor module=workspace_layout_editor
const SLOT_ROWS = [
  { content: 'empty', main: null, label: '添加', promote: false, remove: false },
  { content: 'assigned', main: true, label: '替换', promote: false, remove: true },
  { content: 'assigned', main: false, label: '替换', promote: true, remove: true },
] as const;

// @table:decisions object=WorkspaceLayoutApply module=workspace_layout_editor
const APPLY_ROWS = [
  { quad: true, multiple: null, note: '选择主位和其他窗口，应用后生效。', label: '应用' },
  { quad: false, multiple: false, note: '单屏仅保留第 {slot} 格，不会关闭其他远程应用。', label: '应用' },
  { quad: false, multiple: true, note: '已选择 {count} 项。要同时显示，请选择“左大右三”或“上三下大”。', label: '仅应用第 {slot} 格' },
] as const;

// @table:decisions object=SyncedWindowGroupSync module=workspace_layout_editor
const SLOT_MERGE_TOGGLE_ROWS = [
  { eligible: false, sameHostMultiple: null, showToggle: false },
  { eligible: true, sameHostMultiple: false, showToggle: false },
  { eligible: true, sameHostMultiple: true, showToggle: true },
] as const;

// @table:decisions object=SyncedWindowGroupSync module=workspace_layout_editor
const VISIBLE_SLOTS_POLICY = [
  { quad: true, mode: 'all' as const },
  { quad: false, mode: 'single' as const },
] as const;

function getMergeEligibleStreamContent(pane: AndroidWorkspacePane) {
  const content = pane.tabs.find(item => item.id === pane.activeTabId)?.content;
  if (!content || (content.kind !== 'stream' && content.kind !== 'host-browser')) return null;
  if (/^(?:app-window:0:display:|display:)/.test(content.targetRef)) return null;
  return content;
}

function toggleSlotMergeIsolation(
  layout: AndroidWorkspaceState,
  paneId: string,
  merged: boolean,
): AndroidWorkspaceState {
  return {
    ...layout,
    panes: layout.panes.map((pane) => {
      if (pane.id !== paneId) return pane;
      const nextTabs = pane.tabs.map((tab) => {
        if (tab.id !== pane.activeTabId || !tab.content || tab.content.kind === 'tui') return tab;
        const nextContent = { ...tab.content };
        if (merged) {
          delete nextContent.streamIsolation;
        } else {
          nextContent.streamIsolation = 'solo';
        }
        return { ...tab, content: nextContent };
      });
      return { ...pane, tabs: nextTabs };
    }),
  };
}

function describePane(pane: AndroidWorkspacePane, hostName: Props['hostName']) {
  const tab = pane.tabs.find(item => item.id === pane.activeTabId);
  if (!tab) return null;
  const item = tab.content;
  const ref = item?.connectionRef;
  const host = ref && (hostName?.(ref) || ref);
  const kind = item?.kind ?? 'tui';
  const type = { tui: '终端', stream: '窗口串流', 'host-browser': '浏览器' }[kind];
  const title = !item || item.kind === 'tui' ? tab.sessionId : item.title || item.targetRef;
  return { title, subtitle: [host, type].filter(Boolean).join(' · ') };
}

export function WorkspaceLayoutEditor({ layout, onChange, onChoose, onCancel, onBack, onExit, onApply, onLoad, picker,
  editingPaneId, editingMultiSelect = false, phase, notice, error, hostName, hosts, relayBaseUrl, relayAccessToken }: Props) {
  const back = phase && workspaceBackAction(phase);
  const busy = Boolean(phase);
  const allowed = workspacePrimaryAllowed(layout);
  const slots = layout.panes.map((pane, index) => {
    const mergeContent = getMergeEligibleStreamContent(pane);
    const machineKey = mergeContent ? resolveCanonicalMachineGroupKey(mergeContent.connectionRef, hosts) : null;
    return {
      pane,
      number: index + 1,
      details: describePane(pane, hostName),
      main: pane.id === layout.activePaneId,
      mergeContent,
      machineKey,
    };
  });
  const machineEligibleCounts = new Map<string, number>();
  for (const slot of slots) {
    if (!slot.machineKey) continue;
    machineEligibleCounts.set(slot.machineKey, (machineEligibleCounts.get(slot.machineKey) ?? 0) + 1);
  }
  const editing = slots.find(slot => slot.pane.id === editingPaneId);
  const primary = slots.find(slot => slot.main);
  const occupiedSlots = slots.filter(slot => slot.details);
  const count = occupiedSlots.length;
  const isQuad = layout.quadLayout !== undefined;
  const slotVisibility = l0TableDecide(VISIBLE_SLOTS_POLICY, { quad: isQuad });
  const visibleSlots = slotVisibility.mode === 'single'
    ? [primary ?? occupiedSlots[0] ?? slots[0]].filter(Boolean)
    : occupiedSlots;
  const isSingle = slotVisibility.mode === 'single';
  const canAddSlot = count < MAX_QUAD_PANES;
  const apply = decideRow(APPLY_ROWS, row => row.quad === isQuad
    && (row.multiple === null || row.multiple === (count > 1)));
  const format = (text: string) => text.replace('{slot}', String(primary?.number)).replace('{count}', String(count));
  return <section className="workspace-layout-editor" data-testid="workspace-layout-editor"
    role="dialog" aria-modal="true" aria-label="分区布局" aria-busy={busy}>
    <header className="wle-heading">
      {onBack && <button type="button" className="wle-nav" aria-label="返回上一级"
        disabled={back?.op === 'inform'} onClick={onBack}>← 返回</button>}
      <h1>{picker != null ? (editingMultiSelect ? '批量选择内容' : (editing?.number != null ? `第 ${editing.number} 格` : '选择内容')) : '分区布局'}</h1>
      {picker != null && !editingMultiSelect && editing?.details && <span title={editing.details.title}>将替换 · {editing.details.title}</span>}
      {picker == null && isQuad && <button type="button" className="wle-nav" data-testid="workspace-layout-batch-add" disabled={busy || !canAddSlot}
        onClick={() => onChoose(APPEND_WORKSPACE_PANE_ID, { multiSelect: true })}>＋ 新增内容</button>}
      {picker == null && !isQuad && <button type="button" className="wle-nav" data-testid="workspace-layout-choose-host" disabled={busy}
        onClick={() => onChoose(layout.activePaneId)}>选择主机</button>}
      {onExit && <button type="button" className="wle-nav wle-exit" disabled={busy} onClick={onExit}>退出布局</button>}
    </header>
    {picker != null ? <>
      {error && <p className="wle-error" role="alert">{error}</p>}
      <div className="wle-picker">{picker}</div>
    </> : <>
      <div className="wle-scroll">
        <div className="wle-content">
          <WorkspaceLayoutLibrary
            layout={layout}
            onLoad={onLoad}
            disabled={busy}
            hosts={hosts}
            relayBaseUrl={relayBaseUrl}
            relayAccessToken={relayAccessToken}
          />
          <div className="wle-modes" role="group" aria-label="展示方式">
            {DISPLAY_OPTIONS.map(option => <button key={option.label} type="button" disabled={busy}
              aria-pressed={layout.quadLayout === option.mode}
              onClick={() => onChange({ ...layout, quadLayout: option.mode })}>
              <svg width="24" height="20" viewBox="0 0 24 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <rect x="1" y="2" width="22" height="16" rx="3" />
                {option.lines && <path d={option.lines} />}
              </svg>{option.label}
            </button>)}
          </div>
          <p className="wle-note" role="status">{allowed ? format(apply.note) : '请选择新的主位'}</p>
          <div className="wle-slots">
            {visibleSlots.length === 0 && (
              <div className="wle-empty-state" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '20px 12px' }}>
                <span style={{ color: 'var(--zterm-panel-muted)', fontSize: 13 }}>当前没有已添加的槽位</span>
                <button
                  type="button"
                  disabled={busy}
                  data-testid="workspace-layout-empty-add"
                  onClick={() => onChoose(APPEND_WORKSPACE_PANE_ID, { multiSelect: true })}
                >
                  ＋ 新增内容
                </button>
              </div>
            )}
            {visibleSlots.map(({ pane, number, details, main, mergeContent, machineKey }) => {
              const row = decideRow(SLOT_ROWS, rule => rule.content === (details ? 'assigned' : 'empty')
                && (rule.main === null || rule.main === main));
              const sameHostMultiple = Boolean(machineKey && (machineEligibleCounts.get(machineKey) ?? 0) >= 2);
              const { showToggle } = decideRow(SLOT_MERGE_TOGGLE_ROWS, rule => rule.eligible === Boolean(mergeContent)
                && (rule.sameHostMultiple === null || rule.sameHostMultiple === sameHostMultiple));
              return <article key={pane.id} aria-label={`第 ${number} 格`} data-main={main}>
                <div className="wle-summary">
                  <span className="wle-number">{number}</span>
                  <div className="wle-title">
                    <strong title={details?.title}>{details?.title ?? '空位'}</strong>
                    {details && <span title={details.subtitle}>{details.subtitle}</span>}
                  </div>
                  {main && details && <span className="wle-badge">主位</span>}
                  {!details && <button type="button" disabled={busy} aria-label={`添加到第 ${number} 格`}
                    onClick={() => onChoose(pane.id, { multiSelect: true })}>＋ {row.label}</button>}
                </div>
                {details && <div className="wle-actions">
                  {showToggle && mergeContent && <label className="wle-merge-toggle" data-testid={`workspace-slot-merge-toggle-${number}`}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={mergeContent.streamIsolation !== 'solo'}
                      aria-label={`第 ${number} 格合并一起串流`}
                      onChange={(event) => onChange(toggleSlotMergeIsolation(layout, pane.id, event.currentTarget.checked))}
                    />
                    <span>合并一起串流</span>
                  </label>}
                  {!isSingle && row.promote && <button type="button" disabled={busy} aria-label={`将第 ${number} 格设为主位`}
                    onClick={() => onChange({ ...layout, activePaneId: pane.id })}>设为主位</button>}
                  <button type="button" disabled={busy} aria-label={`替换第 ${number} 格`} onClick={() => onChoose(pane.id)}>{row.label}</button>
                  {row.remove && <button type="button" disabled={busy} aria-label={`移除第 ${number} 格`}
                    onClick={() => onChange(closeQuadPane(layout, pane.id, true))}>移除</button>}
                </div>}
              </article>;
            })}
          </div>
        </div>
      </div>
      {error && <p className="wle-error" role="alert">{error}</p>}
      {back && <p className="wle-note" role={notice ? 'alert' : 'status'}>{notice ?? back.message}</p>}
      <footer className="wle-footer">
        <button type="button" disabled={back?.op === 'inform'} onClick={onCancel}>取消</button>
        <button type="button" className="wle-apply" disabled={busy || !allowed} onClick={onApply}>
          {busy ? '应用中…' : error && apply.label === '应用' ? '重新应用' : format(apply.label)}
        </button>
      </footer>
    </>}
  </section>;
}
