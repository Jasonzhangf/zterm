/**
 * 跨平台 PaneStage 容器。
 *
 * splitTree 提供递归布局；内容按 pane ID 稳定挂载，放大只改变呈现。
 * 期望比例由调用方持有，尺寸约束只影响当前显示。手势通过 typed 回调提交。
 * 无 splitTree 时保留已有 single/flat split 接口和平台行为。
 */

import type { CSSProperties, ReactNode } from 'react';
import { resolvePaneProfile, type PanePlatform, type PaneProfile, type PaneStageTokens } from './pane-profile';
import type { SplitTreeNode, SplitTreeTab } from '../workspace/split-tree-workspace';
import { PaneTreeStage } from './pane-stage-tree';

export interface PaneSlotDefinition<TTabId extends string = string> {
  id: string;
  /** A shared video surface may move between slots without a receiver restart. */
  mountKey?: string;
  title: string;
  subtitle?: string;
  badge?: string;
  size: number;
  isActive: boolean;
  hideHeader?: boolean;
  /** Source width/height aspect ratio for proportional preview rail sizing. */
  sourceAspect?: number;
  /** When detached to floating/orb mode, hide from main stage & preview rail while staying mounted offscreen. */
  detachedToFloating?: boolean;
  /** Optional live thumbnail preview rendered in the active rail slot (with focus ring). */
  renderRailPreview?: () => ReactNode;
  /** Optional compact actions (e.g. close ×) rendered on the active rail tile. */
  railActions?: ReactNode;
  render: () => ReactNode;
  /**
   * pane 内 tab 列表的 id 列表（用于 swipe gesture 路由）
   */
  tabIds: TTabId[];
  activeTabId: TTabId | null;
}

export interface PaneStageDragEvent {
  sourcePaneId: string;
  targetPaneId: string;
  ratio: number;
}

interface PaneStageProps<TTabId extends string> {
  platform: PanePlatform;
  splitVisible: boolean;
  slots: PaneSlotDefinition<TTabId>[];
  topInsetPx?: number;
  landscape?: boolean;
  /** Authoritative layout. Every leaf must have a matching slot. */
  splitTree?: SplitTreeNode<SplitTreeTab>;
  quadLayout?: 'left' | 'right' | 'bottom' | 'top';
  quadMainPaneIds?: readonly string[];
  /** Reserve bottom clearance on preview rails when a persistent bottom dock overlays the stage. */
  previewRailBottomReservePx?: number;
  onSelectPreviewRailPane?: (paneId: string) => void;
  /** Live resize intents; cancellation emits the original desired ratio. */
  onSplitResize?: (splitNodeId: string, ratio: number) => void;
  /** Controlled presentation only. A missing target displays the current tree. */
  zoomedPaneId?: string | null;
  /**
   * desktop/tablet 拖拽 divider 改 pane 比例时回调
   * 父组件负责把 ratio 写回 workspace state
   */
  onPaneRatioChange?: (event: PaneStageDragEvent) => void;
  /**
   * desktop/tablet 点击 pane（激活焦点）
   * phone 通过 tab 点击自然激活
   */
  onActivatePane?: (paneId: string) => void;
  /** Add a new window directly from the preview rail `+` button. */
  onPreviewRailAdd?: (edge: 'start' | 'end') => void;
  /** Long-press or mouse drag on a preview thumbnail reorders panes. */
  onPreviewRailReorder?: (fromPaneId: string, toPaneId: string) => void;
  /** Dragging a preview thumbnail to an outer viewport edge re-docks the rail. */
  onQuadLayoutEdgeDrop?: (edge: 'top' | 'bottom' | 'left' | 'right') => void;
  /** Emits the set of currently visible pane IDs (primary + in-viewport previews). */
  onVisiblePreviewPanesChange?: (visiblePaneIds: ReadonlySet<string>) => void;
}

const STAGE_BASE_STYLE: CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'stretch',
  position: 'relative',
};

const PANE_BASE_STYLE: CSSProperties = {
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  boxSizing: 'border-box',
  position: 'relative',
};

