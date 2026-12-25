export type RenderPortContainerKind =
  | 'tab-panel'
  | 'split-panel'
  | 'floating-window'
  | 'pip';

export interface RenderPortBinding {
  readonly portId: string;
  readonly streamScope: string;
  readonly containerKind: RenderPortContainerKind;
  readonly attachedAt: number;
}

export interface RenderPortRegistry {
  attachPort(
    portId: string,
    streamScope: string,
    containerKind: RenderPortContainerKind,
  ): { readonly binding: RenderPortBinding; readonly reusedExistingScope: boolean };
  detachPort(portId: string): {
    readonly detachedScope: string | null;
    readonly scopeStillRetained: boolean;
  };
  movePort(
    fromPortId: string,
    toPortId: string,
    nextContainerKind: RenderPortContainerKind,
  ): { readonly binding: RenderPortBinding | null; readonly preservedScope: boolean };
  retainScope(streamScope: string, ownerId: string): void;
  unretainScope(streamScope: string, ownerId: string): boolean;
  isScopeRetained(streamScope: string): boolean;
  listPortsForScope(streamScope: string): readonly RenderPortBinding[];
  getPort(portId: string): RenderPortBinding | null;
  subscribe(listener: (streamScope: string) => void): () => void;
  reset(): void;
}

export function createRenderPortRegistry(
  now: () => number = () => Date.now(),
): RenderPortRegistry {
  const ports = new Map<string, RenderPortBinding>();
  const scopeRetainers = new Map<string, Set<string>>();
  const listeners = new Set<(streamScope: string) => void>();

  const notify = (streamScope: string) => {
    for (const listener of listeners) {
      listener(streamScope);
    }
  };

  const countPortsForScope = (streamScope: string): number => {
    let count = 0;
    for (const binding of ports.values()) {
      if (binding.streamScope === streamScope) {
        count += 1;
      }
    }
    return count;
  };

  const isScopeRetained = (streamScope: string): boolean => {
    const retainers = scopeRetainers.get(streamScope);
    return (retainers !== undefined && retainers.size > 0) || countPortsForScope(streamScope) > 0;
  };

  const attachPort: RenderPortRegistry['attachPort'] = (portId, streamScope, containerKind) => {
    const existing = ports.get(portId);
    const prevScope = existing?.streamScope ?? null;
    const reusedExistingScope = isScopeRetained(streamScope);
    const binding: RenderPortBinding = Object.freeze({
      portId,
      streamScope,
      containerKind,
      attachedAt: now(),
    });
    ports.set(portId, binding);
    if (prevScope !== null && prevScope !== streamScope) {
      notify(prevScope);
    }
    notify(streamScope);
    return { binding, reusedExistingScope };
  };

  const detachPort: RenderPortRegistry['detachPort'] = (portId) => {
    const existing = ports.get(portId);
    if (!existing) {
      return { detachedScope: null, scopeStillRetained: false };
    }
    ports.delete(portId);
    const scopeStillRetained = isScopeRetained(existing.streamScope);
    notify(existing.streamScope);
    return { detachedScope: existing.streamScope, scopeStillRetained };
  };

  const movePort: RenderPortRegistry['movePort'] = (fromPortId, toPortId, nextContainerKind) => {
    const existing = ports.get(fromPortId);
    if (!existing) {
      return { binding: null, preservedScope: false };
    }
    const binding: RenderPortBinding = Object.freeze({
      portId: toPortId,
      streamScope: existing.streamScope,
      containerKind: nextContainerKind,
      attachedAt: now(),
    });
    ports.set(toPortId, binding);
    if (fromPortId !== toPortId) {
      ports.delete(fromPortId);
    }
    notify(existing.streamScope);
    return { binding, preservedScope: isScopeRetained(existing.streamScope) };
  };

  const retainScope: RenderPortRegistry['retainScope'] = (streamScope, ownerId) => {
    let owners = scopeRetainers.get(streamScope);
    if (!owners) {
      owners = new Set<string>();
      scopeRetainers.set(streamScope, owners);
    }
    owners.add(ownerId);
    notify(streamScope);
  };

  const unretainScope: RenderPortRegistry['unretainScope'] = (streamScope, ownerId) => {
    const owners = scopeRetainers.get(streamScope);
    if (owners) {
      owners.delete(ownerId);
      if (owners.size === 0) {
        scopeRetainers.delete(streamScope);
      }
    }
    const retained = isScopeRetained(streamScope);
    notify(streamScope);
    return retained;
  };

  const listPortsForScope: RenderPortRegistry['listPortsForScope'] = (streamScope) => {
    const matched: RenderPortBinding[] = [];
    for (const binding of ports.values()) {
      if (binding.streamScope === streamScope) {
        matched.push(binding);
      }
    }
    return matched;
  };

  const getPort: RenderPortRegistry['getPort'] = (portId) => ports.get(portId) ?? null;

  const subscribe: RenderPortRegistry['subscribe'] = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const reset: RenderPortRegistry['reset'] = () => {
    const touched = new Set<string>();
    for (const binding of ports.values()) {
      touched.add(binding.streamScope);
    }
    for (const scope of scopeRetainers.keys()) {
      touched.add(scope);
    }
    ports.clear();
    scopeRetainers.clear();
    for (const scope of touched) {
      notify(scope);
    }
  };

  return {
    attachPort,
    detachPort,
    movePort,
    retainScope,
    unretainScope,
    isScopeRetained,
    listPortsForScope,
    getPort,
    subscribe,
    reset,
  };
}

export const globalRenderPortRegistry: RenderPortRegistry = createRenderPortRegistry();
