import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from 'react';
import { useSession } from '../contexts/SessionContext';
import { useZtermVerificationIntent } from '../hooks/useZtermVerificationIntent';
import type { ResolveFileBrowserSessionPort } from '../lib/plugin-file-browser/file-browser-contract';
import type { RemoteWindowInputContext } from '../lib/plugin-remote-window/remote-window-contract';
import type { TerminalPageProps } from './terminal-page-types';

export interface UseTerminalFileAndResourceDomainOptions {
  terminalActionSessionId: string | null;
  resolveFileBrowserSessionPort?: ResolveFileBrowserSessionPort;
  remoteWindowInputContextRef: MutableRefObject<RemoteWindowInputContext | null>;
  onImagePaste?: TerminalPageProps['onImagePaste'];
  onFileAttach?: TerminalPageProps['onFileAttach'];
}

export function useTerminalFileAndResourceDomain({
  terminalActionSessionId,
  resolveFileBrowserSessionPort,
  remoteWindowInputContextRef,
  onImagePaste,
  onFileAttach,
}: UseTerminalFileAndResourceDomainOptions) {
  const [attachmentDrawerOpen, setAttachmentDrawerOpen] = useState(false);
  const [fileTransferOpen, setFileTransferOpen] = useState(false);
  const [resourceInitialTab, setResourceInitialTab] = useState<'files' | 'web' | 'stream'>('files');
  const [fileTransferMode, setFileTransferMode] = useState<'browser' | 'sync'>('browser');
  const [fileTransferRemoteCwd, setFileTransferRemoteCwd] = useState('');
  const [resourceWebUrl, setResourceWebUrl] = useState('');

  const {
    getPendingAttachmentCount,
    getPendingAttachments,
    queryAttachmentHistory,
    fetchAttachmentAsset,
  } = useSession();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOpenAttachmentDrawer = () => setAttachmentDrawerOpen(true);
    window.addEventListener('zterm:open-attachment-drawer', onOpenAttachmentDrawer);
    return () => {
      window.removeEventListener('zterm:open-attachment-drawer', onOpenAttachmentDrawer);
    };
  }, []);

  const fileBrowserSessionPort = useMemo(() => (
    terminalActionSessionId && resolveFileBrowserSessionPort
      ? resolveFileBrowserSessionPort(terminalActionSessionId)
      : null
  ), [terminalActionSessionId, resolveFileBrowserSessionPort]);

  const handleQuickBarImagePaste = useCallback((
    sessionId: string,
    file: File,
    pasteOptions?: { clipboardOnly?: boolean },
  ) => {
    const context = remoteWindowInputContextRef.current;
    const pasteTarget = context?.streamId && context.targetId
      ? {
          kind: 'remote-window' as const,
          streamId: context.streamId,
          targetId: context.targetId,
          pasteShortcut: context.pasteShortcut ?? ('cmd+v' as const),
        }
      : undefined;
    if (pasteOptions?.clipboardOnly) {
      return onImagePaste?.(sessionId, file, {
        clipboardOnly: true,
        ...(pasteTarget ? { pasteTarget } : {}),
      });
    }
    if (pasteTarget) {
      return onImagePaste?.(sessionId, file, { pasteTarget });
    }
    return onImagePaste?.(sessionId, file);
  }, [onImagePaste, remoteWindowInputContextRef]);

  const handleQuickBarFileAttach = useCallback((
    sessionId: string,
    file: File,
    options?: { pasteTarget?: { kind: 'remote-window'; streamId: string; targetId: string } | { kind: 'downloads-reveal' } },
  ) => {
    if (options?.pasteTarget) {
      return onFileAttach?.(sessionId, file, { pasteTarget: options.pasteTarget });
    }
    const context = remoteWindowInputContextRef.current;
    if (context?.streamId && context.targetId) {
      return onFileAttach?.(sessionId, file, {
        pasteTarget: {
          kind: 'remote-window',
          streamId: context.streamId,
          targetId: context.targetId,
        },
      });
    }
    return onFileAttach?.(sessionId, file);
  }, [onFileAttach, remoteWindowInputContextRef]);

  const handleQuickBarOpenFileTransfer = useCallback((mode: 'browser' | 'sync' = 'browser', remoteCwd = '') => {
    setResourceInitialTab('files');
    setFileTransferMode(mode);
    setFileTransferRemoteCwd(remoteCwd);
    setFileTransferOpen(true);
  }, []);

  const handleVerificationIntent = useCallback((target: { remotePath: string }) => {
    handleQuickBarOpenFileTransfer('browser', target.remotePath || '/tmp');
  }, [handleQuickBarOpenFileTransfer]);
  useZtermVerificationIntent(handleVerificationIntent);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: 'browser' | 'sync'; remoteCwd?: string }>).detail;
      if (!detail) return;
      handleQuickBarOpenFileTransfer(detail.mode ?? 'browser', detail.remoteCwd ?? '');
    };
    window.addEventListener('zterm:open-file-transfer', handler);
    return () => window.removeEventListener('zterm:open-file-transfer', handler);
  }, [handleQuickBarOpenFileTransfer]);

  const handleOpenResourceDrawer = useCallback((tab: 'web' | 'stream') => {
    setResourceInitialTab(tab);
    setFileTransferOpen(true);
  }, []);

  return {
    attachmentDrawerOpen,
    setAttachmentDrawerOpen,
    fileTransferOpen,
    setFileTransferOpen,
    resourceInitialTab,
    fileTransferMode,
    fileTransferRemoteCwd,
    resourceWebUrl,
    setResourceWebUrl,
    fileBrowserSessionPort,
    getPendingAttachmentCount,
    getPendingAttachments,
    queryAttachmentHistory,
    fetchAttachmentAsset,
    handleQuickBarImagePaste,
    handleQuickBarFileAttach,
    handleQuickBarOpenFileTransfer,
    handleOpenResourceDrawer,
  };
}
