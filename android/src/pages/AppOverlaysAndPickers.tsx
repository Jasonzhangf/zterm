import type { ComponentProps } from 'react';
import { PermissionChecklistModal, type UsePermissionChecklistResult } from '@zterm/shared';
import { AmbientButton } from '../components/ambient';
import { TmuxSessionPickerSheet } from '../components/tmux/TmuxSessionPickerSheet';
import { ZtermDialog } from '../components/terminal/ZtermDialog';
import { AppUpdateModals } from './AppUpdateModals';
import type { AppUpdateManifest } from '../lib/app-update';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { BridgeTarget } from '../lib/session-picker';
import type { Host, QuickAction, TerminalShortcutAction } from '../lib/types';

export interface AppOverlaysAndPickersProps {
  screenOrientationLock: {
    showSwitchButton: boolean;
    pendingTarget: 'landscape' | 'portrait' | null;
    requestOrientationSwitch: () => void;
  };
  pickerMode: 'quick-tab' | 'edit-group' | 'new-connection' | null;
  bridgeSettings: BridgeSettings;
  openTabs: Array<{
    id: string;
    sessionName: string;
    customName?: string;
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
  }>;
  activeTabId: string | null;
  pickerTarget: BridgeTarget | null;
  pickerInitialSessions: string[];
  hosts: Host[];
  quickActions: QuickAction[];
  shortcutActions: TerminalShortcutAction[];
  onClosePicker: () => void;
  onSwitchOpenTab: (sessionId: string) => void;
  onRenameOpenTab: (sessionId: string, customName: string) => void;
  onCloseOpenTab: (sessionId: string) => void;
  onOpenTmuxSession: (target: BridgeTarget, sessionName: string) => void;
  onOpenMultipleTmuxSessions: (target: BridgeTarget, sessionNames: string[]) => void;
  onSelectCleanSession: (target: BridgeTarget) => void;
  onKillTmuxSession: (target: BridgeTarget, sessionName: string) => Promise<void>;
  onImportConnectionLink?: (input: string) => { ok: true; name: string } | { ok: false; error: string };
  onSaveGroupSelection: (target: BridgeTarget, sessionNames: string[]) => void;
  onRemoteSessionsRefreshed: (target: BridgeTarget, sessionNames: string[]) => void;
  availableManifest: AppUpdateManifest | null;
  updateError: string | null;
  updateInstalling: boolean;
  backgroundDownload: ComponentProps<typeof AppUpdateModals>['backgroundDownload'];
  readyUpdatePromptVisible: boolean;
  onStartBackgroundUpdate: (manifest: AppUpdateManifest) => void;
  onSkipCurrentVersion: (manifest: AppUpdateManifest) => void;
  onIgnoreUntilManualCheck: () => void;
  onDismissAvailableManifest: () => void;
  onInstallReadyUpdate: () => void;
  onDismissReadyUpdate: () => void;
  appDialog: {
    tone: 'info' | 'success' | 'warning' | 'error';
    title: string;
    message?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    showCancel?: boolean;
    onConfirm?: () => void;
  } | null;
  onDismissAppDialog: () => void;
  permissionChecklist: UsePermissionChecklistResult;
}

/**
 * Pure presentation container for App-level overlays: orientation switch button,
 * tmux session picker sheet, OTA update modals, global alert dialog, and permission checklist.
 */
