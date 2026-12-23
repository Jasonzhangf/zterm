// @policy-table
import type { ShellControlEventMap, TypedEventBus } from './event-bus';
import type { DomainModuleId } from './module-config';

export interface ModuleOperator<TState = unknown, TIntent = unknown, TProjection = unknown> {
  readonly operatorId: string;
  start(): void | Promise<void>;
  handleIntent(windowId: string, intent: TIntent): void | Promise<void>;
  getState(windowId: string): Readonly<TState>;
  getProjection(windowId: string): TProjection;
  subscribe(listener: () => void): () => void;
  dispose(reason: string): void;
}

export interface BaseModuleOperatorOptions<TState, TProjection> {
  readonly operatorId: string;
  readonly moduleId: DomainModuleId;
  readonly eventBus?: TypedEventBus<ShellControlEventMap>;
  createInitialWindowState(windowId: string): TState;
  projectWindowState(windowId: string, state: Readonly<TState>): TProjection;
}

interface CachedProjectionEntry<TState, TProjection> {
  readonly stateRef: Readonly<TState>;
  readonly projection: TProjection;
}

/**
 * Reusable Layer 2 orchestration base class providing per-window immutable state,
 * reference-stable projections for React `useSyncExternalStore`, and clean lifecycle disposal.
 */
