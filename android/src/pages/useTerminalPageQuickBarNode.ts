// @policy-table
import { useMemo } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { resolveTerminalQuickBarCapabilityProjection } from './terminal-page-status-helpers';
import type { RemoteWindowInputContext } from '../lib/plugin-remote-window/remote-window-contract';
import type { TerminalPageProps } from './terminal-page-types';
import type { Session } from '../lib/types';

type TerminalQuickBarProps = Parameters<NonNullable<TerminalPageProps['renderQuickBar']>>[0];

export interface UseTerminalPageQuickBarNodeParams {
  renderQuickBar?: TerminalPageProps['renderQuickBar'];
  terminalActionSessionBackend?: Session['terminalBackend'];
  terminalActionSessionId: string | null;
  remoteWindowInputContext: RemoteWindowInputContext | null;
  handleQuickBarRemoteKeyboardInput: TerminalQuickBarProps['onSendRemoteKeyboardInput'];
  handleRemoteClipboard?: TerminalQuickBarProps['onRemoteClipboard'];
  quickActions: TerminalQuickBarProps['quickActions'];
  shortcutActions: TerminalQuickBarProps['shortcutActions'];
  remoteWindowShortcutActions: TerminalQuickBarProps['remoteWindowShortcutActions'];
  handleQuickBarMeasuredHeightChange: TerminalQuickBarProps['onMeasuredHeightChange'];
  handleQuickBarSendSequence: TerminalQuickBarProps['onSendSequence'];
  handleQuickBarImagePaste: TerminalQuickBarProps['onImagePaste'];
  handleQuickBarFileAttach: TerminalQuickBarProps['onFileAttach'];
  terminalImeActive: boolean;
  effectiveKeyboardLiftPx: number;
  quickBarShellKeyboardLiftPx: number;
  handleToggleKeyboard: TerminalQuickBarProps['onToggleKeyboard'];
  onQuickActionsChange?: TerminalQuickBarProps['onQuickActionsChange'];
  onShortcutActionsChange?: TerminalQuickBarProps['onShortcutActionsChange'];
  onRemoteWindowShortcutActionsChange?: TerminalQuickBarProps['onRemoteWindowShortcutActionsChange'];
  activeDraft: string;
  handleQuickBarSessionDraftChange: TerminalQuickBarProps['onSessionDraftChange'];
  handleQuickBarSessionDraftSend: TerminalQuickBarProps['onSessionDraftSend'];
  handleQuickBarOpenScheduleComposer: TerminalQuickBarProps['onOpenScheduleComposer'];
  splitAvailable: boolean;
  splitVisible: boolean;
  shellMode: TerminalQuickBarProps['shellMode'];
  cornerDocked?: boolean;
  quickBarCollapsed: boolean;
  setQuickBarCollapsed: Dispatch<SetStateAction<boolean>>;
  currentSplitCount: number;
  splitCountOptions: number[];
  handleSetSplitCount: (count: number) => void;
  toggleSplitLayout: () => void;
  cycleSecondaryPane: () => void;
  handleQuickBarEditorDomFocusChange: TerminalQuickBarProps['onEditorDomFocusChange'];
  handleQuickBarOpenFileTransfer: TerminalQuickBarProps['onOpenFileTransfer'];
  onOpenAttachment: () => void;
  handleQuickBarToggleDebugOverlay: TerminalQuickBarProps['onToggleDebugOverlay'];
  copyModeActive: boolean;
  handleQuickBarToggleCopyMode: TerminalQuickBarProps['onToggleCopyMode'];
  keyboardInset: number;
  terminalStageBottomPx: number;
  visualViewportDebugWidth: number;
  visualViewportDebugHeight: number;
  shellHeight: number;
  keyboardViewportAlreadyResized: boolean;
  handleQuickBarToggleAbsoluteLineNumbers: TerminalQuickBarProps['onToggleAbsoluteLineNumbers'];
  handleQuickBarRequestRemoteScreenshot: TerminalQuickBarProps['onRequestRemoteScreenshot'];
  debugOverlayVisible: boolean;
  absoluteLineNumbersVisible: boolean;
  remoteScreenshotStatus: TerminalQuickBarProps['remoteScreenshotStatus'];
  virtualMicSupported: boolean;
  virtualMicActive: boolean;
  virtualMicPending: boolean;
  virtualMicPttActive: boolean;
  onToggleVirtualMic?: TerminalQuickBarProps['onToggleVirtualMic'];
  onStartVirtualMicPtt?: TerminalQuickBarProps['onStartVirtualMicPtt'];
  onStopVirtualMicPtt?: TerminalQuickBarProps['onStopVirtualMicPtt'];
  shortcutSmartSort?: boolean;
  shortcutFrequencyMap?: Record<string, number>;
  onShortcutUse?: (actionId: string) => void;
}

