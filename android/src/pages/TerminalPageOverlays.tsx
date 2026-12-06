import type { ComponentProps, ReactNode } from 'react';
import { AttachmentDrawer } from '../components/terminal/AttachmentDrawer';
import { RemoteScreenshotSheet } from '../components/terminal/RemoteScreenshotSheet';
import { ResourceBottomSheet } from '../components/terminal/ResourceBottomSheet';
import { SessionScheduleSheet } from '../components/terminal/SessionScheduleSheet';
import { TabManagerSheet } from '../components/terminal/TabManagerSheet';
import { ZtermDialog } from '../components/terminal/ZtermDialog';
import type { AttachmentEntry } from '../lib/session-attachment-store';
import type { ScheduleJobDraft, SessionScheduleState } from '../lib/types';
import type { ScheduleComposerTarget } from './terminal-page-types';

export interface TerminalPageOverlaysProps {
  tabManagerOpen: boolean;
  tabManagerSessions: ComponentProps<typeof TabManagerSheet>['sessions'];
  activeSessionId?: string;
  onCloseTabManager: () => void;
  onSwitchSession: (sessionId: string) => void;
  onRenameSession: (id: string, name: string) => void;
  onCloseSession: (id: string, source?: string) => void;
  onMoveSession: (id: string, toIndex: number) => void;
  onOpenQuickTabPickerFromTabManager: () => void;

  scheduleComposerTarget: ScheduleComposerTarget | null;
  scheduleOpen: boolean;
  frozenScheduleState: SessionScheduleState | null;
  keyboardInset: number;
  onCloseSchedule: () => void;
  onRequestScheduleList?: (sessionId: string) => void;
  onUpsertScheduleJob?: (sessionId: string, job: ScheduleJobDraft) => void;
  onDeleteScheduleJob?: (sessionId: string, jobId: string) => void;
  onToggleScheduleJob?: (sessionId: string, jobId: string, enabled: boolean) => void;
  onRunScheduleJobNow?: (sessionId: string, jobId: string) => void;

  resourceSheetAvailable: boolean;
  fileTransferOpen: boolean;
  resourceInitialTab: 'files' | 'web' | 'stream';
  resourceWebUrl: string;
  onResourceWebUrlChange: (url: string) => void;
  onCloseResourceSheet: () => void;
  renderResourceRemoteWindow: ComponentProps<typeof ResourceBottomSheet>['renderRemoteWindow'];
  renderResourceFileBrowser: (open: boolean) => ReactNode;

  attachmentDrawerOpen: boolean;
  headerTopInsetPx: number;
  getPendingAttachments: () => AttachmentEntry[];
  queryAttachmentHistory: () => void;
  fetchAttachmentAsset: (attachmentId: string, asset: 'preview' | 'original') => boolean;
  requestedAttachmentPreview: { attachmentId: string; nonce: number } | null;
  onCloseAttachmentDrawer: () => void;
  effectiveTerminalShellSkin: 'light' | 'blue' | 'black';

  remoteScreenshotPreview: ComponentProps<typeof RemoteScreenshotSheet>['state'];
  onSaveRemoteScreenshot: () => void;
  onDiscardRemoteScreenshot: () => void;

  drawerCloseDialog: {
    title: string;
    sessionName: string;
    busy: boolean;
  } | null;
  drawerCloseDialogBackendLabel: string;
  onCancelDrawerClose: () => void;
  onConfirmDrawerClose: () => void;

  terminalDialog: {
    tone?: ComponentProps<typeof ZtermDialog>['tone'];
    title: string;
    message?: string;
    detail?: string;
  } | null;
  onCloseTerminalDialog: () => void;
}