export abstract class BaseModuleOperator<TState extends object, TIntent, TProjection>
  implements ModuleOperator<TState, TIntent, TProjection>
{
  readonly operatorId: string;
  protected readonly moduleId: DomainModuleId;
  protected readonly eventBus?: TypedEventBus<ShellControlEventMap>;

  private readonly createInitialStateFn: (windowId: string) => TState;
  private readonly projectStateFn: (windowId: string, state: Readonly<TState>) => TProjection;
  private readonly windowStates = new Map<string, Readonly<TState>>();
  private readonly projectionCache = new Map<string, CachedProjectionEntry<TState, TProjection>>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private started = false;
  private disposed = false;

  protected constructor(options: BaseModuleOperatorOptions<TState, TProjection>) {
    this.operatorId = options.operatorId;
    this.moduleId = options.moduleId;
    this.eventBus = options.eventBus;
    this.createInitialStateFn = options.createInitialWindowState;
    this.projectStateFn = options.projectWindowState;
  }

  get isStarted(): boolean {
    return this.started;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  start(): void | Promise<void> {
return (this.disposed) ? (() => {
      throw new Error(`[ModuleOperator:${this.operatorId}] Cannot start a disposed operator.`);
    })() : (this.started) ? (() => {
      return;
    })() : (() => {
this.started = true;
return this.onStart();
})();
}

  handleIntent(windowId: string, intent: TIntent): void | Promise<void> {
return (this.disposed) ? (() => {
      return;
    })() : (() => {
const normalizedWindowId = this.normalizeWindowId(windowId);
const intentType =
      intent && typeof intent === 'object' && 'type' in (intent as Record<string, unknown>)
        ? String((intent as Record<string, unknown>).type)
        : typeof intent;
this.eventBus?.publish(
      'operator/intent-dispatched',
      {
        moduleId: this.moduleId,
        windowId: normalizedWindowId,
        intentType,
      },
      { source: this.operatorId },
    );
return this.onIntent(normalizedWindowId, intent);
})();
}

  getState(windowId: string): Readonly<TState> {
    const normalizedWindowId = this.normalizeWindowId(windowId);
    let current = this.windowStates.get(normalizedWindowId);
    ((!current) ? (() => {
      current = Object.freeze({ ...this.createInitialStateFn(normalizedWindowId) });
      this.windowStates.set(normalizedWindowId, current);
    })() : undefined);
    return current;
  }

  getProjection(windowId: string): TProjection {
const normalizedWindowId = this.normalizeWindowId(windowId);
const currentState = this.getState(normalizedWindowId);
const cached = this.projectionCache.get(normalizedWindowId);
return (cached && cached.stateRef === currentState) ? (() => {
      return cached.projection;
    })() : (() => {
const projection = this.projectStateFn(normalizedWindowId, currentState);
const frozenProjection =
      projection && typeof projection === 'object'
        ? (Object.freeze({ ...(projection as object) }) as TProjection)
        : projection;
this.projectionCache.set(normalizedWindowId, {
      stateRef: currentState,
      projection: frozenProjection,
    });
return frozenProjection;
})();
}

  subscribe(listener: () => void): () => void {
return (this.disposed) ? (() => {
      return () => {};
    })() : (() => {
this.listeners.add(listener);
return () => {
      this.listeners.delete(listener);
    };
})();
}

  dispose(reason: string): void {
return (this.disposed) ? (() => {
      return;
    })() : (() => {
this.disposed = true;
this.started = false;
try {
      this.onDispose(reason);
    } finally {
      this.listeners.clear();
      this.projectionCache.clear();
      this.windowStates.clear();
    }
})();
}

  protected updateWindowState(
    windowId: string,
    updater: (prev: Readonly<TState>) => TState,
  ): Readonly<TState> {
return (this.disposed) ? (() => {
      return this.getState(windowId);
    })() : (() => {
const normalizedWindowId = this.normalizeWindowId(windowId);
const prev = this.getState(normalizedWindowId);
const candidate = updater(prev);
return (Object.is(candidate, prev)) ? (() => {
      return prev;
    })() : (() => {
const next = Object.freeze({ ...candidate });
this.windowStates.set(normalizedWindowId, next);
this.projectionCache.delete(normalizedWindowId);
this.revision += 1;
this.eventBus?.publish(
      'operator/projection-updated',
      {
        moduleId: this.moduleId,
        windowId: normalizedWindowId,
        revision: this.revision,
      },
      { source: this.operatorId },
    );
for (const listener of Array.from(this.listeners)) {
      listener();
    }
return next;
})();
})();
}

  protected listWindowIds(): readonly string[] {
    return Array.from(this.windowStates.keys());
  }

  protected onStart(): void | Promise<void> {}

  protected abstract onIntent(windowId: string, intent: TIntent): void | Promise<void>;

  protected onDispose(_reason: string): void {}

  private normalizeWindowId(windowId: string): string {
const trimmed = windowId?.trim();
return (!trimmed) ? (() => {
      throw new Error(`[ModuleOperator:${this.operatorId}] windowId must be a non-empty string.`);
    })() : (() => {
return trimmed;
})();
}
}

/**
 * Coordinates registration, startup, intent routing, and reverse-order disposal
 * of domain module operators without allowing any direct operator-to-operator references.
 */
export class OperatorRegistry {
  private readonly operators = new Map<DomainModuleId, ModuleOperator<unknown, unknown, unknown>>();
  private readonly registrationOrder: DomainModuleId[] = [];

  register<TState, TIntent, TProjection>(
    moduleId: DomainModuleId,
    operator: ModuleOperator<TState, TIntent, TProjection>,
  ): void {
return (this.operators.has(moduleId)) ? (() => {
      throw new Error(`[OperatorRegistry] Operator for module "${moduleId}" is already registered.`);
    })() : (() => {
this.operators.set(moduleId, operator as ModuleOperator<unknown, unknown, unknown>);
this.registrationOrder.push(moduleId);
})();
}

  getOperator<TState = unknown, TIntent = unknown, TProjection = unknown>(
    moduleId: DomainModuleId,
  ): ModuleOperator<TState, TIntent, TProjection> {
const operator = this.operators.get(moduleId);
return (!operator) ? (() => {
      throw new Error(`[OperatorRegistry] No operator registered for module "${moduleId}".`);
    })() : (() => {
return operator as ModuleOperator<TState, TIntent, TProjection>;
})();
}

  hasOperator(moduleId: DomainModuleId): boolean {
    return this.operators.has(moduleId);
  }

  listRegisteredModules(): readonly DomainModuleId[] {
    return [...this.registrationOrder];
  }

  async startAll(): Promise<void> {
    for (const moduleId of this.registrationOrder) {
      const operator = this.operators.get(moduleId);
      for (let __policyOnce2 = (operator) ? 1 : 0; __policyOnce2-- > 0;) {
        await operator!.start();
      }
    }
  }

  async dispatchIntent<TIntent = unknown>(
    moduleId: DomainModuleId,
    windowId: string,
    intent: TIntent,
  ): Promise<void> {
    const operator = this.getOperator<unknown, TIntent, unknown>(moduleId);
    await operator.handleIntent(windowId, intent);
  }

  disposeAll(reason: string): void {
    const reverseOrder = [...this.registrationOrder].reverse();
    for (const moduleId of reverseOrder) {
      const operator = this.operators.get(moduleId);
      ((operator) ? (() => {
        operator.dispose(reason);
      })() : undefined);
    }
    this.operators.clear();
    this.registrationOrder.length = 0;
  }
}