export const DETACHED_OFFSCREEN_FRAME_STYLE: CSSProperties = {
  position: 'fixed',
  left: -9999,
  top: -9999,
  width: 640,
  height: 640,
  opacity: 0,
  pointerEvents: 'none',
  overflow: 'hidden',
  zIndex: -1,
  clipPath: 'inset(100%)',
  contain: 'layout style paint',
};

function PaneFrame<TTabId extends string>({
  slot,
  profile,
  onActivate,
  style,
  hidden,
  quadMultiMain = false,
}: {
  slot: PaneSlotDefinition<TTabId>;
  profile: PaneProfile;
  onActivate?: (paneId: string) => void;
  style?: CSSProperties;
  hidden?: boolean;
  quadMultiMain?: boolean;
}) {
  const stageTokens: PaneStageTokens = profile.stage;
  const isDesktopSplit = profile.mode === 'desktop-split';
  const frameStyle: CSSProperties = {
    ...PANE_BASE_STYLE,
    flex: `${Math.max(0.01, slot.size)} 1 0%`,
    borderRadius: isDesktopSplit ? 0 : stageTokens.paneRadius,
    overflow: 'hidden',
    outline: isDesktopSplit && slot.isActive ? '1px solid var(--design-outline-strong, rgba(125, 162, 224, 0.55))' : 'none',
    outlineOffset: isDesktopSplit && slot.isActive ? -1 : undefined,
    backgroundColor: isDesktopSplit
      ? 'var(--shell-panelBg, var(--zterm-panel-bg, #0d0f11))'
      : slot.isActive
        ? 'var(--shell-panelBg, var(--zterm-panel-bg, #0d0f11))'
        : 'var(--shell-panelSurface, var(--zterm-panel-surface, #14171a))',
    border: quadMultiMain
      ? `1px solid ${slot.isActive ? 'var(--design-focus, #9ec0df)' : 'var(--design-outline-strong, #3b434c)'}`
      : isDesktopSplit && slot.isActive
        ? '1px solid var(--design-outline-strong, rgba(125, 162, 224, 0.55))'
        : undefined,
    cursor: profile.gesture.dragResizeEnabled && !slot.isActive ? 'pointer' : undefined,
    ...style,
    ...(hidden ? { display: 'none' } : {}),
  };

  return (
    <section
      data-testid="pane-stage-frame"
      data-pane-id={slot.id}
      data-pane-active={slot.isActive ? 'true' : 'false'}
      hidden={hidden}
      onPointerDown={() => onActivate?.(slot.id)}
      style={frameStyle}
    >
      {slot.render()}
    </section>
  );
}

