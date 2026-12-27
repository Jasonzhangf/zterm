import {
  DISPLAY_OPTIONS,
  EDITOR_SURFACE_POLICY,
  PICKER_HEADER_POLICY,
  SLOT_ROWS,
  APPLY_ROWS,
  SLOT_MERGE_TOGGLE_ROWS,
  VISIBLE_SLOTS_POLICY,
  CONFLICT_UI_ROWS,
} from './WorkspaceLayoutEditor.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { ReactNode } from 'react';
import {
  formatSupportedGroupMembers,
  orderSupportedGroupsForPrompt,
  type RemoteWindowActiveEncoderGroup,
} from '@zterm/shared';
import type { AndroidWorkspacePane, AndroidWorkspaceState, Host } from '../lib/types';
import { closeQuadPane, MAX_QUAD_PANES } from '../lib/workspace-split-tree';
import {
  APPEND_WORKSPACE_PANE_ID,
  workspaceBackAction,
  workspacePrimaryAllowed,
  type WorkspaceEditorMode,
  type WorkspaceLayoutConflict,
} from '../hooks/useWorkspaceEditor';
import { WorkspaceLayoutLibrary } from './WorkspaceLayoutLibrary';
import { formatCompactWorkspaceTabLabel } from './workspace-tab-label';
import './WorkspaceLayoutEditor.css';

interface Props {
  layout: AndroidWorkspaceState;
  onChange: (layout: AndroidWorkspaceState) => void;
  onChoose: (paneId: string, options?: { multiSelect?: boolean; mode?: WorkspaceEditorMode }) => void;
  onCancel: () => void;
  onBack?: () => void;
  onExit?: () => void;
  onApply: () => void;
  onLoad: (layout: AndroidWorkspaceState) => void;
  picker?: ReactNode;
  editingPaneId?: string;
  editingMultiSelect?: boolean;
  editorMode?: WorkspaceEditorMode;
  onChooseNewTabArrangement?: (mode: AndroidWorkspaceState['quadLayout']) => void;
  phase?: Parameters<typeof workspaceBackAction>[0];
  notice?: string;
  error?: string;
  conflict?: WorkspaceLayoutConflict;
  onAcceptConflictGroup?: (group: RemoteWindowActiveEncoderGroup, conflict: WorkspaceLayoutConflict) => void;
  hostName?: (connectionRef: string) => string | undefined;
  hosts?: readonly Host[];
  relayBaseUrl?: string;
  relayAccessToken?: string;
}

function updateTabStreamIsolation(
  tab: AndroidWorkspacePane['tabs'][number],
  merged: boolean,
): AndroidWorkspacePane['tabs'][number] {
  const content = tab.content;
  const nextContent = content && content.kind !== 'tui' ? { ...content } : null;
  void (nextContent && (merged ? delete nextContent.streamIsolation : (nextContent.streamIsolation = 'solo')));
  return nextContent ? { ...tab, content: nextContent } : tab;
}

export function toggleSlotMergeIsolation(
  layout: AndroidWorkspaceState,
  paneId: string,
  merged: boolean,
): AndroidWorkspaceState {
  return {
    ...layout,
    panes: layout.panes.map((pane) => (
      pane.id !== paneId ? pane : {
        ...pane,
        tabs: pane.tabs.map((tab) => (
          tab.id === pane.activeTabId ? updateTabStreamIsolation(tab, merged) : tab
        )),
      }
    )),
  };
}

function describePane(pane: AndroidWorkspacePane, hostName: Props['hostName']) {
  const tab = pane.tabs.find(item => item.id === pane.activeTabId);
  const item = tab?.content;
  const ref = item?.connectionRef;
  const host = ref && (hostName?.(ref) || ref);
  const kind = item?.kind ?? 'tui';
  const type = { tui: '终端', stream: '窗口串流', 'host-browser': '浏览器' }[kind];
  const title = !tab
    ? ''
    : !item || item.kind === 'tui'
      ? tab.sessionId
      : formatCompactWorkspaceTabLabel(item, item.ownerName || item.title || item.targetRef);
  return tab ? { title, subtitle: [host, type].filter(Boolean).join(' · ') } : null;
}

function renderArrangementDiagram(lines: string) {
  return (
    <svg width="24" height="20" viewBox="0 0 24 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="1" y="2" width="22" height="16" rx="3" />
      {lines && <path d={lines} />}
    </svg>
  );
}

