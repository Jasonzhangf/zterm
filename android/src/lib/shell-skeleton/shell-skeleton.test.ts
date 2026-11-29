import { describe, expect, it, vi } from 'vitest';
import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  coerceGridLayoutForViewport,
  OperatorRegistry,
  resolveShellViewportProfile,
  TypedEventBus,
  validateShellModuleConfig,
  type ShellModuleConfig,
} from './index';
import { createTuiShellModuleConfig } from '../../modules/tui';
import { createStreamShellModuleConfig } from '../../modules/stream';
import { createMonitorShellModuleConfig } from '../../modules/monitor';

interface CounterState {
  readonly count: number;
  readonly label: string;
}

type CounterIntent =
  | { readonly type: 'increment'; readonly delta?: number }
  | { readonly type: 'noop' };

interface CounterProjection {
  readonly windowId: string;
  readonly summary: string;
}

class CounterTestOperator extends BaseModuleOperator<
  CounterState,
  CounterIntent,
  CounterProjection
> {
  public disposedReason: string | null = null;

  constructor(bus?: TypedEventBus) {
    super({
      operatorId: 'operator.test.counter',
      moduleId: 'tui',
      eventBus: bus,
      createInitialWindowState: (windowId) => ({
        count: 0,
        label: `win:${windowId}`,
      }),
      projectWindowState: (windowId, state) => ({
        windowId,
        summary: `${state.label}=${state.count}`,
      }),
    });
  }

  protected onIntent(windowId: string, intent: CounterIntent): void {
    if (intent.type === 'noop') {
      this.updateWindowState(windowId, (prev) => prev);
      return;
    }
    const delta = intent.delta ?? 1;
    this.updateWindowState(windowId, (prev) => ({
      ...prev,
      count: prev.count + delta,
    }));
  }

  protected onDispose(reason: string): void {
    this.disposedReason = reason;
  }
}

describe('shell-skeleton / TypedEventBus', () => {
  it('delivers typed control-plane events with deterministic correlation IDs and bounded history', () => {
    const bus = new TypedEventBus({ maxHistorySize: 3, now: () => 1_700_000_000_000 });
    const receivedTopics: string[] = [];
    const receivedModChanges: string[] = [];

    const unsubTopic = bus.subscribeTopic('shell/active-module-changed', (env) => {
      receivedModChanges.push(`${env.correlationId}:${env.payload.nextModuleId}`);
    });
    const unsubWildcard = bus.subscribeAll((env) => {
      receivedTopics.push(env.topic);
    });

    bus.publish(
      'shell/active-module-changed',
      { previousModuleId: null, nextModuleId: 'tui', windowId: 'win-1' },
      { source: 'test-suite', correlationId: 'corr-init' },
    );
    bus.publish(
      'shell/corner-overlay-changed',
      { windowId: 'win-1', activeCorner: 'tr', reason: 'trigger-toggle' },
      { source: 'test-suite' },
    );
    bus.publish(
      'shell/corner-overlay-changed',
      { windowId: 'win-1', activeCorner: null, reason: 'backdrop-dismiss' },
      { source: 'test-suite' },
    );
    bus.publish(
      'shell/grid-layout-changed',
      { previousLayout: '1x1', nextLayout: '2x1', focusedWindowId: 'win-2' },
      { source: 'test-suite' },
    );

    expect(receivedModChanges).toEqual(['corr-init:tui']);
    expect(receivedTopics).toHaveLength(4);
    expect(bus.getBoundedHistory()).toHaveLength(3);
    expect(bus.getBoundedHistory('shell/grid-layout-changed')).toHaveLength(1);

    unsubTopic();
    unsubWildcard();
  });

  it('isolates subscriber errors and rejects binary or oversized bulk payloads', () => {
    const capturedErrors: unknown[] = [];
    const bus = new TypedEventBus({
      maxPayloadArrayLength: 4,
      onSubscriberError: (err) => capturedErrors.push(err),
    });

    const healthySpy = vi.fn();
    bus.subscribeTopic('monitor/alert-raised', () => {
      throw new Error('subscriber boom');
    });
    bus.subscribeTopic('monitor/alert-raised', healthySpy);

    bus.publish(
      'monitor/alert-raised',
      { alertId: 'a1', severity: 'warning', nodeId: 'router-1', summary: 'high latency' },
      { source: 'probe' },
    );

    expect(capturedErrors).toHaveLength(1);
    expect(healthySpy).toHaveBeenCalledTimes(1);

    const customBus = new TypedEventBus<{ 'illegal/raw': { bytes: Uint8Array }; 'illegal/rows': { items: number[] } }>({
      maxPayloadArrayLength: 3,
    });

    expect(() =>
      customBus.publish(
        'illegal/raw',
        { bytes: new Uint8Array([1, 2, 3]) },
        { source: 'bad-producer' },
      ),
    ).toThrow(/Rejected binary data-plane payload/);

    expect(() =>
      customBus.publish(
        'illegal/rows',
        { items: [1, 2, 3, 4] },
        { source: 'bad-producer' },
      ),
    ).toThrow(/Rejected bulk array payload/);
  });
});

