import { describe, expect, it, vi } from 'vitest';
import { createRenderPortRegistry } from './render-port-registry';

describe('RenderPortRegistry', () => {
  it('keeps decode scope retained continuously across tab-panel -> floating-window -> split-panel -> pip moves', () => {
    let clock = 1000;
    const registry = createRenderPortRegistry(() => (clock += 10));
    const events: string[] = [];
    const unsub = registry.subscribe((scope) => events.push(scope));
    const scope = 'host-plz110::display:0';

    const first = registry.attachPort('tab-1', scope, 'tab-panel');
    expect(first.reusedExistingScope).toBe(false);
    expect(first.binding.containerKind).toBe('tab-panel');
    expect(registry.isScopeRetained(scope)).toBe(true);

    // Move directly to floating window
    const floated = registry.movePort('tab-1', 'float-1', 'floating-window');
    expect(floated.preservedScope).toBe(true);
    expect(floated.binding?.containerKind).toBe('floating-window');
    expect(registry.getPort('tab-1')).toBeNull();
    expect(registry.getPort('float-1')?.streamScope).toBe(scope);
    expect(registry.isScopeRetained(scope)).toBe(true);

    // Retain owner bridges an unmount/remount gap while moving to split panel
    registry.retainScope(scope, 'portal:float-1');
    expect(registry.detachPort('float-1')).toEqual({ detachedScope: scope, scopeStillRetained: true });
    expect(registry.isScopeRetained(scope)).toBe(true);

    const docked = registry.attachPort('split-p2', scope, 'split-panel');
    expect(docked.reusedExistingScope).toBe(true);
    expect(registry.unretainScope(scope, 'portal:float-1')).toBe(true);

    // Move to PiP
    const pipped = registry.movePort('split-p2', 'pip-1', 'pip');
    expect(pipped.preservedScope).toBe(true);
    expect(pipped.binding?.containerKind).toBe('pip');
    expect(registry.listPortsForScope(scope)).toHaveLength(1);

    // Explicit close of the final port releases the scope
    expect(registry.detachPort('pip-1')).toEqual({ detachedScope: scope, scopeStillRetained: false });
    expect(registry.isScopeRetained(scope)).toBe(false);
    expect(events.length).toBeGreaterThanOrEqual(6);
    unsub();
  });

  it('tracks multiple concurrent ports and retainers independently without premature release', () => {
    const registry = createRenderPortRegistry();
    const listener = vi.fn();
    registry.subscribe(listener);
    const scope = 'host-mac::app:12';

    registry.attachPort('port-a', scope, 'tab-panel');
    registry.attachPort('port-b', scope, 'floating-window');
    registry.retainScope(scope, 'cache-pin');
    expect(registry.listPortsForScope(scope)).toHaveLength(2);

    expect(registry.detachPort('port-a').scopeStillRetained).toBe(true);
    expect(registry.detachPort('port-b').scopeStillRetained).toBe(true);
    expect(registry.isScopeRetained(scope)).toBe(true);

    expect(registry.unretainScope(scope, 'cache-pin')).toBe(false);
    expect(registry.isScopeRetained(scope)).toBe(false);

    // Reset clears both ports and retainers
    registry.attachPort('port-c', scope, 'split-panel');
    registry.retainScope(scope, 'temp');
    registry.reset();
    expect(registry.isScopeRetained(scope)).toBe(false);
    expect(registry.listPortsForScope(scope)).toHaveLength(0);
    expect(listener).toHaveBeenCalled();
  });
});
