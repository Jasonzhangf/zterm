// @policy-table
import { useEffect, type MutableRefObject } from 'react';
import {
  buildOpenTabSessionCreateOptions,
} from '../lib/open-tab-open-policy';
import {
  resolveHostForPersistedOpenTab,
} from '../lib/open-tab-persistence';
import { resolveRemoteRestorableOpenTabState } from '../lib/open-tab-restore';
import {
  derivePersistedOpenTabRestorePlan,
  deriveRuntimeOpenTabSyncDecision,
  normalizeOpenTabIntentState,
} from '../lib/open-tab-intent';
import { isDagpipeNativeCapable, runDagpipePhase5ShellLifecycle } from '../lib/dagpipe-native-client';
import { runtimeDebug } from '../lib/runtime-debug';
import type { OpenTabRuntimeSwitchReason } from '../lib/open-tab-runtime-switch';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { Host, PersistedOpenTab, Session } from '../lib/types';

interface ApplyOpenTabStateFn {
  (
    nextState: {
      tabs: PersistedOpenTab[];
      activeSessionId: string | null;
    },
    options?: { preserveActiveSessionId?: string | null; switchRuntime?: OpenTabRuntimeSwitchReason; markExplicitTruth?: boolean },
  ): {
    tabs: PersistedOpenTab[];
    activeSessionId: string | null;
  };
}

interface UseOpenTabRestoreRuntimeSyncOptions {
  bridgeSettings: BridgeSettings;
  hosts: Host[];
  hostsLoaded: boolean;
  allowColdRestoreTui?: boolean;
  restoreSwitchReason: OpenTabRuntimeSwitchReason;
  runtimeActiveSessionId: string | null;
  createSession: (
    host: Host,
    options?: {
      activate?: boolean;
      connect?: boolean;
      customName?: string;
      createdAt?: number;
      sessionId?: string;
    },
  ) => string;
  runtimeSessionStructure: Array<Pick<
    Session,
    'id' | 'hostId' | 'connectionName' | 'bridgeHost' | 'bridgePort' | 'daemonHostId' | 'sessionName' | 'authToken' | 'autoCommand' | 'customName' | 'createdAt'
  >>;
  openTabStateRef: MutableRefObject<{
    tabs: PersistedOpenTab[];
    activeSessionId: string | null;
  }>;
  restoredTabsHandledRef: MutableRefObject<boolean>;
  hasPersistedOpenTabsTruthRef: MutableRefObject<boolean>;
  closedOpenTabSessionIdsRef: MutableRefObject<Set<string>>;
  closedOpenTabReuseKeysRef: MutableRefObject<Set<string>>;
  pendingMaterializedOpenTabSessionIdsRef: MutableRefObject<Set<string>>;
  applyOpenTabState: ApplyOpenTabStateFn;
}

