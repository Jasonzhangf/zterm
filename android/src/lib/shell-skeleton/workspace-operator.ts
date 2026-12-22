// @policy-table
import type { ShellControlEventMap, TypedEventBus } from './event-bus';
import type { DomainModuleId } from './module-config';
import {
  coerceGridLayoutForViewport,
  type ShellGridLayoutId,
  type ShellViewportProfile,
} from './viewport-profile';

export type ShellThemeMode = 'dark' | 'light';

export interface WorkspaceWindowSlot {
  readonly windowId: string;
  readonly moduleId: DomainModuleId;
}

export interface WorkspaceSnapshot {
  readonly gridLayout: ShellGridLayoutId;
  readonly requestedGridLayout: ShellGridLayoutId;
  readonly focusedWindowId: string;
  readonly windows: readonly WorkspaceWindowSlot[];
  readonly visibleWindows: readonly WorkspaceWindowSlot[];
  readonly themeMode: ShellThemeMode;
}

const DEFAULT_WINDOWS: readonly WorkspaceWindowSlot[] = Object.freeze([
  Object.freeze({ windowId: 'win-1', moduleId: 'tui' }),
  Object.freeze({ windowId: 'win-2', moduleId: 'stream' }),
  Object.freeze({ windowId: 'win-3', moduleId: 'monitor' }),
]);

function windowCountForLayout(layout: ShellGridLayoutId): 1 | 2 | 3 {
return (layout === '1+2') ? (() => { return 3 as const; })() : (layout === '1x2' || layout === '2x1') ? (() => { return 2 as const; })() : (() => {
return 1 as const;
})();
}

export interface WorkspaceOperatorOptions {
  readonly eventBus: TypedEventBus<ShellControlEventMap>;
  readonly initialModuleId?: DomainModuleId;
  readonly initialThemeMode?: ShellThemeMode;
  readonly initialGridLayout?: ShellGridLayoutId;
}

export class WorkspaceOperator {
  private readonly eventBus: TypedEventBus<ShellControlEventMap>;
  private readonly listeners = new Set<() => void>();
  private windows: WorkspaceWindowSlot[];
  private focusedWindowId: string;
  private requestedGridLayout: ShellGridLayoutId;
  private effectiveGridLayout: ShellGridLayoutId;
  private themeMode: ShellThemeMode;
  private cachedSnapshot: WorkspaceSnapshot;

  constructor(options: WorkspaceOperatorOptions) {
    this.eventBus = options.eventBus;
    const firstModule = options.initialModuleId ?? 'tui';
    const remaining: DomainModuleId[] = (['tui', 'stream', 'monitor'] as const).filter(
      (id) => id !== firstModule,
    );
    this.windows = [
      { windowId: 'win-1', moduleId: firstModule },
      { windowId: 'win-2', moduleId: remaining[0] ?? 'stream' },
      { windowId: 'win-3', moduleId: remaining[1] ?? 'monitor' },
    ];
    this.focusedWindowId = 'win-1';
    this.requestedGridLayout = options.initialGridLayout ?? '1x1';
    this.effectiveGridLayout = this.requestedGridLayout;
    this.themeMode = options.initialThemeMode ?? 'dark';
    this.cachedSnapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): WorkspaceSnapshot => this.cachedSnapshot;

  syncViewport(profile: ShellViewportProfile): void {
const nextLayout = coerceGridLayoutForViewport(this.requestedGridLayout, profile);
return (nextLayout === this.effectiveGridLayout) ? (() => {
      return;
    })() : (() => {
const previousLayout = this.effectiveGridLayout;
this.effectiveGridLayout = nextLayout;
this.ensureFocusedWindowVisible();
this.commit();
this.eventBus.publish(
      'shell/grid-layout-changed',
      {
        previousLayout,
        nextLayout,
        focusedWindowId: this.focusedWindowId,
      },
      { source: 'operator.workspace' },
    );
})();
}

  setGridLayout(layout: ShellGridLayoutId, profile: ShellViewportProfile): void {
    this.requestedGridLayout = layout;
    const nextLayout = coerceGridLayoutForViewport(layout, profile);
    const previousLayout = this.effectiveGridLayout;
    this.effectiveGridLayout = nextLayout;
    this.ensureFocusedWindowVisible();
    this.commit();
    ((previousLayout !== nextLayout) ? (() => {
      this.eventBus.publish(
        'shell/grid-layout-changed',
        {
          previousLayout,
          nextLayout,
          focusedWindowId: this.focusedWindowId,
        },
        { source: 'operator.workspace' },
      );
    })() : undefined);
  }

  focusWindow(windowId: string): void {
const target = this.cachedSnapshot.visibleWindows.find((w) => w.windowId === windowId);
return (!target || target.windowId === this.focusedWindowId) ? (() => {
      return;
    })() : (() => {
const prevWin = this.windows.find((w) => w.windowId === this.focusedWindowId);
this.focusedWindowId = target.windowId;
this.commit();
this.eventBus.publish(
      'shell/active-module-changed',
      {
        previousModuleId: prevWin?.moduleId ?? null,
        nextModuleId: target.moduleId,
        windowId: target.windowId,
      },
      { source: 'operator.workspace' },
    );
})();
}

  switchFocusedModule(moduleId: DomainModuleId): void {
const currentIndex = this.windows.findIndex((w) => w.windowId === this.focusedWindowId);
return (currentIndex < 0) ? (() => { return; })() : (() => {
const current = this.windows[currentIndex];
return (current.moduleId === moduleId) ? (() => {
      return;
    })() : (() => {
const previousModuleId = current.moduleId;
this.windows = this.windows.map((slot, idx) =>
      idx === currentIndex ? { ...slot, moduleId } : slot,
    );
this.commit();
this.eventBus.publish(
      'shell/active-module-changed',
      {
        previousModuleId,
        nextModuleId: moduleId,
        windowId: current.windowId,
      },
      { source: 'operator.workspace' },
    );
})();
})();
}

  setThemeMode(themeMode: ShellThemeMode): void {
return (this.themeMode === themeMode) ? (() => { return; })() : (() => {
this.themeMode = themeMode;
this.commit();
})();
}

  resetDefaultWindows(): void {
    this.windows = DEFAULT_WINDOWS.map((slot) => ({ ...slot }));
    this.focusedWindowId = 'win-1';
    this.commit();
  }

  private ensureFocusedWindowVisible(): void {
    const count = windowCountForLayout(this.effectiveGridLayout);
    const visibleIds = new Set(this.windows.slice(0, count).map((w) => w.windowId));
    ((!visibleIds.has(this.focusedWindowId)) ? (() => {
      this.focusedWindowId = this.windows[0]?.windowId ?? 'win-1';
    })() : undefined);
  }

  private buildSnapshot(): WorkspaceSnapshot {
    const count = windowCountForLayout(this.effectiveGridLayout);
    const frozenWindows = Object.freeze(this.windows.map((w) => Object.freeze({ ...w })));
    const visibleWindows = Object.freeze(frozenWindows.slice(0, count));
    return Object.freeze({
      gridLayout: this.effectiveGridLayout,
      requestedGridLayout: this.requestedGridLayout,
      focusedWindowId: this.focusedWindowId,
      windows: frozenWindows,
      visibleWindows,
      themeMode: this.themeMode,
    });
  }

  private commit(): void {
    this.cachedSnapshot = this.buildSnapshot();
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }
}
