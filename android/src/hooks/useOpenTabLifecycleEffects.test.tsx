// @vitest-environment jsdom

import { useRef } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createForegroundRefreshRuntime } from '../lib/app-foreground-refresh';
import { subscribeNativeForegroundResume, subscribeNativeNetworkChange } from '../lib/native-lifecycle-channel';
import { createNetworkIdentityRuntime } from '../lib/network-identity';
import {
  useOpenTabLifecycleEffects,
  useBackgroundLiveSessionHandoff,
} from './useOpenTabLifecycleEffects';
import type { Session } from '../lib/types';
import type { SessionTargetNetworkProbeFailure } from '../contexts/session-context-target-network-probe-runtime';

const capacitorAppHarness = vi.hoisted(() => {
  const listenersByEventName: Record<string, Array<(payload: any) => void>> = {};
  return {
    addListener: vi.fn((eventName: string, listener: (payload: any) => void) => {
      listenersByEventName[eventName] = listenersByEventName[eventName] || [];
      listenersByEventName[eventName]!.push(listener);
      return {
        remove: vi.fn(async () => {
          listenersByEventName[eventName] = (listenersByEventName[eventName] || [])
            .filter((candidate) => candidate !== listener);
        }),
      };
    }),
    emit(eventName: string, payload: any) {
      (listenersByEventName[eventName] || []).forEach((listener) => listener(payload));
    },
    count(eventName: string) {
      return this.addListener.mock.calls.filter((call) => call[0] === eventName).length;
    },
    reset() {
      Object.keys(listenersByEventName).forEach((eventName) => {
        listenersByEventName[eventName] = [];
      });
      this.addListener.mockClear();
    },
  };
});

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: capacitorAppHarness.addListener,
  },
}));

// Capacitor Network harness
const capacitorNetworkHarness = vi.hoisted(() => {
  const listenersByEventName: Record<string, Array<(payload: any) => void>> = {};
  return {
    addListener: vi.fn((eventName: string, listener: (payload: any) => void) => {
      listenersByEventName[eventName] = listenersByEventName[eventName] || [];
      listenersByEventName[eventName]!.push(listener);
      return {
        remove: vi.fn(async () => {
          listenersByEventName[eventName] = (listenersByEventName[eventName] || [])
            .filter((candidate) => candidate !== listener);
        }),
      };
    }),
    getStatus: vi.fn(async () => ({ connected: true, connectionType: 'wifi' })),
    emit(eventName: string, payload: any) {
      (listenersByEventName[eventName] || []).forEach((listener) => listener(payload));
    },
    count(eventName: string) {
      return this.addListener.mock.calls.filter((call) => call[0] === eventName).length;
    },
    reset() {
      Object.keys(listenersByEventName).forEach((eventName) => {
        listenersByEventName[eventName] = [];
      });
      this.addListener.mockClear();
      this.getStatus.mockClear();
    },
  };
});
vi.mock('@capacitor/network', () => ({
  Network: {
    addListener: capacitorNetworkHarness.addListener,
    getStatus: capacitorNetworkHarness.getStatus,
  },
}));

const baseSession = {
  id: 's1',
  title: 'session',
  state: 'connected',
} as Session;

function LifecycleHarness({
  onForegroundResume,
  auditOpenTabsAgainstRemoteSessions,
  onForegroundActiveChange = vi.fn(),
  reportTargetNetworkProbeError = vi.fn(),
  sessions = [baseSession],
}: {
  onForegroundResume: (reason: 'visibilitychange' | 'resume' | 'appStateChange') => void;
  auditOpenTabsAgainstRemoteSessions: (reason: any) => Promise<void>;
  onForegroundActiveChange?: (active: boolean) => void;
  reportTargetNetworkProbeError?: (failure: SessionTargetNetworkProbeFailure) => void;
  sessions?: Session[];
}) {
  const sessionsRef = useRef<Session[]>(sessions);
  const openTabStateRef = useRef({
    tabs: [{ sessionId: 's1' }],
    activeSessionId: 's1',
  });
  const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());

  useOpenTabLifecycleEffects({
    sessionsRef,
    openTabStateRef,
    foregroundRefreshRuntimeRef,
    onForegroundActiveChange,
    onForegroundResume,
    auditOpenTabsAgainstRemoteSessions,
    notifyTargetNetworkSignal: vi.fn(),
    reportTargetNetworkProbeError,
    bumpFollowResetEpoch: vi.fn(),
  });

  return <div>mounted</div>;
}

