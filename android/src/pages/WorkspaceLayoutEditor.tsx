import {
  DISPLAY_OPTIONS,
  MAIN_COLUMN_OPTIONS,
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
  ATLAS_POLICY_OVERRIDE_OPTIONS,
  DEFAULT_ATLAS_POLICY_OVERRIDE,
  demotePaneFromQuadMain,
  formatSupportedGroupMembers,
  normalizeAtlasPolicyOverride,
  orderSupportedGroupsForPrompt,
  promotePaneToQuadMain,
  reconcileQuadMainPaneIds,
  reorderQuadPaneIds,
  resolveEffectiveAtlasMode,
  resolveHostStreamGroupSummary,
  resolvePanelActiveTab,
  resolveQuadPaneDisplayRole,
  type AtlasPolicyOverride,
  type AtlasRouteKind,
  type QuadMainColumnCount,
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
  hostRouteKind?: (connectionRef: string) => AtlasRouteKind | string | undefined;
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
  const tab = resolvePanelActiveTab(pane, { fallbackToFirst: false });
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

interface EditorSlotEntry {
  readonly pane: AndroidWorkspacePane;
  readonly number: number;
  readonly details: ReturnType<typeof describePane>;
  readonly main: boolean;
  readonly role: ReturnType<typeof resolveQuadPaneDisplayRole>;
  readonly isStream: boolean;
  readonly isSolo: boolean;
  readonly connectionRef: string;
}

interface EditorHostGroup {
  readonly key: string;
  readonly label: string;
  readonly isStreamGroup: boolean;
  readonly slots: readonly EditorSlotEntry[];
  readonly summaryLabel: string | null;
  readonly summaryMode: string | null;
  readonly soloCount: number;
}

function resolveEditorMainState(
  layout: AndroidWorkspaceState,
  occupiedIds: readonly string[],
): { desiredColumns: QuadMainColumnCount; effectiveMainIds: readonly string[] } {
  const savedMainIds = (layout.quadMainPaneIds ?? []).filter((id) => occupiedIds.includes(id));
  const inferredColumns: QuadMainColumnCount = savedMainIds.length >= 3
    ? 3
    : savedMainIds.length === 2
      ? 2
      : 1;
  const desiredColumns: QuadMainColumnCount = layout.quadMainColumns ?? inferredColumns;
  const seedIds = savedMainIds.length > 0 ? savedMainIds : [layout.activePaneId];
  const effectiveMainIds = occupiedIds.length > 0
    ? reconcileQuadMainPaneIds({
        currentIds: seedIds,
        visibleSlotIds: occupiedIds,
        activePaneId: savedMainIds.includes(layout.activePaneId) || savedMainIds.length === 0
          ? layout.activePaneId
          : savedMainIds[0]!,
        columnCount: desiredColumns,
      })
    : [];
  return { desiredColumns, effectiveMainIds };
}

function buildEditorHostGroups(params: {
  readonly slots: readonly EditorSlotEntry[];
  readonly hostName?: (connectionRef: string) => string | undefined;
  readonly hostRouteKind?: (connectionRef: string) => AtlasRouteKind | string | undefined;
  readonly atlasPolicyOverride: AtlasPolicyOverride;
}): readonly EditorHostGroup[] {
  const { slots, hostName, hostRouteKind, atlasPolicyOverride } = params;
  const streamByHost = slots.reduce<ReadonlyMap<string, readonly EditorSlotEntry[]>>((acc, slot) => {
    const canGroup = slot.isStream && Boolean(slot.connectionRef);
    return canGroup
      ? new Map([...acc, [slot.connectionRef, [...(acc.get(slot.connectionRef) ?? []), slot]]])
      : acc;
  }, new Map());
  const otherSlots = slots.filter((slot) => !(slot.isStream && Boolean(slot.connectionRef)));
  const streamGroups: EditorHostGroup[] = Array.from(streamByHost.entries()).map(([ref, groupSlots]) => {
    const mergedSlots = groupSlots.filter((slot) => !slot.isSolo);
    const soloCount = groupSlots.length - mergedSlots.length;
    const primaryCount = mergedSlots.filter((slot) => slot.role.role === 'main').length;
    const secondaryCount = mergedSlots.length - primaryCount;
    const effectiveAtlasMode = resolveEffectiveAtlasMode({
      override: atlasPolicyOverride,
      routeKind: hostRouteKind?.(ref) ?? 'unknown',
      primaryCount,
    });
    const summary = resolveHostStreamGroupSummary({
      streamCount: groupSlots.length,
      mergedCount: mergedSlots.length,
      soloCount,
      primaryCount,
      secondaryCount,
      effectiveAtlasMode,
    });
    return {
      key: `stream:${ref}`,
      label: hostName?.(ref) || ref,
      isStreamGroup: true,
      slots: groupSlots,
      summaryLabel: summary.label,
      summaryMode: summary.mode,
      soloCount,
    };
  });
  const tuiGroup: readonly EditorHostGroup[] = otherSlots.length > 0
    ? [{
        key: 'tui:other',
        label: '终端会话',
        isStreamGroup: false,
        slots: otherSlots,
        summaryLabel: null,
        summaryMode: null,
        soloCount: 0,
      }]
    : [];
  return [...streamGroups, ...tuiGroup];
}

function reorderOccupiedPanes(
  panes: readonly AndroidWorkspacePane[],
  occupiedIds: readonly string[],
  paneId: string,
  direction: 'up' | 'down',
): AndroidWorkspacePane[] {
  const nextOrder = reorderQuadPaneIds({ ids: occupiedIds, paneId, direction });
  const paneById = new Map(panes.map((pane) => [pane.id, pane] as const));
  const emptyPanes = panes.filter((pane) => pane.tabs.length === 0);
  const orderedOccupied = nextOrder.map((id) => paneById.get(id)).filter((pane): pane is AndroidWorkspacePane => Boolean(pane));
  return [...orderedOccupied, ...emptyPanes];
}

function pruneRemovedPaneFromMainIds(
  layout: AndroidWorkspaceState,
  nextLayout: AndroidWorkspaceState,
  removedPaneId: string,
): AndroidWorkspaceState {
  const hasSaved = Array.isArray(layout.quadMainPaneIds);
  const nextIds = (layout.quadMainPaneIds ?? [])
    .filter((id) => id !== removedPaneId && nextLayout.panes.some((pane) => pane.id === id));
  const patched = hasSaved
    ? (nextIds.length > 0 ? { quadMainPaneIds: nextIds } : { quadMainPaneIds: [nextLayout.activePaneId] })
    : {};
  const { quadMainPaneIds: _drop, ...rest } = nextLayout;
  return hasSaved && nextLayout.panes.length > 1
    ? { ...rest, ...patched }
    : nextLayout.panes.length <= 1
      ? rest
      : nextLayout;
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
  hostRouteKind,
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
  const occupiedPaneIds = layout.panes.filter((pane) => pane.tabs.length > 0).map((pane) => pane.id);
  const isQuad = layout.quadLayout !== undefined;
  const { desiredColumns, effectiveMainIds } = resolveEditorMainState(layout, occupiedPaneIds);
  const atlasPolicyOverride = normalizeAtlasPolicyOverride(layout.atlasPolicyOverride ?? DEFAULT_ATLAS_POLICY_OVERRIDE);
  const slots: EditorSlotEntry[] = layout.panes.map((pane, index) => {
    const activeTab = resolvePanelActiveTab(pane, { fallbackToFirst: false });
    const content = activeTab?.content;
    const isStream = Boolean(content && (content.kind === 'stream' || content.kind === 'host-browser'));
    const isSolo = Boolean(content && content.kind !== 'tui' && content.streamIsolation === 'solo');
    const role = isQuad
      ? resolveQuadPaneDisplayRole({ paneId: pane.id, mainPaneIds: effectiveMainIds })
      : resolveQuadPaneDisplayRole({ paneId: pane.id, mainPaneIds: [layout.activePaneId] });
    return {
      pane,
      number: index + 1,
      details: describePane(pane, hostName),
      main: isQuad ? role.role === 'main' : pane.id === layout.activePaneId,
      role,
      isStream,
      isSolo,
      connectionRef: content?.connectionRef?.trim() ?? '',
    };
  });
  const editing = slots.find(slot => slot.pane.id === editingPaneId);
  const primary = slots.find(slot => slot.pane.id === layout.activePaneId) ?? slots.find(slot => slot.main);
  const occupiedSlots = slots.filter(slot => slot.details);
  const count = occupiedSlots.length;
  const slotVisibility = decideWorkspaceExact(VISIBLE_SLOTS_POLICY, { quad: isQuad });
  const visibleSlots = slotVisibility.mode === 'single'
    ? [primary ?? occupiedSlots[0] ?? slots[0]].filter(Boolean)
    : occupiedSlots;
  const isSingle = slotVisibility.mode === 'single';
  const hasStreamSlot = occupiedSlots.some((slot) => slot.isStream);
  const hostGroups = isSingle
    ? []
    : buildEditorHostGroups({
        slots: visibleSlots,
        hostName,
        hostRouteKind,
        atlasPolicyOverride,
      });
  const streamCountByHost = occupiedSlots.reduce<ReadonlyMap<string, number>>((acc, slot) => (
    slot.isStream && slot.connectionRef
      ? new Map([...acc, [slot.connectionRef, (acc.get(slot.connectionRef) ?? 0) + 1]])
      : acc
  ), new Map());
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

  const handleSelectMainColumns = (columns: QuadMainColumnCount) => {
    const nextMainIds = occupiedPaneIds.length > 0
      ? reconcileQuadMainPaneIds({
          currentIds: effectiveMainIds,
          visibleSlotIds: occupiedPaneIds,
          activePaneId: layout.activePaneId,
          columnCount: columns,
        })
      : [];
    onChange({
      ...layout,
      quadMainColumns: columns,
      ...(nextMainIds.length > 0 ? { quadMainPaneIds: [...nextMainIds] } : {}),
    });
  };

  const handleSelectAtlasPolicy = (override: AtlasPolicyOverride) => {
    onChange({
      ...layout,
      atlasPolicyOverride: override,
    });
  };

  const handlePromoteSlot = (paneId: string) => {
    const nextMainIds = promotePaneToQuadMain({
      currentMainIds: effectiveMainIds,
      paneId,
      columnCount: desiredColumns,
    });
    onChange({
      ...layout,
      activePaneId: paneId,
      quadMainPaneIds: [...nextMainIds],
    });
  };

  const handleDemoteSlot = (paneId: string) => {
    const nextMainIds = demotePaneFromQuadMain({
      currentMainIds: effectiveMainIds,
      visibleSlotIds: occupiedPaneIds,
      paneId,
    });
    const nextActive = nextMainIds.includes(layout.activePaneId) ? layout.activePaneId : nextMainIds[0]!;
    const nextColumns = Math.max(1, Math.min(3, nextMainIds.length)) as QuadMainColumnCount;
    onChange({
      ...layout,
      activePaneId: nextActive,
      quadMainColumns: nextColumns,
      quadMainPaneIds: [...nextMainIds],
    });
  };

  const handleMoveSlot = (paneId: string, direction: 'up' | 'down') => {
    const nextPanes = reorderOccupiedPanes(layout.panes, occupiedPaneIds, paneId, direction);
    onChange({ ...layout, panes: nextPanes });
  };

  const handleRemoveSlot = (paneId: string) => {
    const nextLayout = closeQuadPane(layout, paneId, true);
    onChange(pruneRemovedPaneFromMainIds(layout, nextLayout, paneId));
  };

  const renderSlotCard = (slot: EditorSlotEntry) => {
    const { pane, number, details, main, role, isStream, isSolo, connectionRef } = slot;
    const row = decideWorkspaceExact(SLOT_ROWS, { content: details ? 'assigned' : 'empty', main });
    const sameHostCount = streamCountByHost.get(connectionRef) ?? 0;
    const mergeToggle = decideWorkspaceExact(SLOT_MERGE_TOGGLE_ROWS, {
      eligible: isStream,
      sameHostMultiple: sameHostCount > 1,
    });
    const occupiedIndex = occupiedPaneIds.indexOf(pane.id);
    const canMoveUp = !isSingle && occupiedIndex > 0;
    const canMoveDown = !isSingle && occupiedIndex >= 0 && occupiedIndex < occupiedPaneIds.length - 1;
    const canDemote = !isSingle && role.role === 'main' && effectiveMainIds.length > 1;
    const roleLabel = isSingle ? '主位' : role.label;
    return (
      <article key={pane.id} aria-label={`第 ${number} 格`} data-main={main} data-role={role.role}>
        <div className="wle-summary">
          <span className="wle-number">{number}</span>
          <div className="wle-title">
            <strong title={details?.title}>{details?.title ?? '空位'}</strong>
            {details && <span title={details.subtitle}>{details.subtitle}</span>}
          </div>
          {details && (
            <span
              className="wle-badge"
              data-role={role.role}
              data-testid={`workspace-slot-role-${number}`}
            >
              {roleLabel}
            </span>
          )}
          {!details && (
            <button type="button" disabled={busy} aria-label={`添加到第 ${number} 格`}
              onClick={() => onChoose(pane.id, { multiSelect: true })}>＋ {row.label}</button>
          )}
        </div>
        {details && (
          <div className="wle-actions">
            {!isSingle && row.promote && (
              <button type="button" disabled={busy} aria-label={`将第 ${number} 格设为主位`}
                onClick={() => handlePromoteSlot(pane.id)}>设为主位</button>
            )}
            {canDemote && (
              <button
                type="button"
                disabled={busy}
                aria-label={`将第 ${number} 格移至侧栏`}
                data-testid={`workspace-slot-demote-${number}`}
                onClick={() => handleDemoteSlot(pane.id)}
              >
                移至侧栏
              </button>
            )}
            {!isSingle && occupiedPaneIds.length > 1 && (
              <>
                <button
                  type="button"
                  disabled={busy || !canMoveUp}
                  aria-label={`上移第 ${number} 格`}
                  data-testid={`workspace-slot-move-up-${number}`}
                  onClick={() => handleMoveSlot(pane.id, 'up')}
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={busy || !canMoveDown}
                  aria-label={`下移第 ${number} 格`}
                  data-testid={`workspace-slot-move-down-${number}`}
                  onClick={() => handleMoveSlot(pane.id, 'down')}
                >
                  ↓
                </button>
              </>
            )}
            <button type="button" disabled={busy} aria-label={`替换第 ${number} 格`} onClick={() => onChoose(pane.id)}>{row.label}</button>
            {row.remove && (
              <button type="button" disabled={busy} aria-label={`移除第 ${number} 格`}
                onClick={() => handleRemoveSlot(pane.id)}>移除</button>
            )}
            {!isSingle && mergeToggle.showToggle && (
              <label className="wle-merge-toggle">
                <input
                  type="checkbox"
                  disabled={busy}
                  data-testid={`workspace-slot-merge-toggle-${number}`}
                  checked={!isSolo}
                  onChange={(event) => onChange(toggleSlotMergeIsolation(layout, pane.id, event.target.checked))}
                />
                <span>{isSolo ? '独立流' : '合并同流'}</span>
              </label>
            )}
          </div>
        )}
      </article>
    );
  };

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
          {(isQuad || hasStreamSlot) && (
            <section className="wle-policy-bar" aria-label="多主位与画质策略">
              {isQuad && (
                <div className="wle-control-row">
                  <span className="wle-control-label">主位列数</span>
                  <div className="wle-segmented" role="group" aria-label="主位列数">
                    {MAIN_COLUMN_OPTIONS.map((option) => (
                      <button
                        key={option.columns}
                        type="button"
                        disabled={busy}
                        data-testid={`workspace-layout-main-cols-${option.columns}`}
                        aria-pressed={desiredColumns === option.columns}
                        onClick={() => handleSelectMainColumns(option.columns)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="wle-control-row">
                <span className="wle-control-label">串流策略</span>
                <div className="wle-segmented wle-segmented-wrap" role="group" aria-label="串流策略">
                  {ATLAS_POLICY_OVERRIDE_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      disabled={busy}
                      title={option.description}
                      data-testid={`workspace-layout-atlas-policy-${option.value}`}
                      aria-pressed={atlasPolicyOverride === option.value}
                      onClick={() => handleSelectAtlasPolicy(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}
          <p className="wle-note" role="status">{allowed ? format(apply.note) : '请选择新的主位'}</p>
          {visibleSlots.length === 0 ? (
            <div className="wle-empty-state">
              <span className="wle-empty-text">当前没有已添加的槽位</span>
              <button
                type="button"
                disabled={busy}
                data-testid="workspace-layout-empty-add"
                onClick={() => onChoose(APPEND_WORKSPACE_PANE_ID, { multiSelect: true })}
              >
                ＋ 新增内容
              </button>
            </div>
          ) : isSingle ? (
            <div className="wle-slots">
              {visibleSlots.map(renderSlotCard)}
            </div>
          ) : (
            <div className="wle-groups">
              {hostGroups.map((group) => (
                <section
                  key={group.key}
                  className="wle-host-group"
                  data-testid={`workspace-host-group-${group.key}`}
                  aria-label={group.label}
                >
                  <header className="wle-host-group-header">
                    <span className="wle-host-group-title">{group.label}</span>
                    <span className="wle-host-group-count">{group.slots.length} 项</span>
                    {group.summaryLabel && (
                      <span
                        className="wle-group-badge"
                        data-mode={group.summaryMode ?? undefined}
                        data-testid={`workspace-host-group-summary-${group.key}`}
                      >
                        {group.summaryLabel}
                      </span>
                    )}
                    {group.isStreamGroup && group.soloCount > 0 && group.slots.length > group.soloCount && (
                      <span className="wle-group-badge-muted">{group.soloCount} 独立</span>
                    )}
                  </header>
                  <div className="wle-slots">
                    {group.slots.map(renderSlotCard)}
                  </div>
                </section>
              ))}
            </div>
          )}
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
  MAIN_COLUMN_OPTIONS,
  EDITOR_SURFACE_POLICY,
  PICKER_HEADER_POLICY,
  SLOT_ROWS,
  APPLY_ROWS,
  SLOT_MERGE_TOGGLE_ROWS,
  VISIBLE_SLOTS_POLICY,
  CONFLICT_UI_ROWS,
};