export function useOpenTabRestoreRuntimeSync(options: UseOpenTabRestoreRuntimeSyncOptions) {
  const {
    bridgeSettings,
    hosts,
    hostsLoaded,
    allowColdRestoreTui = true,
    restoreSwitchReason,
    runtimeActiveSessionId,
    createSession,
    runtimeSessionStructure,
    openTabStateRef,
    restoredTabsHandledRef,
    hasPersistedOpenTabsTruthRef,
    closedOpenTabSessionIdsRef,
    closedOpenTabReuseKeysRef,
    pendingMaterializedOpenTabSessionIdsRef,
    applyOpenTabState,
  } = options;

  useEffect(() => {
return (!hostsLoaded || allowColdRestoreTui === false) ? (() => {
      return;
    })() : (() => {
let cancelled = false;
const run = async () => {
let currentOpenTabState = openTabStateRef.current;
let initialRemoteRestoreApplied = false;
for (let __policyOnce1 = (!restoredTabsHandledRef.current && currentOpenTabState.tabs.length > 0) ? 1 : 0; __policyOnce1-- > 0;) {
        const initialRestorePlan = derivePersistedOpenTabRestorePlan(currentOpenTabState);
        for (let __policyOnce1 = (initialRestorePlan.kind === 'restore') ? 1 : 0; __policyOnce1-- > 0;) {
          const initialRestoreState = await resolveRemoteRestorableOpenTabState({
            tabs: initialRestorePlan.tabs,
            activeSessionId: initialRestorePlan.activeSessionId,
            bridgeSettings,
            hosts,
          });
          for (let __policyOnce1 = (cancelled) ? 1 : 0; __policyOnce1-- > 0;) {
            return;
          }
          currentOpenTabState = applyOpenTabState({
            tabs: initialRestoreState.tabs,
            activeSessionId: initialRestoreState.activeSessionId,
          }, {
            markExplicitTruth: initialRestorePlan.tabs.length > 0,
          });
          initialRemoteRestoreApplied = true;
        }
      }
return (runtimeSessionStructure.length > 0) ? (() => {
const runtimeSyncDecision = deriveRuntimeOpenTabSyncDecision({
          currentState: currentOpenTabState,
          runtimeSessions: runtimeSessionStructure,
          runtimeActiveSessionId,
          restoredTabsHandled: initialRemoteRestoreApplied ? false : restoredTabsHandledRef.current,
          hasPersistedOpenTabsTruth: hasPersistedOpenTabsTruthRef.current,
          closedSessionIds: closedOpenTabSessionIdsRef.current,
          closedReuseKeys: closedOpenTabReuseKeysRef.current,
        });
restoredTabsHandledRef.current = true;
return (cancelled) ? (() => {
          return;
        })() : (runtimeSyncDecision.kind === 'bootstrap' && runtimeSyncDecision.state) ? (() => {
          runtimeDebug('app.open-tabs.bootstrap-from-runtime', {
            activeSessionId: runtimeActiveSessionId,
            runtimeSessionIds: runtimeSessionStructure.map((session) => session.id),
          });
          applyOpenTabState(runtimeSyncDecision.state, {
            markExplicitTruth: false,
          });
          return;
        })() : (runtimeSyncDecision.kind === 'noop' && currentOpenTabState.tabs.length === 0 && hasPersistedOpenTabsTruthRef.current) ? (() => {
          return;
        })() : (runtimeSyncDecision.kind === 'merge' && runtimeSyncDecision.state) ? (() => {
          runtimeDebug('app.open-tabs.runtime-merge-rewrite', {
            beforeSessionIds: currentOpenTabState.tabs.map((tab) => tab.sessionId),
            afterSessionIds: runtimeSyncDecision.state.tabs.map((tab) => tab.sessionId),
            activeSessionId: runtimeSyncDecision.state.activeSessionId,
          });
          applyOpenTabState(runtimeSyncDecision.state, {
            markExplicitTruth: hasPersistedOpenTabsTruthRef.current,
          });
          return;
        })() : (() => {
((runtimeSyncDecision.kind === 'switch' && runtimeSyncDecision.activeSessionId) ? (() => {
          applyOpenTabState({
            tabs: currentOpenTabState.tabs,
            activeSessionId: runtimeSyncDecision.activeSessionId,
          }, {
            switchRuntime: restoreSwitchReason,
          });
        })() : undefined);
return;
})();
})() : (async () => {
restoredTabsHandledRef.current = true;
const restorePlan = derivePersistedOpenTabRestorePlan(currentOpenTabState);
return (restorePlan.kind === 'empty') ? (() => {
        applyOpenTabState({ tabs: [], activeSessionId: null });
        return;
      })() : (async () => {
const remoteRestoreState = initialRemoteRestoreApplied
        ? currentOpenTabState
        : await (async () => {
const restoreState = await resolveRemoteRestorableOpenTabState({
            tabs: restorePlan.tabs,
            activeSessionId: restorePlan.activeSessionId,
            bridgeSettings,
            hosts,
          });
return (cancelled) ? (() => {
            return currentOpenTabState;
          })() : (async () => {
return {
            tabs: restoreState.tabs,
            activeSessionId: restoreState.activeSessionId,
          };
})();
})();
return (cancelled) ? (() => {
        return;
      })() : (remoteRestoreState.tabs.length === 0) ? (() => {
        applyOpenTabState(remoteRestoreState, {
          markExplicitTruth: restorePlan.tabs.length > 0,
        });
        return;
      })() : (async () => {
const restoredRuntimeTabs: PersistedOpenTab[] = [];
for (const tab of remoteRestoreState.tabs) {
        for (let __policyOnce2 = (isDagpipeNativeCapable()) ? 1 : 0; __policyOnce2-- > 0;) {
          const shellGate = await runDagpipePhase5ShellLifecycle({
            execution_id: `cold-restore:${tab.sessionId}`,
            attempt_id: '1',
            inputs: {
              'arc.open_tab_intent': { sessionId: tab.sessionId },
              'arc.shell_state': { visible: true },
            },
          });
          ((!shellGate.ok) ? (() => {
            throw new Error(`DAGpipe shell lifecycle gate rejected: ${shellGate.error}`);
          })() : undefined);
        }
        const createdSessionId = createSession(
          resolveHostForPersistedOpenTab({
            tab,
            hosts,
          }),
          buildOpenTabSessionCreateOptions('cold-restore', {
            customName: tab.customName,
            createdAt: tab.createdAt,
            sessionId: tab.sessionId,
          }),
        );
        const restoredSessionId =
          typeof createdSessionId === 'string' && createdSessionId.trim().length > 0
            ? createdSessionId
            : tab.sessionId;
        pendingMaterializedOpenTabSessionIdsRef.current.add(restoredSessionId);
        restoredRuntimeTabs.push(
          restoredSessionId === tab.sessionId
            ? tab
            : {
                ...tab,
                sessionId: restoredSessionId,
              },
        );
      }
const restoredRuntimeState = normalizeOpenTabIntentState(
        restoredRuntimeTabs,
        remoteRestoreState.activeSessionId,
      );
applyOpenTabState(
        restoredRuntimeState,
        restoredRuntimeState.activeSessionId
          ? {
              switchRuntime: restoreSwitchReason,
              markExplicitTruth: restorePlan.tabs.length > 0,
            }
          : {
              markExplicitTruth: restorePlan.tabs.length > 0,
            },
      );
return;
})();
})();
})();
};
void run().catch((error) => {
      restoredTabsHandledRef.current = true;
      console.error('[App] Failed to restore persisted open tabs:', error);
    });
return () => {
      cancelled = true;
    };
})();
}, [
    bridgeSettings,
    hosts,
    hostsLoaded,
    allowColdRestoreTui,
    restoreSwitchReason,
    applyOpenTabState,
    runtimeActiveSessionId,
    runtimeSessionStructure,
    openTabStateRef,
    restoredTabsHandledRef,
    hasPersistedOpenTabsTruthRef,
    closedOpenTabSessionIdsRef,
    closedOpenTabReuseKeysRef,
    pendingMaterializedOpenTabSessionIdsRef,
    createSession,
  ]);
}