export function TerminalPageOverlays({
  tabManagerOpen,
  tabManagerSessions,
  activeSessionId,
  onCloseTabManager,
  onSwitchSession,
  onRenameSession,
  onCloseSession,
  onMoveSession,
  onOpenQuickTabPickerFromTabManager,
  scheduleComposerTarget,
  scheduleOpen,
  frozenScheduleState,
  keyboardInset,
  onCloseSchedule,
  onRequestScheduleList,
  onUpsertScheduleJob,
  onDeleteScheduleJob,
  onToggleScheduleJob,
  onRunScheduleJobNow,
  resourceSheetAvailable,
  fileTransferOpen,
  resourceInitialTab,
  resourceWebUrl,
  onResourceWebUrlChange,
  onCloseResourceSheet,
  renderResourceRemoteWindow,
  renderResourceFileBrowser,
  attachmentDrawerOpen,
  headerTopInsetPx,
  getPendingAttachments,
  queryAttachmentHistory,
  fetchAttachmentAsset,
  requestedAttachmentPreview,
  onCloseAttachmentDrawer,
  effectiveTerminalShellSkin,
  remoteScreenshotPreview,
  onSaveRemoteScreenshot,
  onDiscardRemoteScreenshot,
  drawerCloseDialog,
  drawerCloseDialogBackendLabel,
  onCancelDrawerClose,
  onConfirmDrawerClose,
  terminalDialog,
  onCloseTerminalDialog,
}: TerminalPageOverlaysProps) {
  return (
    <>
      <TabManagerSheet
        open={tabManagerOpen}
        sessions={tabManagerSessions}
        activeSessionId={activeSessionId}
        onClose={onCloseTabManager}
        onSwitchSession={onSwitchSession}
        onRenameSession={onRenameSession}
        onCloseSession={onCloseSession}
        onMoveSession={onMoveSession}
        onOpenQuickTabPicker={onOpenQuickTabPickerFromTabManager}
      />
      {scheduleComposerTarget ? (
        <SessionScheduleSheet
          open={scheduleOpen}
          sessionName={scheduleComposerTarget.sessionName}
          scheduleState={frozenScheduleState || { sessionName: scheduleComposerTarget.sessionName, jobs: [], loading: false }}
          composerSeedText={scheduleComposerTarget.seedText}
          composerSeedNonce={scheduleComposerTarget.nonce}
          keyboardInset={keyboardInset}
          onClose={onCloseSchedule}
          onRefresh={() => onRequestScheduleList?.(scheduleComposerTarget.sessionId)}
          onSave={(job) => onUpsertScheduleJob?.(scheduleComposerTarget.sessionId, job)}
          onDelete={(jobId) => onDeleteScheduleJob?.(scheduleComposerTarget.sessionId, jobId)}
          onToggle={(jobId, enabled) => onToggleScheduleJob?.(scheduleComposerTarget.sessionId, jobId, enabled)}
          onRunNow={(jobId) => onRunScheduleJobNow?.(scheduleComposerTarget.sessionId, jobId)}
        />
      ) : null}
      {resourceSheetAvailable ? (
        <ResourceBottomSheet
          open={fileTransferOpen}
          initialTab={resourceInitialTab}
          webUrl={resourceWebUrl}
          onWebUrlChange={onResourceWebUrlChange}
          onClose={onCloseResourceSheet}
          renderRemoteWindow={renderResourceRemoteWindow}
          renderFileBrowser={renderResourceFileBrowser}
        />
      ) : null}
      <AttachmentDrawer
        open={attachmentDrawerOpen}
        topInsetPx={headerTopInsetPx}
        bottomInsetPx={keyboardInset}
        getPendingAttachments={getPendingAttachments}
        queryAttachmentHistory={queryAttachmentHistory}
        fetchAttachmentAsset={fetchAttachmentAsset}
        requestedPreview={requestedAttachmentPreview}
        onClose={onCloseAttachmentDrawer}
        terminalShellSkin={effectiveTerminalShellSkin}
      />
      <RemoteScreenshotSheet
        state={remoteScreenshotPreview}
        onSave={onSaveRemoteScreenshot}
        onDiscard={onDiscardRemoteScreenshot}
      />
      <ZtermDialog
        open={Boolean(drawerCloseDialog)}
        tone="info"
        title={drawerCloseDialog ? `关闭 ${drawerCloseDialog.title}` : '关闭 session'}
        message={drawerCloseDialog
          ? `将先断开当前连接，再终止 ${drawerCloseDialogBackendLabel} session "${drawerCloseDialog.sessionName}"。`
          : ''}
        showCancel
        busy={Boolean(drawerCloseDialog?.busy)}
        confirmLabel="断开并关闭"
        cancelLabel="取消"
        onCancel={onCancelDrawerClose}
        onConfirm={onConfirmDrawerClose}
      />
      <ZtermDialog
        open={Boolean(terminalDialog)}
        tone={terminalDialog?.tone || 'error'}
        title={terminalDialog?.title || '操作失败'}
        message={terminalDialog?.message}
        detail={terminalDialog?.detail}
        confirmLabel="知道了"
        onConfirm={onCloseTerminalDialog}
      />
    </>
  );
}