describe('shell-skeleton / BaseModuleOperator & OperatorRegistry', () => {
  it('maintains per-window immutable state and reference-stable projections for useSyncExternalStore', () => {
    const bus = new TypedEventBus();
    const operator = new CounterTestOperator(bus);
    operator.start();

    const p1a = operator.getProjection('win-a');
    const p1b = operator.getProjection('win-a');
    expect(p1a).toBe(p1b);
    expect(p1a.summary).toBe('win:win-a=0');

    const listener = vi.fn();
    const unsubscribe = operator.subscribe(listener);

    operator.handleIntent('win-a', { type: 'noop' });
    expect(listener).not.toHaveBeenCalled();
    expect(operator.getProjection('win-a')).toBe(p1a);

    operator.handleIntent('win-a', { type: 'increment', delta: 3 });
    expect(listener).toHaveBeenCalledTimes(1);

    const p2 = operator.getProjection('win-a');
    expect(p2).not.toBe(p1a);
    expect(p2.summary).toBe('win:win-a=3');
    expect(operator.getProjection('win-b').summary).toBe('win:win-b=0');

    unsubscribe();
    operator.dispose('unit-test-complete');
    expect(operator.disposedReason).toBe('unit-test-complete');
  });

  it('registers domain operators and disposes them in reverse registration order', async () => {
    const bus = new TypedEventBus();
    const viewport = resolveShellViewportProfile({ widthPx: 390, heightPx: 844 });
    const ctx = { eventBus: bus, getViewportProfile: () => viewport };

    const tuiCfg = createTuiShellModuleConfig();
    const streamCfg = createStreamShellModuleConfig();
    const monitorCfg = createMonitorShellModuleConfig();

    const registry = new OperatorRegistry();
    registry.register('tui', tuiCfg.createOperator(ctx));
    registry.register('stream', streamCfg.createOperator(ctx));
    registry.register('monitor', monitorCfg.createOperator(ctx));

    expect(registry.listRegisteredModules()).toEqual(['tui', 'stream', 'monitor']);
    expect(() => registry.register('tui', tuiCfg.createOperator(ctx))).toThrow(/already registered/);

    await registry.startAll();
    await registry.dispatchIntent('tui', 'pane-1', {
      type: 'select-session',
      serverId: 'srv-mac',
      sessionId: 'tmux-main',
    });
    await registry.dispatchIntent('stream', 'pane-2', {
      type: 'attach-target',
      targetWindowId: 'cg-42',
      targetTitle: 'Xcode',
    });

    const tuiProjection = registry.getOperator<unknown, unknown, { activeSessionId: string | null }>('tui').getProjection('pane-1');
    const streamProjection = registry.getOperator<unknown, unknown, { targetTitle: string | null; fps: number }>('stream').getProjection('pane-2');
    expect(tuiProjection.activeSessionId).toBe('tmux-main');
    expect(streamProjection.targetTitle).toBe('Xcode');
    expect(streamProjection.fps).toBe(60);

    registry.disposeAll('shutdown');
    expect(registry.listRegisteredModules()).toEqual([]);
  });
});

