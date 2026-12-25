import { vi } from "vitest";

export function createBridgeSettingsStorageMock() {
  return {
    settings: {
      servers: [], targetHost: "127.0.0.1", targetPort: 3333, targetAuthToken: "",
      terminalCacheLines: 3000, terminalThemeId: "default", terminalWidthMode: "mirror-fixed",
    },
    setSettings: vi.fn(),
  };
}

export function createHostStorageMock() {
  return {
    hosts: [], isLoaded: true, addHost: vi.fn(), updateHost: vi.fn(), deleteHost: vi.fn(),
    upsertHost: (host: any) => ({
      ...host,
      id: host.id || `host:${host.bridgeHost}:${host.bridgePort}:${host.sessionName}`,
      createdAt: host.createdAt || Date.now(),
    }),
  };
}

export function createQuickActionStorageMock() {
  return { quickActions: [], setQuickActions: vi.fn() };
}

export function createShortcutActionStorageMock() {
  return { shortcutActions: [], setShortcutActions: vi.fn() };
}

export function createShortcutFrequencyStorageMock() {
  return { frequency: {}, increment: vi.fn(), reset: vi.fn() };
}

export function createSessionDraftStorageMock() {
  return { drafts: {}, setDraft: vi.fn(), clearDraft: vi.fn(), pruneDrafts: vi.fn() };
}

export function createSessionHistoryStorageMock() {
  return {
    sessionGroups: [], setSessionGroupSelection: vi.fn(),
    deleteSessionGroup: vi.fn(), pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
  };
}

export function createAppUpdateMock() {
  return {
    preferences: { manifestUrl: "", autoCheckOnLaunch: false, ignoreUntilManualCheck: false, skippedVersionCode: undefined, lastCheckedAt: undefined, lastSeenVersionCode: undefined },
    runtimeVersionCode: 1011491, latestManifest: null, availableManifest: null, checking: false, installing: false,
    lastError: null, updateStage: "idle", setPreferences: vi.fn(), checkForUpdates: vi.fn(),
    dismissAvailableManifest: vi.fn(), skipCurrentVersion: vi.fn(), ignoreUntilManualCheck: vi.fn(),
    resetIgnorePolicy: vi.fn(), startUpdate: vi.fn(),
  };
}

export function createRelayAppUpdateMock() {
  return {
    ...createAppUpdateMock(),
    updateStage: null, hasNewVersion: false, hasUpdateIgnorePolicy: false,
    applyRelayManifestSource: vi.fn(), rollbackBackup: vi.fn(), isRollingBack: false, rollbackToPreviousVersion: vi.fn(),
  };
}

export const TmuxSessionPickerSheet = () => null;
export const ConnectionsPage = () => <div data-testid="connections-page" />;
export const ConnectionPropertiesPage = () => <div data-testid="connection-properties-page" />;
export const SettingsPage = () => <div data-testid="settings-page" />;
export const TerminalHeaderStub = () => <div data-testid="terminal-header" />;
export const TabManagerSheet = () => null;
export const SessionScheduleSheet = () => null;
export const TerminalQuickBarStub = () => <div data-testid="terminal-quickbar" />;