function PaneDivider<TTabId extends string>({
  sourceSlot,
  targetSlot,
  profile,
  onPaneRatioChange,
  onActivatePane,
}: {
  sourceSlot: PaneSlotDefinition<TTabId>;
  targetSlot: PaneSlotDefinition<TTabId>;
  profile: PaneProfile;
  onPaneRatioChange?: (event: PaneStageDragEvent) => void;
  onActivatePane?: (paneId: string) => void;
}) {
  const isDesktop = profile.platform === 'desktop';
  const hitPx = profile.gesture.dividerHitPx;
  const visible = profile.gesture.dragResizeEnabled;

  const containerStyle: CSSProperties = {
    width: isDesktop ? '9px' : `${hitPx}px`,
    margin: isDesktop ? '0 -4px' : undefined,
    zIndex: isDesktop ? 5 : undefined,
    flexShrink: 0,
    alignSelf: 'stretch',
    position: 'relative',
    cursor: visible ? 'col-resize' : 'default',
    backgroundColor: 'transparent',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  };

  const lineStyle: CSSProperties = visible
    ? {
        width: '1px',
        flex: 1,
        backgroundColor: isDesktop ? 'var(--zterm-divider, rgba(148, 163, 184, 0.34))' : 'rgba(255, 255, 255, 0.12)',
      }
    : {
        width: '1px',
        flex: 1,
        backgroundColor: 'transparent',
      };

  const handleStyle: CSSProperties = visible && !isDesktop
    ? {
        position: 'absolute',
        top: '50%',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        width: '1px',
        height: '100%',
        borderRadius: '999px',
        backgroundColor: 'rgba(255, 255, 255, 0.18)',
        pointerEvents: 'none',
      }
    : { display: 'none' };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      data-testid="pane-stage-divider"
      data-divider-source={sourceSlot.id}
      data-divider-target={targetSlot.id}
      onPointerDown={(event) => {
if ((!visible || !onPaneRatioChange)) {
onActivatePane?.(sourceSlot.id);
return;
}
event.preventDefault();
const startX = event.clientX;
const startRatio = sourceSlot.size;
const targetRatio = targetSlot.size;
const pairRatio = startRatio + targetRatio;
const minPaneRatio = Math.min(0.1, pairRatio / 2);
const stage = event.currentTarget.closest('[data-testid="pane-stage-split"]') as HTMLElement | null;
const stageWidth = stage?.getBoundingClientRect().width ?? 0;
const frames = stage
          ? Array.from(stage.querySelectorAll<HTMLElement>('[data-testid="pane-stage-frame"]'))
          : [];
const sourceFrame = frames.find((frame) => frame.dataset.paneId === sourceSlot.id);
const targetFrame = frames.find((frame) => frame.dataset.paneId === targetSlot.id);
const applyLiveFlex = (nextSource: number, nextTarget: number) => {
if ((!sourceFrame || !targetFrame)) return undefined;
sourceFrame.style.flex = `${Math.max(0.01, nextSource)} 1 0%`;
targetFrame.style.flex = `${Math.max(0.01, nextTarget)} 1 0%`;
return undefined;
};
const previousUserSelect = document.body.style.userSelect;
const previousCursor = document.body.style.cursor;
document.body.style.userSelect = 'none';
document.body.style.cursor = 'col-resize';
if ((typeof event.currentTarget.setPointerCapture === 'function')) event.currentTarget.setPointerCapture(event.pointerId);
const move = (e: PointerEvent) => {
if ((!stageWidth)) return undefined;
const delta = (e.clientX - startX) / stageWidth;
const nextSource = Math.max(minPaneRatio, Math.min(pairRatio - minPaneRatio, startRatio + delta));
const nextTarget = pairRatio - nextSource;
applyLiveFlex(nextSource, nextTarget);
onPaneRatioChange({
            sourcePaneId: sourceSlot.id,
            targetPaneId: targetSlot.id,
            ratio: nextSource / (nextSource + nextTarget),
          });
return undefined;
};
const up = () => {
          document.body.style.userSelect = previousUserSelect;
          document.body.style.cursor = previousCursor;
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
window.addEventListener('pointermove', move);
window.addEventListener('pointerup', up);
return undefined;
}}
      style={containerStyle}
    >
      <div style={lineStyle} />
      <div style={handleStyle} />
    </div>
  );
}