describe('shell-skeleton / validateShellModuleConfig', () => {
  it('validates tui, stream, and monitor declarative module configs and catches malformed slots', () => {
    expect(validateShellModuleConfig(createTuiShellModuleConfig()).valid).toBe(true);
    expect(validateShellModuleConfig(createStreamShellModuleConfig()).valid).toBe(true);
    expect(validateShellModuleConfig(createMonitorShellModuleConfig()).valid).toBe(true);

    const brokenConfig = {
      ...createTuiShellModuleConfig(),
      displayName: '   ',
      corners: {
        ...createTuiShellModuleConfig().corners,
        br: {
          slot: 'bl',
          overlayKind: 'popover',
          autoDismissOnCommit: true,
          projectTrigger: () => ({ label: 'bad', visible: true }),
        },
      },
    } as unknown as ShellModuleConfig;

    const validation = validateShellModuleConfig(brokenConfig);
    expect(validation.valid).toBe(false);
    expect(validation.errors.some((e) => e.includes('displayName'))).toBe(true);
    expect(validation.errors.some((e) => e.includes('Corner slot mismatch'))).toBe(true);
    expect(() => assertValidShellModuleConfig(brokenConfig)).toThrow(/Invalid module config/);
  });
});

describe('shell-skeleton / resolveShellViewportProfile', () => {
  it('resolves phone portrait & landscape and tablet portrait & landscape modes accurately', () => {
    const phonePortrait = resolveShellViewportProfile({
      widthPx: 390,
      heightPx: 844,
      safeAreaInsets: { top: 47, bottom: 34 },
      keyboardHeightPx: 280,
    });
    expect(phonePortrait.mode).toBe('phone-portrait');
    expect(phonePortrait.allowedGridLayouts).toEqual(['1x1']);
    expect(phonePortrait.corners.tl.effectiveOverlayKind).toBe('popover');
    expect(phonePortrait.corners.br.effectiveOverlayKind).toBe('sheet-bottom');
    expect(phonePortrait.bottomTriggerLiftPx).toBe(34 + 280 + 12);

    const phoneLandscape = resolveShellViewportProfile({
      widthPx: 844,
      heightPx: 390,
      safeAreaInsets: { left: 47, right: 47 },
    });
    expect(phoneLandscape.mode).toBe('phone-landscape');
    expect(phoneLandscape.allowedGridLayouts).toEqual(['1x1']);
    expect(phoneLandscape.corners.br.effectiveOverlayKind).toBe('popover');
    expect(phoneLandscape.corners.br.maxWidthPx).toBe(320);

    const tabletPortrait = resolveShellViewportProfile({
      widthPx: 820,
      heightPx: 1180,
      splitActive: true,
    });
    expect(tabletPortrait.mode).toBe('tablet-portrait');
    expect(tabletPortrait.allowedGridLayouts).toEqual(['1x1', '1x2']);
    expect(tabletPortrait.maxSimultaneousWindows).toBe(2);

    const tabletLandscape = resolveShellViewportProfile({
      widthPx: 1180,
      heightPx: 820,
      splitActive: true,
    });
    expect(tabletLandscape.mode).toBe('tablet-landscape');
    expect(tabletLandscape.allowedGridLayouts).toEqual(['1x1', '2x1', '1+2']);
    expect(tabletLandscape.maxSimultaneousWindows).toBe(3);

    expect(coerceGridLayoutForViewport('1+2', tabletLandscape)).toBe('1+2');
    expect(coerceGridLayoutForViewport('1+2', tabletPortrait)).toBe('1x2');
    expect(coerceGridLayoutForViewport('2x1', phonePortrait)).toBe('1x1');
  });
});