export function AppOverlaysAndPickers({
  screenOrientationLock,
  pickerMode,
  bridgeSettings,
  openTabs,
  activeTabId,
  pickerTarget,
  pickerInitialSessions,
  hosts,
  quickActions,
  shortcutActions,
  onClosePicker,
  onSwitchOpenTab,
  onRenameOpenTab,
  onCloseOpenTab,
  onOpenTmuxSession,
  onOpenMultipleTmuxSessions,
  onSelectCleanSession,
  onKillTmuxSession,
  onImportConnectionLink,
  onSaveGroupSelection,
  onRemoteSessionsRefreshed,
  availableManifest,
  updateError,
  updateInstalling,
  backgroundDownload,
  readyUpdatePromptVisible,
  onStartBackgroundUpdate,
  onSkipCurrentVersion,
  onIgnoreUntilManualCheck,
  onDismissAvailableManifest,
  onInstallReadyUpdate,
  onDismissReadyUpdate,
  appDialog,
  onDismissAppDialog,
  permissionChecklist,
}: AppOverlaysAndPickersProps) {
  return (
    <>
      {screenOrientationLock.showSwitchButton &&
        screenOrientationLock.pendingTarget && (
          <AmbientButton
            type="button"
            data-testid="screen-orientation-switch-button"
            aria-label={`切换到${screenOrientationLock.pendingTarget === 'landscape' ? '横屏' : '竖屏'}`}
            onClick={() => {
              screenOrientationLock.requestOrientationSwitch();
            }}
            style={{
              position: 'fixed',
              right: 14,
              top: '50%',
              transform: 'translateY(-50%)',
              width: 40,
              height: 40,
              borderRadius: 20,
              border: 'none',
              backgroundColor: 'var(--zterm-settings-surface)',
              color: 'var(--zterm-settings-text)',
              fontSize: 18,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: 'var(--zterm-settings-shadow)',
              zIndex: 2147483000,
              cursor: 'pointer',
              padding: 0,
            }}
          >
            ↻
          </AmbientButton>
        )}

      <TmuxSessionPickerSheet
        mode={pickerMode === 'quick-tab' ? 'quick-tab' : pickerMode === 'edit-group' ? 'edit-group' : 'new-connection'}
        open={pickerMode !== null}
        servers={bridgeSettings.servers}
        bridgeSettings={bridgeSettings}
        openTabs={openTabs}
        activeTabId={activeTabId}
        initialTarget={pickerTarget}
        initialSelectedSessions={pickerInitialSessions}
        onClose={onClosePicker}
        onSwitchOpenTab={onSwitchOpenTab}
        onRenameOpenTab={onRenameOpenTab}
        onCloseOpenTab={onCloseOpenTab}
        onOpenTmuxSession={onOpenTmuxSession}
        onOpenMultipleTmuxSessions={onOpenMultipleTmuxSessions}
        onSelectCleanSession={onSelectCleanSession}
        onKillTmuxSession={onKillTmuxSession}
        shareableHosts={hosts}
        quickActions={quickActions}
        shortcutActions={shortcutActions}
        onImportConnectionLink={onImportConnectionLink}
        onSaveGroupSelection={(target, sessionNames) => {
          onSaveGroupSelection(target, sessionNames);
          onClosePicker();
        }}
        onRemoteSessionsRefreshed={onRemoteSessionsRefreshed}
      />

      <AppUpdateModals
        availableManifest={availableManifest}
        updateError={updateError}
        updateInstalling={updateInstalling}
        backgroundDownload={backgroundDownload}
        readyUpdatePromptVisible={readyUpdatePromptVisible}
        onStartBackgroundUpdate={onStartBackgroundUpdate}
        onSkipCurrentVersion={onSkipCurrentVersion}
        onIgnoreUntilManualCheck={onIgnoreUntilManualCheck}
        onDismissAvailableManifest={onDismissAvailableManifest}
        onInstallReadyUpdate={onInstallReadyUpdate}
        onDismissReadyUpdate={onDismissReadyUpdate}
      />

      <ZtermDialog
        open={Boolean(appDialog)}
        tone={appDialog?.tone || 'info'}
        title={appDialog?.title || ''}
        message={appDialog?.message}
        confirmLabel={appDialog?.confirmLabel || '知道了'}
        cancelLabel={appDialog?.cancelLabel || '取消'}
        showCancel={Boolean(appDialog?.showCancel)}
        onCancel={onDismissAppDialog}
        onConfirm={() => {
          const action = appDialog?.onConfirm;
          onDismissAppDialog();
          action?.();
        }}
      />

      <PermissionChecklistModal
        open={permissionChecklist.isOpen}
        platformLabel="Android"
        items={permissionChecklist.items}
        lostPermissionIds={permissionChecklist.lostPermissionIds}
        summary={permissionChecklist.summary}
        isChecking={permissionChecklist.isChecking}
        isActivatingAll={permissionChecklist.isActivatingAll}
        onRequestItem={(id) => {
          void permissionChecklist.requestPermission(id);
        }}
        onActivateAll={() => {
          void permissionChecklist.activateAllPending();
        }}
        onRefresh={() => {
          void permissionChecklist.refresh();
        }}
        onDismiss={permissionChecklist.dismiss}
        onComplete={permissionChecklist.close}
      />
    </>
  );
}