export function PaneStage<TTabId extends string = string>({
  platform,
  splitVisible,
  slots,
  topInsetPx = 0,
  landscape = false,
  onPaneRatioChange,
  onActivatePane,
  splitTree,
  quadLayout,
  quadMainPaneIds,
  previewRailBottomReservePx = 0,
  onSelectPreviewRailPane,
  onSplitResize,
  zoomedPaneId,
  onPreviewRailAdd,
  onPreviewRailReorder,
  onQuadLayoutEdgeDrop,
  onVisiblePreviewPanesChange,
}: PaneStageProps<TTabId>) {
const profile = resolvePaneProfile({ platform, splitVisible, topInsetPx, landscape });
const quadMainPaneIdSet = new Set(quadMainPaneIds ?? []);
const quadMultiMain = Boolean(quadLayout && quadMainPaneIdSet.size > 1);
if ((splitTree || quadLayout)) return <PaneTreeStage
        tree={splitTree}
        quadLayout={quadLayout}
        quadMainPaneIds={quadMainPaneIds}
        previewRailBottomReservePx={previewRailBottomReservePx}
        profile={profile}
        slots={slots}
        onSplitResize={onSplitResize}
        onActivatePane={onActivatePane}
        onSelectPreviewRailPane={onSelectPreviewRailPane}
        zoomedPaneId={zoomedPaneId}
        onPreviewRailAdd={onPreviewRailAdd}
        onPreviewRailReorder={onPreviewRailReorder}
        onQuadLayoutEdgeDrop={onQuadLayoutEdgeDrop}
        onVisiblePreviewPanesChange={onVisiblePreviewPanesChange}
        renderFrame={(slot, style, hidden) => {
          const isOnMainStage = slot.isActive || quadMainPaneIdSet.has(slot.id);
          return (
            <PaneFrame
              slot={slot}
              profile={profile}
              style={style}
              hidden={hidden}
              quadMultiMain={quadMultiMain && isOnMainStage}
              onActivate={quadLayout && !isOnMainStage ? undefined : onActivatePane}
            />
          );
        }}
      />;
if ((!splitVisible)) {
const first = slots[0];
return (!first) ? (null) : ((
      <main
        data-testid="pane-stage-single"
        data-stage-mode={profile.mode}
        style={{
          ...STAGE_BASE_STYLE,
          flexDirection: 'column',
          margin: profile.stage.outerMargin,
          borderRadius: profile.stage.containerRadius,
        }}
      >
        <PaneFrame
          slot={first}
          profile={profile}
          style={first.detachedToFloating ? DETACHED_OFFSCREEN_FRAME_STYLE : undefined}
          onActivate={first.detachedToFloating ? undefined : onActivatePane}
        />
        {first.detachedToFloating ? (
          <div
            data-testid="pane-stage-all-detached-placeholder"
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--zterm-stage-muted, #94a3b8)',
              fontSize: 13,
              fontWeight: 600,
              textAlign: 'center',
              padding: 16,
            }}
          >
            当前窗口已独立为浮窗 / 悬浮球
          </div>
        ) : null}
      </main>
    ));
}
const visibleSplitIds = new Set(slots.filter((slot) => !slot.detachedToFloating).map((slot) => slot.id));
return (
    <main
      data-testid="pane-stage-split"
      data-stage-mode={profile.mode}
      style={{
        ...STAGE_BASE_STYLE,
        gap: profile.platform === 'desktop' ? '0px' : profile.stage.paneGap,
        margin: profile.stage.outerMargin,
        padding: profile.stage.rowBottomPadding,
        ...(profile.platform === 'desktop'
          ? { boxSizing: 'border-box' as const, border: '1px solid var(--zterm-divider, rgba(148, 163, 184, 0.34))' }
          : {}),
      }}
    >
      {slots.map((slot, index) => {
        const nextVisible = slots.slice(index + 1).find((candidate) => visibleSplitIds.has(candidate.id));
        const isDetached = Boolean(slot.detachedToFloating);
        return (
          <div
            key={slot.mountKey ?? slot.id}
            style={{ display: 'contents' }}
          >
            <PaneFrame
              slot={slot}
              profile={profile}
              style={isDetached ? DETACHED_OFFSCREEN_FRAME_STYLE : undefined}
              onActivate={isDetached ? undefined : onActivatePane}
            />
            {!isDetached && nextVisible ? (
              <PaneDivider
                sourceSlot={slot}
                targetSlot={nextVisible}
                profile={profile}
                onPaneRatioChange={onPaneRatioChange}
                onActivatePane={onActivatePane}
              />
            ) : null}
          </div>
        );
      })}
      {visibleSplitIds.size === 0 && slots.length > 0 ? (
        <div
          data-testid="pane-stage-all-detached-placeholder"
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--zterm-stage-muted, #94a3b8)',
            fontSize: 13,
            fontWeight: 600,
            textAlign: 'center',
            padding: 16,
          }}
        >
          当前窗口已独立为浮窗 / 悬浮球
        </div>
      ) : null}
    </main>
  );
}