export function useTerminalPageQuickBarNode(
  params: UseTerminalPageQuickBarNodeParams,
): ReactNode {
  const {
    renderQuickBar,
    terminalActionSessionBackend,
    terminalActionSessionId,
    remoteWindowInputContext,
    handleQuickBarRemoteKeyboardInput,
    handleRemoteClipboard,
    quickActions,
    shortcutActions,
    remoteWindowShortcutActions,
    handleQuickBarMeasuredHeightChange,
    handleQuickBarSendSequence,
    handleQuickBarImagePaste,
    handleQuickBarFileAttach,
    terminalImeActive,
    effectiveKeyboardLiftPx,
    quickBarShellKeyboardLiftPx,
    handleToggleKeyboard,
    onQuickActionsChange,
    onShortcutActionsChange,
    onRemoteWindowShortcutActionsChange,
    activeDraft,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
    handleQuickBarOpenScheduleComposer,
    splitAvailable,
    splitVisible,
    shellMode,
    cornerDocked = false,
    quickBarCollapsed,
    setQuickBarCollapsed,
    currentSplitCount,
    splitCountOptions,
    handleSetSplitCount,
    toggleSplitLayout,
    cycleSecondaryPane,
    handleQuickBarEditorDomFocusChange,
    handleQuickBarOpenFileTransfer,
    onOpenAttachment,
    handleQuickBarToggleDebugOverlay,
    copyModeActive,
    handleQuickBarToggleCopyMode,
    keyboardInset,
    terminalStageBottomPx,
    visualViewportDebugWidth,
    visualViewportDebugHeight,
    shellHeight,
    keyboardViewportAlreadyResized,
    handleQuickBarToggleAbsoluteLineNumbers,
    handleQuickBarRequestRemoteScreenshot,
    debugOverlayVisible,
    absoluteLineNumbersVisible,
    remoteScreenshotStatus,
    virtualMicSupported,
    virtualMicActive,
    virtualMicPending,
    virtualMicPttActive,
    onToggleVirtualMic,
    onStartVirtualMicPtt,
    onStopVirtualMicPtt,
    shortcutSmartSort,
    shortcutFrequencyMap,
    onShortcutUse,
  } = params;

  return useMemo(() => {
return (!renderQuickBar) ? (() => {
      return null;
    })() : (() => {
const quickBarCapabilityProjection = resolveTerminalQuickBarCapabilityProjection(
      terminalActionSessionBackend,
      Boolean(remoteWindowInputContext),
    );
return renderQuickBar({
      remoteWindowMode: Boolean(remoteWindowInputContext),
      cornerDocked,
      onSendRemoteKeyboardInput: handleQuickBarRemoteKeyboardInput,
      onRemoteClipboard: handleRemoteClipboard,
      activeSessionId: terminalActionSessionId,
      quickActions,
      shortcutActions,
      remoteWindowShortcutActions,
      onMeasuredHeightChange: cornerDocked ? () => {} : handleQuickBarMeasuredHeightChange,
      onSendSequence: handleQuickBarSendSequence,
      onImagePaste: handleQuickBarImagePaste,
      onFileAttach: handleQuickBarFileAttach,
      fileTransferSupported: quickBarCapabilityProjection.fileTransferSupported,
      imagePasteSupported: quickBarCapabilityProjection.imagePasteSupported,
      remoteScreenshotSupported: quickBarCapabilityProjection.remoteScreenshotSupported,
      keyboardVisible: terminalImeActive && effectiveKeyboardLiftPx > 0,
      keyboardInsetPx: quickBarShellKeyboardLiftPx,
      onToggleKeyboard: handleToggleKeyboard,
      onQuickActionsChange,
      onShortcutActionsChange,
      onRemoteWindowShortcutActionsChange,
      sessionDraft: activeDraft,
      onSessionDraftChange: handleQuickBarSessionDraftChange,
      onSessionDraftSend: handleQuickBarSessionDraftSend,
      onOpenScheduleComposer: handleQuickBarOpenScheduleComposer,
      splitAvailable,
      splitVisible,
      shellMode: cornerDocked ? 'inline' : shellMode,
      shortcutsOnly: cornerDocked,
      collapseAvailable: !cornerDocked,
      collapsed: cornerDocked ? false : quickBarCollapsed,
      onCollapsedChange: setQuickBarCollapsed,
      currentSplitCount,
      splitCountOptions,
      onSetSplitCount: handleSetSplitCount,
      onToggleSplitLayout: toggleSplitLayout,
      onCycleSplitPane: cycleSecondaryPane,
      onEditorDomFocusChange: handleQuickBarEditorDomFocusChange,
      onOpenFileTransfer: handleQuickBarOpenFileTransfer,
      onOpenAttachment,
      onToggleDebugOverlay: handleQuickBarToggleDebugOverlay,
      copyModeActive,
      onToggleCopyMode: handleQuickBarToggleCopyMode,
      copyDebugLabel: `IME KB:${keyboardInset} L:${effectiveKeyboardLiftPx} ST:${terminalStageBottomPx} VV:${visualViewportDebugWidth}x${visualViewportDebugHeight} SH:${shellHeight} R:${keyboardViewportAlreadyResized ? 'Y' : 'N'}`,
      onToggleAbsoluteLineNumbers: handleQuickBarToggleAbsoluteLineNumbers,
      onRequestRemoteScreenshot: handleQuickBarRequestRemoteScreenshot,
      debugOverlayVisible,
      absoluteLineNumbersVisible,
      remoteScreenshotStatus,
      virtualMicSupported,
      virtualMicActive,
      virtualMicPending,
      virtualMicPttActive,
      onToggleVirtualMic,
      onStartVirtualMicPtt,
      onStopVirtualMicPtt,
      remoteWindowInputActive: Boolean(remoteWindowInputContext),
      shortcutSmartSort,
      shortcutFrequencyMap,
      onShortcutUse,
    });
})();
}, [
    absoluteLineNumbersVisible,
    activeDraft,
    copyModeActive,
    currentSplitCount,
    cycleSecondaryPane,
    debugOverlayVisible,
    effectiveKeyboardLiftPx,
    handleQuickBarEditorDomFocusChange,
    handleQuickBarFileAttach,
    handleQuickBarImagePaste,
    handleQuickBarMeasuredHeightChange,
    handleQuickBarOpenFileTransfer,
    handleQuickBarOpenScheduleComposer,
    handleQuickBarRemoteKeyboardInput,
    handleRemoteClipboard,
    handleQuickBarRequestRemoteScreenshot,
    handleQuickBarSendSequence,
    handleQuickBarSessionDraftChange,
    handleQuickBarSessionDraftSend,
    handleQuickBarToggleAbsoluteLineNumbers,
    handleQuickBarToggleCopyMode,
    handleQuickBarToggleDebugOverlay,
    handleSetSplitCount,
    handleToggleKeyboard,
    keyboardInset,
    keyboardViewportAlreadyResized,
    onOpenAttachment,
    onQuickActionsChange,
    onRemoteWindowShortcutActionsChange,
    onShortcutActionsChange,
    onShortcutUse,
    onStartVirtualMicPtt,
    onStopVirtualMicPtt,
    onToggleVirtualMic,
    quickActions,
    quickBarCollapsed,
    quickBarShellKeyboardLiftPx,
    remoteScreenshotStatus,
    remoteWindowInputContext,
    remoteWindowShortcutActions,
    renderQuickBar,
    setQuickBarCollapsed,
    shellHeight,
    shellMode,
    cornerDocked,
    shortcutActions,
    shortcutFrequencyMap,
    shortcutSmartSort,
    splitAvailable,
    splitCountOptions,
    splitVisible,
    terminalActionSessionBackend,
    terminalActionSessionId,
    terminalImeActive,
    terminalStageBottomPx,
    toggleSplitLayout,
    virtualMicActive,
    virtualMicPending,
    virtualMicPttActive,
    virtualMicSupported,
    visualViewportDebugHeight,
    visualViewportDebugWidth,
  ]);
}
