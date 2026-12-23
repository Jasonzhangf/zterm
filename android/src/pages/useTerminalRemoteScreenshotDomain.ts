// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import { Directory, Filesystem } from '@capacitor/filesystem';
import {
  createRemoteScreenshotPreviewRuntime,
  persistRemoteScreenshotCaptureRuntime,
  resolveRemoteScreenshotQuickBarStatus,
  type RemoteScreenshotPreviewState,
} from '../lib/remote-screenshot-preview-runtime';
import type {
  RemoteScreenshotCapture,
  RemoteScreenshotRequestPayload,
  RemoteScreenshotStatusPayload,
  RemoteWindowStreamTargetManifest,
} from '../lib/types';

export interface TerminalDialogPayload {
  tone: 'info' | 'success' | 'warning' | 'error';
  title: string;
  message: string;
  detail?: string;
}

export interface UseTerminalRemoteScreenshotDomainOptions {
  terminalActionSessionId: string | null;
  onRequestRemoteScreenshot?: (
    sessionId: string,
    onProgress?: (progress: RemoteScreenshotStatusPayload) => void,
    request?: Omit<RemoteScreenshotRequestPayload, 'requestId'>,
  ) => Promise<RemoteScreenshotCapture>;
  showDialog: (dialog: TerminalDialogPayload) => void;
}

export async function requestAndSaveRemoteWindowScreenshot(
  onRequestRemoteScreenshot: UseTerminalRemoteScreenshotDomainOptions['onRequestRemoteScreenshot'],
  sessionId: string,
  target: RemoteWindowStreamTargetManifest,
  options?: { persist?: boolean },
) {
return (!onRequestRemoteScreenshot) ? (() => {
        throw new Error('当前没有可用的截图通道');
      })() : (async () => {
const capture = await onRequestRemoteScreenshot(sessionId, undefined, {
        target: {
          kind: 'remote-window',
          target,
        },
      });
return (options?.persist === false) ? (() => {
        return {
          fileName: capture.fileName,
          savedPath: '',
          dataUrl: `data:${capture.mimeType || 'image/png'};base64,${capture.dataBase64}`,
        };
      })() : (async () => {
const savedPath = await persistRemoteScreenshotCaptureRuntime({
        fileName: capture.fileName,
        dataBase64: capture.dataBase64,
        directory: Directory.ExternalStorage,
        mkdir: Filesystem.mkdir,
        writeFile: Filesystem.writeFile,
      });
return {
        fileName: capture.fileName,
        savedPath,
        dataUrl: `data:${capture.mimeType || 'image/png'};base64,${capture.dataBase64}`,
      };
})();
})();
}

