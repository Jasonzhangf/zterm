import { describe, expect, it } from 'vitest';
import {
  decideMacShellDraftSaveRoute,
  MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE,
  decideMacShellOtaCheckOutcome,
  MAC_SHELL_OTA_CHECK_OUTCOME_TABLE,
  decideMacShellOtaProgress,
  MAC_SHELL_OTA_PROGRESS_TABLE,
  decideMacShellRestoreDisposition,
  MAC_SHELL_RESTORE_DISPOSITION_TABLE,
  MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS,
  MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE,
  MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS,
  MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE,
  type MacShellSharedWorkspaceRouteRow,
  type MacShellTabRuntimeEnsureRow,
  type MacShellDraftSaveRouteRow,
  type MacShellOtaCheckOutcomeRow,
  type MacShellOtaProgressRow,
  type MacShellRestoreDispositionRow,
} from './mac-app-shell-policy';

describe('Wave 14 MacAppShell Chip Spec Conformance', () => {
  it('enforces frozen Cold Tables and 2-stage Pure SESE graphs across all 4 MacAppShell circuits', () => {
    const tables = [
      MAC_SHELL_OTA_PROGRESS_TABLE,
      MAC_SHELL_OTA_CHECK_OUTCOME_TABLE,
      MAC_SHELL_RESTORE_DISPOSITION_TABLE,
      MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE,
    ];
    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(4);
    }

    const circuits = [
      decideMacShellOtaProgress,
      decideMacShellOtaCheckOutcome,
      decideMacShellRestoreDisposition,
      decideMacShellDraftSaveRoute,
    ];
    for (const fn of circuits) {
      expect(typeof fn).toBe('function');
    }
  });

  it('evaluates decideMacShellOtaProgress and proves Cold-Table swap control', () => {
    expect(
      decideMacShellOtaProgress(MAC_SHELL_OTA_PROGRESS_TABLE, {
        phase: 'downloading',
        percent: 42,
      }),
    ).toEqual({
      label: '下载中 42%',
      fsmEventKind: 'DOWNLOAD_PROGRESS',
      percent: 42,
    });
    expect(
      decideMacShellOtaProgress(MAC_SHELL_OTA_PROGRESS_TABLE, {
        phase: 'downloading',
        receivedBytes: 5 * 1024 * 1024,
      }),
    ).toEqual({
      label: '下载中 5.0MB',
      fsmEventKind: null,
      percent: null,
    });
    expect(
      decideMacShellOtaProgress(MAC_SHELL_OTA_PROGRESS_TABLE, {
        phase: 'installing',
      }),
    ).toEqual({
      label: '安装中…',
      fsmEventKind: 'EXTRACT_COMPLETE',
      percent: null,
    });

    const customTable: readonly MacShellOtaProgressRow[] = Object.freeze(
      MAC_SHELL_OTA_PROGRESS_TABLE.map((row): MacShellOtaProgressRow =>
        row.phase === 'installing'
          ? { ...row, staticLabel: '正在写入应用包…', fsmEventKind: 'INSTALL_COMPLETE' }
          : row,
      ),
    );
    expect(
      decideMacShellOtaProgress(customTable, { phase: 'installing' }),
    ).toEqual({
      label: '正在写入应用包…',
      fsmEventKind: 'INSTALL_COMPLETE',
      percent: null,
    });
  });

  it('evaluates decideMacShellOtaCheckOutcome and proves Cold-Table swap control', () => {
    const autoErrorInput = {
      status: 'error' as const,
      hasLatestPackage: false,
      manual: false,
    };
    expect(
      decideMacShellOtaCheckOutcome(MAC_SHELL_OTA_CHECK_OUTCOME_TABLE,
        autoErrorInput,
      ),
    ).toBe('retain-base-memory');

    const customTable: readonly MacShellOtaCheckOutcomeRow[] = Object.freeze(
      MAC_SHELL_OTA_CHECK_OUTCOME_TABLE.map((row): MacShellOtaCheckOutcomeRow =>
        row.manual === false ? { ...row, action: 'apply-fail' } : row,
      ),
    );
    expect(
      decideMacShellOtaCheckOutcome(customTable, autoErrorInput),
    ).toBe('apply-fail');
  });

  it('evaluates decideMacShellRestoreDisposition and proves Cold-Table swap control', () => {
    const manualRestoreInput = {
      restorableCount: 3,
      shouldPrompt: false,
      startupRestoreMode: 'manual',
    };
    expect(
      decideMacShellRestoreDisposition(MAC_SHELL_RESTORE_DISPOSITION_TABLE,
        manualRestoreInput,
      ),
    ).toBe('pause-all-silent');

    const customTable: readonly MacShellRestoreDispositionRow[] = Object.freeze(
      MAC_SHELL_RESTORE_DISPOSITION_TABLE.map((row): MacShellRestoreDispositionRow =>
        row.disposition === 'pause-all-silent'
          ? { ...row, disposition: 'pause-all-and-prompt' }
          : row,
      ),
    );
    expect(
      decideMacShellRestoreDisposition(customTable, manualRestoreInput),
    ).toBe('pause-all-and-prompt');
  });

  it('evaluates decideMacShellDraftSaveRoute and proves Cold-Table swap control', () => {
    const createAndConnectInput = {
      bridgeHost: '192.168.1.10',
      sessionName: 'main',
      editingHostId: null,
      connectAfterSave: true,
    };
    expect(
      decideMacShellDraftSaveRoute(MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE,
        createAndConnectInput,
      ),
    ).toBe('create-host-and-open-connection');

    const customTable: readonly MacShellDraftSaveRouteRow[] = Object.freeze(
      MAC_SHELL_DRAFT_SAVE_ROUTE_TABLE.map((row): MacShellDraftSaveRouteRow =>
        row.action === 'create-host-and-open-connection'
          ? { ...row, action: 'create-host-and-close-launcher' }
          : row,
      ),
    );
    expect(
      decideMacShellDraftSaveRoute(customTable, createAndConnectInput),
    ).toBe('create-host-and-close-launcher');
  });

  it('evaluates Wave 23C MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS & MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS with Cold-Table swap', () => {
    expect(Object.isFrozen(MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE)).toBe(true);
    expect(Object.isFrozen(MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE)).toBe(true);

    const ensureInput = {
      tabKind: 'remote-stream',
      hasRuntimeKey: true,
      hasLocalTmuxSession: false,
      hasRemoteTarget: true,
      activeTabPaused: true,
      isActiveTarget: true,
      isVisibleStream: true,
    };
    expect(MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS.run(MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE, ensureInput)).toEqual({
      action: 'admit-remote-control-only',
      connectionPlane: 'control-only',
      shouldConnect: true,
    });
    const terminalOverrideTable: readonly MacShellTabRuntimeEnsureRow[] = Object.freeze(
      MAC_SHELL_TAB_RUNTIME_ENSURE_TABLE.map((row): MacShellTabRuntimeEnsureRow =>
        row.action === 'admit-remote-control-only'
          ? { ...row, connectionPlane: 'terminal' }
          : row,
      ),
    );
    expect(MAC_SHELL_TAB_RUNTIME_ENSURE_CHIPS.run(terminalOverrideTable, ensureInput).connectionPlane).toBe('terminal');

    const restoreWsInput = { action: 'restore' as const, hasStorage: true, hasSavedProfile: false };
    expect(MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS.run(MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE, restoreWsInput)).toEqual({
      routeAction: 'reject-missing-profile',
      statusMessage: '还没有已保存的共享工作台。',
    });
    const swappedWsTable: readonly MacShellSharedWorkspaceRouteRow[] = Object.freeze(
      MAC_SHELL_SHARED_WORKSPACE_ROUTE_TABLE.map((row): MacShellSharedWorkspaceRouteRow =>
        row.routeAction === 'reject-missing-profile'
          ? { ...row, statusMessage: '自定义空配置提示' }
          : row,
      ),
    );
    expect(MAC_SHELL_SHARED_WORKSPACE_ROUTE_CHIPS.run(swappedWsTable, restoreWsInput).statusMessage).toBe('自定义空配置提示');
  });
});
