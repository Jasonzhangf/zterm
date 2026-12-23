// @policy-table
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { TerminalTabWizard, type TerminalTabWizardEntry } from '@zterm/shared/workspace/terminal-tab-wizard';
import type { ShellControlEventMap, TypedEventBus } from './event-bus';
import {
  ALL_CORNER_SLOTS,
  validateShellModuleConfig,
  type AnyShellModuleConfig,
  type CornerSlotId,
  type DomainModuleId,
} from './module-config';
import type { ModuleOperator, OperatorRegistry } from './operator-contract';
import type { ShellOverlayOperator } from './overlay-operator';
import {
  resolveShellViewportProfile,
  type ShellGridLayoutId,
  type ShellViewportProfile,
} from './viewport-profile';
import { ShellConfigSheet, type LiveTerminalConfigBinding } from './ShellConfigSheet';
import type { WorkspaceOperator } from './workspace-operator';
import './unified-four-corner-shell.css';

export interface UnifiedFourCornerShellProps {
  readonly modules: readonly AnyShellModuleConfig[];
  readonly eventBus: TypedEventBus<ShellControlEventMap>;
  readonly operatorRegistry: OperatorRegistry;
  readonly workspaceOperator: WorkspaceOperator;
  readonly overlayOperator: ShellOverlayOperator;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly onExitModularShell?: () => void;
  readonly renderConnectionSection?: () => ReactElement;
  readonly openConfigRequest?: number;
  readonly liveTerminalConfig?: LiveTerminalConfigBinding;
  readonly workspaceProfile?: {
    save(layout: ShellGridLayoutId): void;
    restore(): ShellGridLayoutId | undefined;
  };
  readonly newTerminalTab?: TerminalTabWizardEntry;
  readonly onOpenFileHub?: () => void;
  readonly onOpenClipboardHub?: () => void;
  readonly topChrome?: ReactNode;
  readonly stageOverride?: ShellStageOverride;
}

export interface ShellStageOverride {
  readonly focusedWindowId: string;
  readonly focusedModuleId: DomainModuleId;
  readonly layout: string;
  readonly content: ReactNode;
  readonly onFocusWindow?: (windowId: string) => void;
  readonly onSwitchModule?: (moduleId: DomainModuleId) => void;
  readonly onSelectLayout?: (layout: ShellGridLayoutId) => void;
}

export interface PaneStageRendererProps {
  readonly config: AnyShellModuleConfig;
  readonly operator: ModuleOperator<unknown, unknown, unknown>;
  readonly windowId: string;
  readonly focused: boolean;
  readonly showFocusChip: boolean;
  readonly stageLabel?: string;
  readonly viewportProfile: ShellViewportProfile;
  readonly onFocus: (windowId: string) => void;
}

export function ShellPaneStage({
  config,
  operator,
  windowId,
  focused,
  showFocusChip,
  stageLabel,
  viewportProfile,
  onFocus,
}: PaneStageRendererProps) {
  const projection = useSyncExternalStore(
    (listener) => operator.subscribe(listener),
    () => operator.getProjection(windowId),
  );

  const dispatchIntent = useCallback(
    (intent: unknown) => {
      void operator.handleIntent(windowId, intent);
    },
    [operator, windowId],
  );

  const StageComponent = config.StageComponent;

  return (
    <section
      className="zshell-pane"
      data-testid={`shell-pane-${windowId}`}
      data-module={config.moduleId}
      data-focused={focused ? 'true' : 'false'}
      onPointerDown={() => onFocus(windowId)}
    >
      {showFocusChip ? (
        <div className="zshell-pane-focus-chip">
          {stageLabel ?? config.displayName} · {focused ? '当前焦点' : '点按聚焦'}
        </div>
      ) : null}
      <StageComponent
        windowId={windowId}
        focused={focused}
        projection={projection}
        viewportProfile={viewportProfile}
        dispatchIntent={dispatchIntent}
      />
    </section>
  );
}