export function WorkspaceLayoutEditor({
  layout,
  onChange,
  onChoose,
  onCancel,
  onBack,
  onExit,
  onApply,
  onLoad,
  picker,
  editingPaneId,
  editingMultiSelect = false,
  editorMode = 'manage',
  onChooseNewTabArrangement,
  phase,
  notice,
  error,
  conflict,
  onAcceptConflictGroup,
  hostName,
  hosts,
  relayBaseUrl,
  relayAccessToken,
}: Props) {
  const back = phase && workspaceBackAction(phase);
  const busy = Boolean(phase);
  const allowed = workspacePrimaryAllowed(layout);
  const { surface } = decideWorkspaceExact(EDITOR_SURFACE_POLICY, {
    editorMode,
    hasPicker: picker != null,
  });
  const slots = layout.panes.map((pane, index) => ({
    pane,
    number: index + 1,
    details: describePane(pane, hostName),
    main: pane.id === layout.activePaneId,
  }));
  const editing = slots.find(slot => slot.pane.id === editingPaneId);
  const primary = slots.find(slot => slot.main);
  const occupiedSlots = slots.filter(slot => slot.details);
  const count = occupiedSlots.length;
  const isQuad = layout.quadLayout !== undefined;
  const slotVisibility = decideWorkspaceExact(VISIBLE_SLOTS_POLICY, { quad: isQuad });
  const visibleSlots = slotVisibility.mode === 'single'
    ? [primary ?? occupiedSlots[0] ?? slots[0]].filter(Boolean)
    : occupiedSlots;
  const isSingle = slotVisibility.mode === 'single';
  const canAddSlot = count < MAX_QUAD_PANES;
  const apply = decideWorkspaceExact(APPLY_ROWS, { quad: isQuad, multiple: count > 1 });
  const pickerHeader = decideWorkspaceExact(PICKER_HEADER_POLICY, {
    editorMode,
    multiSelect: editingMultiSelect,
    hasSlotNumber: editing?.number != null,
  });
  const selectedArrangementLabel = DISPLAY_OPTIONS.find(option => option.mode === layout.quadLayout)?.label ?? '单屏';
  const supportedGroups = conflict?.activeGroups?.length
    ? orderSupportedGroupsForPrompt(conflict.activeGroups)
    : [];
  const primarySupportedGroup = supportedGroups[0] ?? null;
  const conflictUi = decideWorkspaceExact(CONFLICT_UI_ROWS, {
    hasError: Boolean(error),
    hasSupportedGroups: Boolean(primarySupportedGroup && onAcceptConflictGroup),
  });
  const format = (text: string) => text.replace('{slot}', String(primary?.number)).replace('{count}', String(count));
  const formatPickerTitle = (text: string) => text.replace('{slot}', String(editing?.number ?? ''));

  const conflictPanel = conflictUi.showConflictOptions && conflict && onAcceptConflictGroup ? (
    <div
      className="wle-conflict-panel"
      data-testid="workspace-layout-conflict-panel"
      role="region"
      aria-label="已支持的组合选项"
    >
      <p className="wle-conflict-hint">请选择要切换的已支持组合（确认后自动更新本地组合并应用）：</p>
      <div className="wle-conflict-list">
        {supportedGroups.map((group) => {
          const memberNames = formatSupportedGroupMembers(group);
          const meta = group.suggested
            ? '主机支持组合'
            : `${group.width}×${group.height} · ${group.subscriberCount} 端共享`;
          return (
            <button
              key={group.groupId}
              type="button"
              className="wle-conflict-option"
              data-testid={`workspace-conflict-accept-${group.groupId}`}
              disabled={busy}
              onClick={() => onAcceptConflictGroup(group, conflict)}
            >
              <span className="wle-conflict-yes">是</span>
              <span className="wle-conflict-body">
                <span className="wle-conflict-members">{memberNames}</span>
                <span className="wle-conflict-meta">{meta}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  const dialogFooter = (
    <footer className="wle-footer">
      <button type="button" disabled={back?.op === 'inform'} onClick={onCancel}>取消</button>
      {conflictUi.footerMode === 'accept-supported' && primarySupportedGroup && conflict && onAcceptConflictGroup ? (
        <>
          {error ? (
            <button type="button" disabled={busy || !allowed} onClick={onApply}>
              {busy ? '应用中…' : '重新应用'}
            </button>
          ) : null}
          <button
            type="button"
            className="wle-apply"
            data-testid="workspace-layout-conflict-confirm"
            disabled={busy}
            onClick={() => onAcceptConflictGroup(primarySupportedGroup, conflict)}
          >
            是，使用已支持组合
          </button>
        </>
      ) : (
        <button type="button" className="wle-apply" disabled={busy || !allowed} onClick={onApply}>
          {busy ? '应用中…' : error && apply.label === '应用' ? '重新应用' : format(apply.label)}
        </button>
      )}
    </footer>
  );

  if (surface === 'new-tab-layout-step') {
    return (
      <section
        className="workspace-layout-editor"
        data-testid="workspace-layout-editor"
        data-editor-surface="new-tab-layout-step"
        role="dialog"
        aria-modal="true"
        aria-label="新建标签 · 选择排布"
        aria-busy={busy}
      >
        <header className="wle-heading">
          <button type="button" className="wle-nav" aria-label="返回" disabled={busy} onClick={onCancel}>← 返回</button>
          <h1>新建标签 · 选择排布</h1>
        </header>
        <div className="wle-scroll">
          <div className="wle-content wle-new-tab-step">
            <p className="wle-note" role="status">先选择排布，下一步一次性选择窗口</p>
            <div className="wle-modes" role="group" aria-label="选择排布">
              {DISPLAY_OPTIONS.map(option => (
                <button
                  key={option.label}
                  type="button"
                  disabled={busy}
                  data-testid={`new-tab-arrangement-${option.mode ?? 'single'}`}
                  aria-pressed={layout.quadLayout === option.mode}
                  onClick={() => {
                    onChooseNewTabArrangement
                      ? onChooseNewTabArrangement(option.mode)
                      : onChange({ ...layout, quadLayout: option.mode });
                  }}
                >
                  {renderArrangementDiagram(option.lines)}
                  <span>{option.label}</span>
                </button>
              ))}
            </div>
            <div
              className="wle-saved-disclosure"
              data-testid="new-tab-saved-layouts-disclosure"
            >
              <WorkspaceLayoutLibrary
                layout={layout}
                onLoad={onLoad}
                disabled={busy}
                hosts={hosts}
                relayBaseUrl={relayBaseUrl}
                relayAccessToken={relayAccessToken}
              />
            </div>
          </div>
        </div>
        {error && <p className="wle-error" role="alert">{error}</p>}
      </section>
    );
  }

  if (surface === 'add-pane-status') {
    return (
      <section
        className="workspace-layout-editor"
        data-testid="workspace-layout-editor"
        data-editor-surface="add-pane-status"
        role="dialog"
        aria-modal="true"
        aria-label="添加窗口"
        aria-busy={busy}
      >
        <header className="wle-heading">
          {onBack && (
            <button type="button" className="wle-nav" aria-label="返回上一级"
              disabled={back?.op === 'inform'} onClick={onBack}>← 返回</button>
          )}
          <h1>添加窗口</h1>
        </header>
        <div className="wle-scroll">
          <div className="wle-content">
            {error && <p className="wle-error" role="alert">{error}</p>}
            {back && <p className="wle-note" role={notice ? 'alert' : 'status'}>{notice ?? back.message}</p>}
          </div>
        </div>
        {conflictPanel}
        {dialogFooter}
      </section>
    );
  }

  if (surface === 'picker') {
    return (
      <section
        className="workspace-layout-editor"
        data-testid="workspace-layout-editor"
        data-editor-surface="picker"
        role="dialog"
        aria-modal="true"
        aria-label={formatPickerTitle(pickerHeader.title)}
        aria-busy={busy}
      >
        <header className="wle-heading">
          {onBack && (
            <button type="button" className="wle-nav" aria-label="返回上一级"
              disabled={back?.op === 'inform'} onClick={onBack}>{pickerHeader.backLabel}</button>
          )}
          <h1>{formatPickerTitle(pickerHeader.title)}</h1>
          {editorMode === 'new-tab' && (
            <span className="wle-badge" data-testid="workspace-picker-arrangement-badge">{selectedArrangementLabel}</span>
          )}
          {editorMode === 'add-pane' && pickerHeader.hint && (
            <span data-testid="workspace-picker-context-hint">{pickerHeader.hint}</span>
          )}
          {editorMode === 'manage' && !editingMultiSelect && editing?.details && (
            <span title={editing.details.title}>将替换 · {editing.details.title}</span>
          )}
          {editorMode === 'manage' && !onBack && onExit && (
            <button type="button" className="wle-nav wle-exit" disabled={busy} onClick={onExit}>退出布局</button>
          )}
        </header>
        {error && <p className="wle-error" role="alert">{error}</p>}
        <div className="wle-picker">{picker}</div>
      </section>
    );
  }

  return (
    <section
      className="workspace-layout-editor"
      data-testid="workspace-layout-editor"
      data-editor-surface="manage-overview"
      role="dialog"
      aria-modal="true"
      aria-label="分区布局"
      aria-busy={busy}
    >
      <header className="wle-heading">
        {onBack && (
          <button type="button" className="wle-nav" aria-label="返回上一级"
            disabled={back?.op === 'inform'} onClick={onBack}>← 返回</button>
        )}
        <h1>分区布局</h1>
        {isQuad && (
          <button type="button" className="wle-nav" data-testid="workspace-layout-batch-add" disabled={busy || !canAddSlot}
            onClick={() => onChoose(APPEND_WORKSPACE_PANE_ID, { multiSelect: true })}>＋ 新增内容</button>
        )}
        {!isQuad && (
          <button type="button" className="wle-nav" data-testid="workspace-layout-choose-host" disabled={busy}
            onClick={() => onChoose(layout.activePaneId)}>选择主机</button>
        )}
        {onExit && <button type="button" className="wle-nav wle-exit" disabled={busy} onClick={onExit}>退出布局</button>}
      </header>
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
            {DISPLAY_OPTIONS.map(option => (
              <button key={option.label} type="button" disabled={busy}
                aria-pressed={layout.quadLayout === option.mode}
                onClick={() => onChange({ ...layout, quadLayout: option.mode })}>
                {renderArrangementDiagram(option.lines)}{option.label}
              </button>
            ))}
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
            {visibleSlots.map(({ pane, number, details, main }) => {
              const row = decideWorkspaceExact(SLOT_ROWS, { content: details ? 'assigned' : 'empty', main });
              return (
                <article key={pane.id} aria-label={`第 ${number} 格`} data-main={main}>
                  <div className="wle-summary">
                    <span className="wle-number">{number}</span>
                    <div className="wle-title">
                      <strong title={details?.title}>{details?.title ?? '空位'}</strong>
                      {details && <span title={details.subtitle}>{details.subtitle}</span>}
                    </div>
                    {main && details && <span className="wle-badge">主位</span>}
                    {!details && (
                      <button type="button" disabled={busy} aria-label={`添加到第 ${number} 格`}
                        onClick={() => onChoose(pane.id, { multiSelect: true })}>＋ {row.label}</button>
                    )}
                  </div>
                  {details && (
                    <div className="wle-actions">
                      {!isSingle && row.promote && (
                        <button type="button" disabled={busy} aria-label={`将第 ${number} 格设为主位`}
                          onClick={() => onChange({ ...layout, activePaneId: pane.id })}>设为主位</button>
                      )}
                      <button type="button" disabled={busy} aria-label={`替换第 ${number} 格`} onClick={() => onChoose(pane.id)}>{row.label}</button>
                      {row.remove && (
                        <button type="button" disabled={busy} aria-label={`移除第 ${number} 格`}
                          onClick={() => onChange(closeQuadPane(layout, pane.id, true))}>移除</button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      </div>
      {error && <p className="wle-error" role="alert">{error}</p>}
      {conflictPanel}
      {back && <p className="wle-note" role={notice ? 'alert' : 'status'}>{notice ?? back.message}</p>}
      {dialogFooter}
    </section>
  );
}

export {
  DISPLAY_OPTIONS,
  EDITOR_SURFACE_POLICY,
  PICKER_HEADER_POLICY,
  SLOT_ROWS,
  APPLY_ROWS,
  SLOT_MERGE_TOGGLE_ROWS,
  VISIBLE_SLOTS_POLICY,
  CONFLICT_UI_ROWS,
};