export function useTerminalRemoteScreenshotDomain({
  terminalActionSessionId,
  onRequestRemoteScreenshot,
  showDialog,
}: UseTerminalRemoteScreenshotDomainOptions) {
  const [remoteScreenshotPreview, setRemoteScreenshotPreview] =
    useState<RemoteScreenshotPreviewState | null>(null);
  const remoteScreenshotPreviewRuntimeRef = useRef(
    createRemoteScreenshotPreviewRuntime(),
  );

  const closeRemoteScreenshotPreview = useCallback(() => {
    setRemoteScreenshotPreview(
      remoteScreenshotPreviewRuntimeRef.current.closePreview(),
    );
  }, []);

  useEffect(
    () => () => {
      remoteScreenshotPreviewRuntimeRef.current.dispose();
    },
    [],
  );

  const handleRequestRemoteScreenshot = useCallback(async () => {
const targetSessionId = terminalActionSessionId;
return (!targetSessionId || !onRequestRemoteScreenshot) ? (() => {
      showDialog({
        tone: 'warning',
        title: '无法截图',
        message: '当前没有可用的目标 session',
      });
      return;
    })() : (async () => {
const started = remoteScreenshotPreviewRuntimeRef.current.beginRequest();
const requestEpoch = started.requestEpoch;
setRemoteScreenshotPreview(started.state);
try {
      const capture = await onRequestRemoteScreenshot(
        targetSessionId,
        (progress) => {
          setRemoteScreenshotPreview((current) =>
            remoteScreenshotPreviewRuntimeRef.current.applyProgress(
              current,
              requestEpoch,
              progress,
            ),
          );
        },
      );

      for (let __policyOnce1 = (!remoteScreenshotPreviewRuntimeRef.current.isRequestCurrent(
          requestEpoch,
        )) ? 1 : 0; __policyOnce1-- > 0;) {
        return;
      }
      setRemoteScreenshotPreview((current) =>
        remoteScreenshotPreviewRuntimeRef.current.markTransferComplete(
          current,
          requestEpoch,
          capture,
        ),
      );
      setRemoteScreenshotPreview((current) =>
        remoteScreenshotPreviewRuntimeRef.current.completeCapture(
          current,
          requestEpoch,
          capture,
        ),
      );
    } catch (error) {
      for (let __policyOnce2 = (!remoteScreenshotPreviewRuntimeRef.current.isRequestCurrent(
          requestEpoch,
        )) ? 1 : 0; __policyOnce2-- > 0;) {
        return;
      }
      setRemoteScreenshotPreview((current) =>
        remoteScreenshotPreviewRuntimeRef.current.failCapture(
          current,
          requestEpoch,
          error,
        ),
      );
    }
})();
}, [onRequestRemoteScreenshot, showDialog, terminalActionSessionId]);

  const handleRequestRemoteWindowScreenshot = useCallback(
    async (
      sessionId: string,
      target: RemoteWindowStreamTargetManifest,
      options?: { persist?: boolean },
    ) => requestAndSaveRemoteWindowScreenshot(onRequestRemoteScreenshot, sessionId, target, options),
    [onRequestRemoteScreenshot],
  );

  const handleSaveRemoteScreenshot = useCallback(async () => {
return (!remoteScreenshotPreview?.previewDataUrl ||
      !remoteScreenshotPreview.rawDataBase64 ||
      remoteScreenshotPreview.phase !== 'preview-ready') ? (() => {
      return;
    })() : (async () => {
setRemoteScreenshotPreview((current) =>
      remoteScreenshotPreviewRuntimeRef.current.beginSave(current),
    );
try {
      const savedPath = await persistRemoteScreenshotCaptureRuntime({
        fileName: remoteScreenshotPreview.fileName,
        dataBase64: remoteScreenshotPreview.rawDataBase64!,
        directory: Directory.ExternalStorage,
        mkdir: Filesystem.mkdir,
        writeFile: Filesystem.writeFile,
      });
      closeRemoteScreenshotPreview();
      showDialog({
        tone: 'success',
        title: '截图已保存',
        message: `已保存到 ${savedPath}`,
      });
    } catch (error) {
      setRemoteScreenshotPreview((current) =>
        remoteScreenshotPreviewRuntimeRef.current.restorePreviewReady(current),
      );
      showDialog({
        tone: 'error',
        title: '保存失败',
        message: error instanceof Error ? error.message : '保存远程截图失败',
      });
    }
})();
}, [closeRemoteScreenshotPreview, remoteScreenshotPreview, showDialog]);

  const handleQuickBarRequestRemoteScreenshot = useCallback(() => {
    return handleRequestRemoteScreenshot();
  }, [handleRequestRemoteScreenshot]);

  const remoteScreenshotStatus = resolveRemoteScreenshotQuickBarStatus(
    remoteScreenshotPreview,
  );

  return {
    remoteScreenshotPreview,
    remoteScreenshotStatus,
    closeRemoteScreenshotPreview,
    handleRequestRemoteScreenshot,
    handleRequestRemoteWindowScreenshot,
    handleSaveRemoteScreenshot,
    handleQuickBarRequestRemoteScreenshot,
  };
}