afterEach(() => {
  cleanup();
  capacitorAppHarness.reset();
  capacitorNetworkHarness.reset();
  vi.useRealTimers();
});

describe('useOpenTabLifecycleEffects', () => {
  it('releases every live session immediately when the app goes background', () => {
    const setActiveBodySubscriptionSuppressed = vi.fn();
    const setLiveSessionIds = vi.fn();

    function HandoffHarness({ appForegroundActive }: { appForegroundActive: boolean }) {
      useBackgroundLiveSessionHandoff({
        appForegroundActive,
        liveSessionIds: ['s1', 's2'],
        setActiveBodySubscriptionSuppressed,
        setLiveSessionIds,
      });
      return <div>mounted</div>;
    }

    const view = render(<HandoffHarness appForegroundActive />);
    setLiveSessionIds.mockClear();
    setActiveBodySubscriptionSuppressed.mockClear();

    view.rerender(<HandoffHarness appForegroundActive={false} />);

    // Background is business-idle: no 5-minute grace period may keep tmux
    // sessions attached. The daemon must see body demand drop immediately.
    expect(setActiveBodySubscriptionSuppressed).toHaveBeenCalledWith(true);
    expect(setLiveSessionIds).toHaveBeenCalledWith([]);

    view.rerender(<HandoffHarness appForegroundActive />);

    expect(setActiveBodySubscriptionSuppressed).toHaveBeenCalledWith(false);
    expect(setLiveSessionIds).toHaveBeenCalledWith(['s1', 's2']);
  });

  it('keeps retained transport independent from UI lifecycle', () => {
    const onForegroundResume = vi.fn();
    render(<LifecycleHarness
      onForegroundResume={onForegroundResume}
      auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
    />);

    expect(onForegroundResume).not.toHaveBeenCalled();
  });

  it('projects inactive without starting a second background owner', async () => {
    const onForegroundActiveChange = vi.fn();
    render(<LifecycleHarness
      onForegroundResume={vi.fn()}
      auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
      onForegroundActiveChange={onForegroundActiveChange}
    />);

    capacitorAppHarness.emit('appStateChange', { isActive: false });
    expect(onForegroundActiveChange).toHaveBeenCalledTimes(1);
    expect(onForegroundActiveChange).toHaveBeenCalledWith(false);

    capacitorAppHarness.emit('appStateChange', { isActive: true });
    expect(onForegroundActiveChange).toHaveBeenCalledWith(true);
  });

  it('keeps the service alive across foreground/background transitions', () => {
    const onForegroundResume = vi.fn();
    render(<LifecycleHarness
      onForegroundResume={onForegroundResume}
      auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
    />);

    capacitorAppHarness.emit('appStateChange', { isActive: false });
    capacitorAppHarness.emit('appStateChange', { isActive: true });
    capacitorAppHarness.emit('appStateChange', { isActive: false });

    expect(onForegroundResume).toHaveBeenCalled();
  });

  it('routes a native page-show signal through the existing foreground recovery owner', () => {
    vi.useFakeTimers();
    const onForegroundResume = vi.fn();
    const onForegroundActiveChange = vi.fn();
    const auditOpenTabsAgainstRemoteSessions = vi.fn(async () => undefined);
    render(<LifecycleHarness
      onForegroundResume={onForegroundResume}
      onForegroundActiveChange={onForegroundActiveChange}
      auditOpenTabsAgainstRemoteSessions={auditOpenTabsAgainstRemoteSessions}
    />);

    capacitorAppHarness.emit('appStateChange', { isActive: false });
    onForegroundActiveChange.mockClear();
    window.ZTermNativeLifecycle?.notifyForegroundResume();
    window.ZTermNativeLifecycle?.notifyForegroundResume();

    expect(onForegroundResume).toHaveBeenCalledTimes(1);
    expect(onForegroundResume).toHaveBeenCalledWith('resume');
    expect(auditOpenTabsAgainstRemoteSessions).toHaveBeenCalledTimes(1);
    expect(onForegroundActiveChange).toHaveBeenCalledTimes(1);
    expect(onForegroundActiveChange).toHaveBeenCalledWith(true);
  });

  it('does not start native background execution when no retained session exists', async () => {
    const onForegroundActiveChange = vi.fn();
    render(<LifecycleHarness
      onForegroundResume={vi.fn()}
      auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
      onForegroundActiveChange={onForegroundActiveChange}
      sessions={[]}
    />);

    capacitorAppHarness.emit('appStateChange', { isActive: false });
    capacitorAppHarness.emit('appStateChange', { isActive: false });

    expect(onForegroundActiveChange).toHaveBeenCalledTimes(1);
    expect(onForegroundActiveChange).toHaveBeenCalledWith(false);
    expect(onForegroundActiveChange).toHaveBeenCalledWith(false);
  });

  it('does not stop physical transport when the UI projection loses a session', async () => {
    const onForegroundActiveChange = vi.fn();
    const view = render(<LifecycleHarness
      onForegroundResume={vi.fn()}
      auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
      onForegroundActiveChange={onForegroundActiveChange}
    />);

    capacitorAppHarness.emit('appStateChange', { isActive: false });

    view.rerender(<LifecycleHarness
      onForegroundResume={vi.fn()}
      auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
      onForegroundActiveChange={onForegroundActiveChange}
      sessions={[{ ...baseSession, state: 'closed' } as Session]}
    />);

    expect(onForegroundActiveChange).toHaveBeenCalledWith(false);
  });

  it('keeps one Capacitor appStateChange listener across callback-only rerenders', async () => {
    const firstResume = vi.fn();
    const secondResume = vi.fn();
    const firstAudit = vi.fn(async () => undefined);
    const secondAudit = vi.fn(async () => undefined);

    const view = render(
      <LifecycleHarness
        onForegroundResume={firstResume}
        auditOpenTabsAgainstRemoteSessions={firstAudit}
      />,
    );
    expect(capacitorAppHarness.count('appStateChange')).toBe(1);

    view.rerender(
      <LifecycleHarness
        onForegroundResume={secondResume}
        auditOpenTabsAgainstRemoteSessions={secondAudit}
      />,
    );

    expect(capacitorAppHarness.count('appStateChange')).toBe(1);

    capacitorAppHarness.emit('appStateChange', { isActive: true });

    expect(firstResume).not.toHaveBeenCalled();
    expect(secondResume).toHaveBeenCalledWith('appStateChange');
    expect(firstAudit).not.toHaveBeenCalled();
    expect(secondAudit).toHaveBeenCalledWith('appStateChange');
  });

  it('keeps one Capacitor Network networkStatusChange listener across callback-only rerenders', async () => {
    const view = render(
      <LifecycleHarness
        onForegroundResume={vi.fn()}
        auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
      />,
    );
    expect(capacitorNetworkHarness.count('networkStatusChange')).toBe(1);

    view.rerender(
      <LifecycleHarness
        onForegroundResume={vi.fn()}
        auditOpenTabsAgainstRemoteSessions={vi.fn(async () => undefined)}
      />,
    );

    expect(capacitorNetworkHarness.count('networkStatusChange')).toBe(1);
  });

  it('routes network change only to the target probe without changing foreground truth', async () => {
    const auditOpenTabs = vi.fn(async () => undefined);
    const onForegroundActiveChange = vi.fn();
    const notifyTargetNetworkSignal = vi.fn();

    const HarnessWithMocks = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({
        tabs: [{ sessionId: 's1' }],
        activeSessionId: 's1',
      });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      const reportTargetNetworkProbeError = vi.fn();

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundActiveChange,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: auditOpenTabs,
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError,
        bumpFollowResetEpoch: vi.fn(),
      });

      return <div>mounted</div>;
    };

    render(<HarnessWithMocks />);

    capacitorNetworkHarness.emit('networkStatusChange', {
      connected: true,
      connectionType: 'wifi',
    });

    expect(notifyTargetNetworkSignal).toHaveBeenCalledWith({
      connected: true,
      connectionType: 'wifi',
      source: 'capacitor',
    });
    expect(auditOpenTabs).not.toHaveBeenCalled();
    expect(onForegroundActiveChange).not.toHaveBeenCalled();
  });

  it('keeps foreground truth unchanged when platform network reports disconnected', async () => {
    const onForegroundActiveChange = vi.fn();
    const notifyTargetNetworkSignal = vi.fn();

    const HarnessWithMocks = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({
        tabs: [{ sessionId: 's1' }],
        activeSessionId: 's1',
      });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      const reportTargetNetworkProbeError = vi.fn();

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundActiveChange,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError,
        bumpFollowResetEpoch: vi.fn(),
      });

      return <div>mounted</div>;
    };

    render(<HarnessWithMocks />);

    capacitorNetworkHarness.emit('networkStatusChange', {
      connected: false,
      connectionType: 'none',
    });

    expect(notifyTargetNetworkSignal).toHaveBeenCalledWith({
      connected: false,
      connectionType: 'none',
      source: 'capacitor',
    });
    expect(onForegroundActiveChange).not.toHaveBeenCalled();
  });

  it('still routes a network generation to the target owner when no tab is active', async () => {
    const auditOpenTabs = vi.fn(async () => undefined);
    const notifyTargetNetworkSignal = vi.fn();

    const HarnessNoActiveSession = () => {
      const sessionsRef = useRef<Session[]>([]);
      const openTabStateRef = useRef({ tabs: [], activeSessionId: null });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      const reportTargetNetworkProbeError = vi.fn();

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: auditOpenTabs,
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError,
        bumpFollowResetEpoch: vi.fn(),
      });
      return <div>mounted</div>;
    };
    render(<HarnessNoActiveSession />);
    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'cellular' });
    expect(notifyTargetNetworkSignal).toHaveBeenCalledWith({
      connected: true,
      connectionType: 'cellular',
      source: 'capacitor',
    });
    expect(auditOpenTabs).not.toHaveBeenCalled();
  });

  it('probes retained daemon targets on foreground resume even without an active tab', () => {
    const auditOpenTabs = vi.fn(async () => undefined);
    const notifyTargetNetworkSignal = vi.fn();

    const HarnessNoActiveSession = () => {
      const sessionsRef = useRef<Session[]>([]);
      const openTabStateRef = useRef({ tabs: [], activeSessionId: null });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      const reportTargetNetworkProbeError = vi.fn();

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: auditOpenTabs,
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError,
        bumpFollowResetEpoch: vi.fn(),
      });
      return <div>mounted</div>;
    };

    render(<HarnessNoActiveSession />);
    capacitorAppHarness.emit('appStateChange', { isActive: true });

    expect(notifyTargetNetworkSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'foreground-resume',
      }),
    );
    expect(auditOpenTabs).not.toHaveBeenCalled();
  });

  it('stamps capacitor network changes with generation and retires stale transports across generations', async () => {
    const notifyTargetNetworkSignal = vi.fn();
    const networkIdentity = createNetworkIdentityRuntime({
      sampleInterfaces: async () => [],
    });

    const HarnessWithNetworkIdentity = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({ tabs: [{ sessionId: 's1' }], activeSessionId: 's1' });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      const reportTargetNetworkProbeError = vi.fn();

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError,
        bumpFollowResetEpoch: vi.fn(),
        networkIdentity,
      });
      return <div>mounted</div>;
    };

    render(<HarnessWithNetworkIdentity />);

    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'wifi' });
    expect(notifyTargetNetworkSignal).toHaveBeenLastCalledWith({
      connected: true,
      connectionType: 'wifi',
      source: 'capacitor',
      networkGeneration: 1,
      fingerprintChanged: true,
    });

    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'cellular' });
    expect(notifyTargetNetworkSignal).toHaveBeenLastCalledWith({
      connected: true,
      connectionType: 'cellular',
      source: 'capacitor',
      networkGeneration: 2,
      fingerprintChanged: true,
    });

    // Same-generation event does not re-advance the generation.
    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'cellular' });
    expect(notifyTargetNetworkSignal).toHaveBeenLastCalledWith({
      connected: true,
      connectionType: 'cellular',
      source: 'capacitor',
      networkGeneration: 2,
      fingerprintChanged: false,
    });
  });

  it('routes a native snapshot failure to the daemon-connection typed error owner', async () => {
    const notifyTargetNetworkSignal = vi.fn();
    const reportTargetNetworkProbeError = vi.fn();
    const networkIdentity = createNetworkIdentityRuntime();
    capacitorNetworkHarness.getStatus.mockResolvedValue({ connected: true, connectionType: 'wifi' });

    const HarnessWithNetworkIdentity = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({ tabs: [{ sessionId: 's1' }], activeSessionId: 's1' });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError,
        bumpFollowResetEpoch: vi.fn(),
        networkIdentity,
      });
      return <div>mounted</div>;
    };

    render(<HarnessWithNetworkIdentity />);
    capacitorAppHarness.emit('appStateChange', { isActive: true });

    await vi.waitFor(() => {
      expect(reportTargetNetworkProbeError).toHaveBeenCalledWith({
        type: 'TargetNetworkProbeError04NativeSnapshot',
        message: 'NetworkIdentity native snapshot capability is not active',
      });
    });
    expect(notifyTargetNetworkSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'foreground-resume',
      }),
    );
  });

  it('recovers a backgrounded network change on foreground resume with a cross-generation signal', async () => {
    const notifyTargetNetworkSignal = vi.fn();
    const networkIdentity = createNetworkIdentityRuntime({
      sampleInterfaces: async () => [],
    });
    capacitorNetworkHarness.getStatus.mockResolvedValue({ connected: true, connectionType: 'cellular' });

    const HarnessWithNetworkIdentity = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({ tabs: [{ sessionId: 's1' }], activeSessionId: 's1' });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      const reportTargetNetworkProbeError = vi.fn();

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError,
        bumpFollowResetEpoch: vi.fn(),
        networkIdentity,
      });
      return <div>mounted</div>;
    };

    render(<HarnessWithNetworkIdentity />);
    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'wifi' });

    // Background: hide the document so the cellular event is dropped while hidden.
    const originalVisibility = document.visibilityState;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    capacitorAppHarness.emit('appStateChange', { isActive: false });
    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'cellular' });

    // Foreground: immediate same-generation signal first, then resample discovers
    // the backgrounded cellular switch and emits the cross-generation signal.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    capacitorAppHarness.emit('appStateChange', { isActive: true });
    await vi.waitFor(() => {
      expect(notifyTargetNetworkSignal).toHaveBeenCalledWith({
        source: 'foreground-resume',
        networkGeneration: 2,
        fingerprintChanged: true,
      });
    });
    Object.defineProperty(document, 'visibilityState', { value: originalVisibility, configurable: true });

    expect(notifyTargetNetworkSignal).toHaveBeenCalledWith({
      source: 'foreground-resume',
      networkGeneration: 1,
      fingerprintChanged: false,
    });
  });

  it('leaves native-service transports on the service network owner during foreground resume', async () => {
    const notifyTargetNetworkSignal = vi.fn();
    const networkIdentity = createNetworkIdentityRuntime({
      sampleInterfaces: async () => [],
    });
    capacitorNetworkHarness.getStatus.mockResolvedValue({ connected: true, connectionType: 'cellular' });

    const HarnessNativeTransportOwner = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({ tabs: [{ sessionId: 's1' }], activeSessionId: 's1' });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());

      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError: vi.fn(),
        bumpFollowResetEpoch: vi.fn(),
        networkIdentity,
        foregroundResamplesNetworkIdentity: false,
      });
      return <div>mounted</div>;
    };

    render(<HarnessNativeTransportOwner />);
    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'wifi' });
    notifyTargetNetworkSignal.mockClear();

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    capacitorAppHarness.emit('appStateChange', { isActive: false });
    capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'cellular' });

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    capacitorAppHarness.emit('appStateChange', { isActive: true });
    await Promise.resolve();

    expect(notifyTargetNetworkSignal).not.toHaveBeenCalled();
    expect(capacitorNetworkHarness.getStatus).not.toHaveBeenCalled();
  });

  it('broadcasts ZTermNativeLifecycle.notifyNetworkChange on Capacitor network switch without re-entering notifyTargetNetworkSignal', async () => {
    const notifyTargetNetworkSignal = vi.fn();
    const nativeNetworkSubscriber = vi.fn();
    const unsubscribe = subscribeNativeNetworkChange(nativeNetworkSubscriber);
    const networkIdentity = createNetworkIdentityRuntime({
      sampleInterfaces: async () => [],
    });

    const Harness = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({ tabs: [{ sessionId: 's1' }], activeSessionId: 's1' });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError: vi.fn(),
        bumpFollowResetEpoch: vi.fn(),
        networkIdentity,
      });
      return <div>mounted</div>;
    };

    try {
      render(<Harness />);
      capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'wifi' });
      notifyTargetNetworkSignal.mockClear();
      nativeNetworkSubscriber.mockClear();

      capacitorNetworkHarness.emit('networkStatusChange', { connected: true, connectionType: 'cellular' });
      expect(nativeNetworkSubscriber).toHaveBeenCalledTimes(1);
      expect(notifyTargetNetworkSignal).toHaveBeenCalledTimes(1);
      expect(notifyTargetNetworkSignal).toHaveBeenCalledWith(expect.objectContaining({
        source: 'capacitor',
        connected: true,
        connectionType: 'cellular',
        fingerprintChanged: true,
      }));
    } finally {
      unsubscribe();
    }
  });

  it('isolates throwing native foreground resume subscribers so remaining handlers still run', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const healthy = vi.fn();
    const unsubBad = subscribeNativeForegroundResume(() => {
      throw new Error('broken-subscriber');
    });
    const unsubGood = subscribeNativeForegroundResume(healthy);
    try {
      window.ZTermNativeLifecycle?.notifyForegroundResume();
      expect(healthy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      unsubBad();
      unsubGood();
      warnSpy.mockRestore();
    }
  });

  it('ignores repeated native network change jitter when local address fingerprint is unchanged and fires only on real switch', async () => {
    const notifyTargetNetworkSignal = vi.fn();
    const auditOpenTabsAgainstRemoteSessions = vi.fn(async () => undefined);
    let currentAddresses = {
      connected: true,
      connectionType: 'cellular',
      addresses: [
        { address: '10.60.35.178', interfaceName: 'rmnet0', family: 'ipv4', vpn: false, transport: 'cellular' },
        { address: 'fe80::1234', interfaceName: 'rmnet0', family: 'ipv6', vpn: false, transport: 'cellular' },
      ],
    };
    const prevBridge = (globalThis as typeof globalThis & { ZTermHarmonyNetwork?: unknown }).ZTermHarmonyNetwork;
    (globalThis as typeof globalThis & { ZTermHarmonyNetwork?: unknown }).ZTermHarmonyNetwork = {
      getLocalAddressesJson: () => JSON.stringify(currentAddresses),
    };

    const Harness = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({ tabs: [{ sessionId: 's1' }], activeSessionId: 's1' });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions,
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError: vi.fn(),
        bumpFollowResetEpoch: vi.fn(),
      });
      return <div>mounted</div>;
    };

    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 15));

    try {
      render(<Harness />);
      // Baseline event: establishes fingerprint, probe-only (fingerprintChanged=false).
      window.ZTermNativeLifecycle?.notifyNetworkChange?.();
      await flush();
      expect(notifyTargetNetworkSignal).toHaveBeenCalledTimes(1);
      expect(notifyTargetNetworkSignal).toHaveBeenLastCalledWith(expect.objectContaining({
        fingerprintChanged: false,
        connectionType: 'cellular',
      }));
      expect(auditOpenTabsAgainstRemoteSessions).not.toHaveBeenCalled();

      // Volatile link-local change with same IPv4/bearer: still fingerprintChanged=false!
      currentAddresses = {
        ...currentAddresses,
        addresses: [
          { address: '10.60.35.178', interfaceName: 'rmnet0', family: 'ipv4', vpn: false, transport: 'cellular' },
          { address: 'fe80::9999', interfaceName: 'rmnet0', family: 'ipv6', vpn: false, transport: 'cellular' },
        ],
      };
      window.ZTermNativeLifecycle?.notifyNetworkChange?.();
      await flush();
      expect(notifyTargetNetworkSignal).toHaveBeenCalledTimes(2);
      expect(notifyTargetNetworkSignal).toHaveBeenLastCalledWith(expect.objectContaining({
        fingerprintChanged: false,
        networkGeneration: 0,
      }));
      expect(auditOpenTabsAgainstRemoteSessions).not.toHaveBeenCalled();

      // Real bearer + IP switch (cellular -> wifi): fingerprintChanged=true & generation advances!
      currentAddresses = {
        connected: true,
        connectionType: 'wifi',
        addresses: [
          { address: '192.168.0.10', interfaceName: 'wlan0', family: 'ipv4', vpn: false, transport: 'wifi' },
        ],
      };
      window.ZTermNativeLifecycle?.notifyNetworkChange?.();
      await flush();
      expect(notifyTargetNetworkSignal).toHaveBeenCalledTimes(3);
      expect(notifyTargetNetworkSignal).toHaveBeenLastCalledWith(expect.objectContaining({
        fingerprintChanged: true,
        connectionType: 'wifi',
        networkGeneration: 1,
      }));
      expect(auditOpenTabsAgainstRemoteSessions).toHaveBeenCalledTimes(1);
    } finally {
      (globalThis as typeof globalThis & { ZTermHarmonyNetwork?: unknown }).ZTermHarmonyNetwork = prevBridge;
    }
  });

  it('never blindly sets fingerprintChanged=true when no native address bridge is present', async () => {
    const notifyTargetNetworkSignal = vi.fn();
    const Harness = () => {
      const sessionsRef = useRef<Session[]>([baseSession]);
      const openTabStateRef = useRef({ tabs: [{ sessionId: 's1' }], activeSessionId: 's1' });
      const foregroundRefreshRuntimeRef = useRef(createForegroundRefreshRuntime());
      useOpenTabLifecycleEffects({
        sessionsRef,
        openTabStateRef,
        foregroundRefreshRuntimeRef,
        onForegroundResume: vi.fn(),
        auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
        notifyTargetNetworkSignal,
        reportTargetNetworkProbeError: vi.fn(),
        bumpFollowResetEpoch: vi.fn(),
      });
      return <div>mounted</div>;
    };

    render(<Harness />);
    window.ZTermNativeLifecycle?.notifyNetworkChange?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
    expect(notifyTargetNetworkSignal).toHaveBeenCalledTimes(1);
    expect(notifyTargetNetworkSignal).toHaveBeenLastCalledWith(expect.objectContaining({
      fingerprintChanged: false,
    }));
  });
});