const GRID_LAYOUT_LABELS: Record<ShellGridLayoutId, string> = {
  '1x1': '单窗全屏',
  '1x2': '上下双窗',
  '2x1': '左右双窗',
  '1+2': '三窗工作台',
};

function readWindowViewport(): { widthPx: number; heightPx: number } {
return (typeof window === 'undefined') ? (() => {
    return { widthPx: 390, heightPx: 844 };
  })() : (() => {
return {
    widthPx: window.innerWidth || 390,
    heightPx: window.innerHeight || 844,
  };
})();
}

function cornerPosition(
  slot: CornerSlotId,
  verticalPx: number,
  horizontalPx: number,
): CSSProperties {
  const verticalEdge = slot === 'tl' || slot === 'tr' ? 'top' : 'bottom';
  const horizontalEdge = slot === 'tl' || slot === 'bl' ? 'left' : 'right';
  return {
    [verticalEdge]: `calc(${verticalPx}px + env(safe-area-inset-${verticalEdge}, 0px))`,
    [horizontalEdge]: `calc(${horizontalPx}px + env(safe-area-inset-${horizontalEdge}, 0px))`,
  };
}

export function UnifiedFourCornerShell({
  modules,
  eventBus,
  operatorRegistry,
  workspaceOperator,
  overlayOperator,
  viewportOverride,
  onExitModularShell,
  renderConnectionSection,
  openConfigRequest,
  liveTerminalConfig,
  workspaceProfile,
  newTerminalTab,
  onOpenFileHub,
  onOpenClipboardHub,
  topChrome,
  stageOverride,
}: UnifiedFourCornerShellProps) {
  const [viewportSize, setViewportSize] = useState<{ widthPx: number; heightPx: number }>(
    () => viewportOverride ?? readWindowViewport(),
  );
  const [monitorAlertCount, setMonitorAlertCount] = useState(0);
  const [configOpen, setConfigOpen] = useState(false);
  useEffect(() => {
    setConfigOpen((prev) => prev || Boolean(openConfigRequest && openConfigRequest > 0));
  }, [openConfigRequest]);
  const [workspaceProfileStatus, setWorkspaceProfileStatus] = useState('');
  const [newTabOpen, setNewTabOpen] = useState(false);

  useEffect(() => {
return (viewportOverride) ? (() => {
      setViewportSize(viewportOverride);
      return;
    })() : (typeof window === 'undefined') ? (() => { return; })() : (() => {
const handleResize = () => setViewportSize(readWindowViewport());
window.addEventListener('resize', handleResize);
return () => window.removeEventListener('resize', handleResize);
})();
}, [viewportOverride]);

  const workspace = useSyncExternalStore(
    workspaceOperator.subscribe,
    workspaceOperator.getSnapshot,
  );

  const overlay = useSyncExternalStore(
    overlayOperator.subscribe,
    overlayOperator.getSnapshot,
  );

  useEffect(() => {
    ((overlay.activeCorner !== 'tl') ? (() => { setNewTabOpen(false); })() : undefined);
  }, [overlay.activeCorner]);

  const viewportProfile = useMemo(
    () =>
      resolveShellViewportProfile({
        widthPx: viewportSize.widthPx,
        heightPx: viewportSize.heightPx,
        splitActive: workspace.gridLayout !== '1x1',
      }),
    [viewportSize.widthPx, viewportSize.heightPx, workspace.gridLayout],
  );

  useEffect(() => {
    workspaceOperator.syncViewport(viewportProfile);
  }, [workspaceOperator, viewportProfile]);

  useEffect(() => {
    return eventBus.subscribeTopic('monitor/alert-raised', () => {
      setMonitorAlertCount((prev) => prev + 1);
    });
  }, [eventBus]);

  useEffect(() => {
return (typeof window === 'undefined') ? (() => { return; })() : (() => {
const onKeyDown = (event: KeyboardEvent) => {
      for (let __policyOnce1 = (event.key === 'Escape') ? 1 : 0; __policyOnce1-- > 0;) {
        for (let __policyOnce2 = (configOpen) ? 1 : 0; __policyOnce2-- > 0;) {
          event.preventDefault();
          setConfigOpen(false);
          return;
        }
        ((overlayOperator.getSnapshot().activeCorner !== null) ? (() => {
          event.preventDefault();
          overlayOperator.dismiss('escape', workspaceOperator.getSnapshot().focusedWindowId);
        })() : undefined);
      }
    };
window.addEventListener('keydown', onKeyDown);
return () => window.removeEventListener('keydown', onKeyDown);
})();
}, [configOpen, overlayOperator, workspaceOperator]);

  const moduleMap = useMemo(() => {
    const map = new Map<DomainModuleId, AnyShellModuleConfig>();
    for (const mod of modules) {
      const check = validateShellModuleConfig(mod);
      ((check.valid) ? (() => {
        map.set(mod.moduleId, mod);
      })() : undefined);
    }
    return map;
  }, [modules]);

  const focusedWindow = stageOverride
    ? { windowId: stageOverride.focusedWindowId, moduleId: stageOverride.focusedModuleId }
    : workspace.visibleWindows.find((w) => w.windowId === workspace.focusedWindowId)
      ?? workspace.visibleWindows[0];

  const focusedConfig = moduleMap.get(focusedWindow.moduleId) ?? modules[0];
  const focusedOperator = operatorRegistry.hasOperator(focusedConfig.moduleId)
    ? operatorRegistry.getOperator(focusedConfig.moduleId)
    : undefined;

  const focusedProjection = useSyncExternalStore(
    (listener) => (focusedOperator ? focusedOperator.subscribe(listener) : () => undefined),
    () => (focusedOperator ? focusedOperator.getProjection(focusedWindow.windowId) : null),
  );

  const handleFocusWindow = useCallback(
    (windowId: string) => {
      (stageOverride?.onFocusWindow ?? ((targetId: string) => workspaceOperator.focusWindow(targetId)))(windowId);
    },
    [workspaceOperator, stageOverride],
  );

  const handleSwitchModule = useCallback(
    (moduleId: DomainModuleId) => {
      (stageOverride?.onSwitchModule ?? ((targetId: DomainModuleId) => workspaceOperator.switchFocusedModule(targetId)))(moduleId);
      ((moduleId === 'monitor') ? (() => {
        setMonitorAlertCount(0);
      })() : undefined);
      overlayOperator.dismiss('module-switch', focusedWindow.windowId);
    },
    [workspaceOperator, overlayOperator, focusedWindow.windowId, stageOverride],
  );

  const handleSelectLayout = useCallback(
    (layout: ShellGridLayoutId) => {
      (stageOverride?.onSelectLayout ?? ((targetLayout: ShellGridLayoutId) => workspaceOperator.setGridLayout(targetLayout, viewportProfile)))(layout);
      overlayOperator.dismiss('commit-auto-dismiss', focusedWindow.windowId);
    },
    [workspaceOperator, overlayOperator, viewportProfile, focusedWindow.windowId, stageOverride],
  );

  const dispatchFocusedIntent = useCallback(
    (intent: unknown) => {
      void focusedOperator?.handleIntent(focusedWindow.windowId, intent);
    },
    [focusedOperator, focusedWindow.windowId],
  );

  const requestDismiss = useCallback(
    (reason: 'commit' | 'manual' = 'manual') => {
      overlayOperator.dismiss(
        reason === 'commit' ? 'commit-auto-dismiss' : 'trigger-toggle',
        focusedWindow.windowId,
      );
    },
    [overlayOperator, focusedWindow.windowId],
  );

  const topChromeOffsetPx = topChrome ? 44 : 0;
  const getCornerTriggerStyle = (slot: CornerSlotId): CSSProperties => {
    const isTop = slot === 'tl' || slot === 'tr';
    return {
      ...cornerPosition(
        slot,
        (isTop ? viewportProfile.topTriggerOffsetPx : viewportProfile.bottomTriggerLiftPx) + (isTop ? topChromeOffsetPx : 0),
        viewportProfile.corners[slot].anchorOffsetHorizontalPx,
      ),
      height: `${viewportProfile.triggerPillHeightPx}px`,
      opacity: overlay.activeCorner === slot ? 1 : viewportProfile.idleTriggerOpacity,
    };
  };

  const getOverlaySurfaceStyle = (slot: CornerSlotId): CSSProperties => {
    const geom = viewportProfile.corners[slot];
    const isWideQuickBar = slot === 'bl' && focusedConfig.moduleId === 'tui';
    const isTop = slot === 'tl' || slot === 'tr';
    return {
      ...cornerPosition(slot, geom.anchorOffsetVerticalPx + (isTop ? topChromeOffsetPx : 0), geom.anchorOffsetHorizontalPx),
      width: isWideQuickBar
        ? 'min(760px, calc(100vw - 24px))'
        : `min(${geom.maxWidthPx}px, ${geom.maxWidthVw}vw)`,
      maxHeight: `${geom.maxHeightDvh}dvh`,
    };
  };

  const activeSlot = overlay.activeCorner;
  const FocusedCornerPanel = focusedConfig.CornerPanelComponent;
  const handleWorkspaceProfile = (action: 'save' | 'restore') => {
return (!workspaceProfile) ? (() => { return; })() : (() => {
try {
      ((action === 'save') ? (() => {
        workspaceProfile.save(workspace.requestedGridLayout);
        setWorkspaceProfileStatus('工作台已保存。');
      })() : (() => {
        const layout = workspaceProfile.restore();
        ((layout) ? (() => { workspaceOperator.setGridLayout(layout, viewportProfile); })() : undefined);
        setWorkspaceProfileStatus('工作台已恢复。');
      })());
    } catch (error) {
      setWorkspaceProfileStatus(error instanceof Error ? error.message : '工作台操作失败。');
    }
})();
};

  return (
    <div
      className="zshell-root"
      data-testid="unified-four-corner-shell"
      data-theme={workspace.themeMode}
      data-viewport-mode={viewportProfile.mode}
      data-has-top-chrome={topChrome ? 'true' : 'false'}
    >
      {topChrome ? <div className="zshell-top-chrome" data-testid="shell-top-chrome">{topChrome}</div> : null}
      <main
        className="zshell-stage-grid"
        data-testid="shell-center-stage"
        data-layout={stageOverride ? stageOverride.layout : workspace.gridLayout}
      >
        {stageOverride ? stageOverride.content : workspace.visibleWindows.map((win) => {
const modCfg = moduleMap.get(win.moduleId);
const op =
            modCfg && operatorRegistry.hasOperator(modCfg.moduleId)
              ? operatorRegistry.getOperator(modCfg.moduleId)
              : undefined;
return (!modCfg || !op) ? (() => { return null; })() : (() => {
return (
            <ShellPaneStage
              key={win.windowId}
              config={modCfg}
              operator={op}
              windowId={win.windowId}
              focused={win.windowId === focusedWindow.windowId}
              showFocusChip={workspace.visibleWindows.length > 1}
              viewportProfile={viewportProfile}
              onFocus={handleFocusWindow}
            />
          );
})();
})}
      </main>

      {focusedProjection !== null
        ? ALL_CORNER_SLOTS.map((slot) => {
const slotCfg = focusedConfig.corners[slot];
const trigger = slotCfg.projectTrigger(focusedProjection);
return (!trigger.visible) ? (() => { return null; })() : (() => {
const badgeCount =
          slot === 'tl' && focusedConfig.moduleId !== 'monitor' && monitorAlertCount > 0
            ? monitorAlertCount
            : trigger.badgeCount;
const badgeTone =
          slot === 'tl' && focusedConfig.moduleId !== 'monitor' && monitorAlertCount > 0
            ? 'danger'
            : trigger.statusTone;
return (
          <button
            key={slot}
            type="button"
            className="zshell-corner-trigger"
            data-testid={`corner-trigger-${slot}`}
            data-slot={slot}
            data-active={activeSlot === slot ? 'true' : 'false'}
            style={getCornerTriggerStyle(slot)}
            onClick={() => overlayOperator.toggleCorner(slot, focusedWindow.windowId)}
          >
            <span className="zshell-corner-dot" data-tone={trigger.statusTone ?? 'neutral'} />
            <span>{trigger.label}</span>
            {typeof badgeCount === 'number' && badgeCount > 0 ? (
              <span className="zshell-corner-badge" data-tone={badgeTone ?? 'ok'}>
                {badgeCount}
              </span>
            ) : null}
          </button>
        );
})();
})
        : null}

      {activeSlot !== null ? (
        <>
          <div
            className="zshell-overlay-backdrop"
            data-testid="shell-overlay-backdrop"
            onClick={() => overlayOperator.dismiss('backdrop-dismiss', focusedWindow.windowId)}
          />
          <aside
            className="zshell-overlay-surface"
            data-testid="shell-overlay-surface"
            data-slot={activeSlot}
            style={getOverlaySurfaceStyle(activeSlot)}
            onClick={(event) => event.stopPropagation()}
          >
            {activeSlot === 'tl' && newTabOpen && newTerminalTab ? (
              <TerminalTabWizard
                {...newTerminalTab}
                locale="zh"
                buttonClassName="zshell-btn"
                onClose={(outcome) => {
                  setNewTabOpen(false);
                  ((outcome === 'opened') ? (() => { overlayOperator.dismiss('commit-auto-dismiss', focusedWindow.windowId); })() : undefined);
                }}
              />
            ) : activeSlot === 'tl' ? (
              <>
                <div className="zshell-overlay-header">
                  <div>
                    <div className="zshell-overlay-title">工作台与模块切换</div>
                    <div className="zshell-overlay-sub">
                      {viewportProfile.mode} · 焦点窗口 {focusedWindow.windowId}
                    </div>
                  </div>
                </div>

                {newTerminalTab && focusedConfig.moduleId === 'tui' && (
                  <button
                    type="button"
                    className="zshell-btn zshell-btn-block"
                    onClick={() => setNewTabOpen(true)}
                  >
                    新建 Tab
                  </button>
                )}

                <div>
                  <div className="zshell-section-label">平级入口模块（零耦合）</div>
                  <div className="zshell-chip-grid">
                    {modules.map((mod) => (
                      <button
                        key={mod.moduleId}
                        type="button"
                        className="zshell-btn"
                        data-testid={"switch-module-" + mod.moduleId}
                        data-active={focusedConfig.moduleId === mod.moduleId ? 'true' : 'false'}
                        onClick={() => handleSwitchModule(mod.moduleId)}
                      >
                        {mod.displayName}
                      </button>
                    ))}
                  </div>
                </div>

                {viewportProfile.allowedGridLayouts.length > 1 ? (
                  <div>
                    <div className="zshell-section-label">平板多窗编排</div>
                    <div className="zshell-chip-grid">
                      {viewportProfile.allowedGridLayouts.map((layoutId) => (
                        <button
                          key={layoutId}
                          type="button"
                          className="zshell-btn"
                          data-testid={"switch-layout-" + layoutId}
                          data-active={workspace.gridLayout === layoutId ? 'true' : 'false'}
                          onClick={() => handleSelectLayout(layoutId)}
                        >
                          {GRID_LAYOUT_LABELS[layoutId]} ({layoutId})
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div>
                  <div className="zshell-section-label">界面外观</div>
                  <div className="zshell-chip-grid">
                    <button
                      type="button"
                      className="zshell-btn"
                      data-testid="theme-dark-btn"
                      data-active={workspace.themeMode === 'dark' ? 'true' : 'false'}
                      onClick={() => workspaceOperator.setThemeMode('dark')}
                    >
                      暗色模式
                    </button>
                    <button
                      type="button"
                      className="zshell-btn"
                      data-testid="theme-light-btn"
                      data-active={workspace.themeMode === 'light' ? 'true' : 'false'}
                      onClick={() => workspaceOperator.setThemeMode('light')}
                    >
                      浅色模式
                    </button>
                  </div>
                </div>

                {workspaceProfile && focusedConfig.moduleId === 'tui' ? (
                  <div>
                    <div className="zshell-chip-grid">
                      <button type="button" className="zshell-btn" onClick={() => handleWorkspaceProfile('save')}>
                        保存工作台
                      </button>
                      <button type="button" className="zshell-btn" onClick={() => handleWorkspaceProfile('restore')}>
                        恢复工作台
                      </button>
                    </div>
                    {workspaceProfileStatus && <p role="status">{workspaceProfileStatus}</p>}
                  </div>
                ) : null}

                <div className="zshell-divider" />
                {onOpenFileHub ? (
                  <div>
                    <div className="zshell-section-label">跨设备协同</div>
                    <div className="zshell-chip-grid">
                      <button
                        type="button"
                        className="zshell-btn"
                        data-testid="workspace-open-file-hub"
                        onClick={() => {
                          onOpenFileHub();
                          overlayOperator.dismiss('commit-auto-dismiss', focusedWindow.windowId);
                        }}
                      >
                        文件中转站
                      </button>
                      {onOpenClipboardHub ? (
                        <button
                          type="button"
                          className="zshell-btn"
                          data-testid="workspace-open-clipboard-hub"
                          onClick={() => {
                            onOpenClipboardHub();
                            overlayOperator.dismiss('commit-auto-dismiss', focusedWindow.windowId);
                          }}
                        >
                          剪贴板
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <button
                  type="button"
                  className="zshell-btn zshell-btn-block"
                  data-testid="open-config-sheet-btn"
                  onClick={() => {
                    overlayOperator.dismiss('commit-auto-dismiss', focusedWindow.windowId);
                    setConfigOpen(true);
                  }}
                >
                  <span>配置菜单</span>
                  <span className="zshell-overlay-sub">连接 · 终端 · 串流 · 监控</span>
                </button>

                {onExitModularShell ? (
                  <button
                    type="button"
                    className="zshell-btn zshell-btn-block"
                    data-testid="exit-modular-shell-btn"
                    onClick={onExitModularShell}
                  >
                    <span>返回旧版 v1 界面</span>
                    <span className="zshell-overlay-sub">对比切换</span>
                  </button>
                ) : null}
              </>
            ) : (
              <FocusedCornerPanel
                windowId={focusedWindow.windowId}
                slot={activeSlot}
                projection={focusedProjection}
                viewportProfile={viewportProfile}
                dispatchIntent={dispatchFocusedIntent}
                requestDismiss={requestDismiss}
              />
            )}
          </aside>
        </>
      ) : null}

      {configOpen ? (
        <>
          <div
            className="zshell-overlay-backdrop"
            data-testid="shell-config-backdrop"
            onClick={() => setConfigOpen(false)}
          />
          <ShellConfigSheet
            viewportProfile={viewportProfile}
            themeMode={workspace.themeMode}
            onThemeChange={(mode) => workspaceOperator.setThemeMode(mode)}
            onClose={() => setConfigOpen(false)}
            onExitModularShell={onExitModularShell}
            renderConnectionSection={renderConnectionSection}
            liveTerminalConfig={liveTerminalConfig}
          />
        </>
      ) : null}
    </div>
  );
}
