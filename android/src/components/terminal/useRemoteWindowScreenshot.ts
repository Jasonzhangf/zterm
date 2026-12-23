// @policy-table
import { useCallback, useMemo, useState } from 'react';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

export interface RemoteWindowScreenshotSaveResult {
  fileName: string;
  savedPath: string;
  dataUrl?: string;
}

export type RemoteWindowScreenshotStatus =
  | { phase: 'idle' }
  | { phase: 'capturing' }
  | { phase: 'saved'; fileName: string; savedPath: string }
  | { phase: 'failed'; message: string };

export type RemoteWindowScreenshotFeedbackTone = 'progress' | 'success' | 'error';

export interface RemoteWindowScreenshotFeedback {
  phase: 'capturing' | 'saved' | 'failed';
  title: string;
  detail: string;
  tone: RemoteWindowScreenshotFeedbackTone;
}

export interface UseRemoteWindowScreenshotOptions {
  activeSessionId: string | null | undefined;
  requestScreenshot?: (
    sessionId: string,
    target: RemoteWindowStreamTargetManifest,
    options?: { persist?: boolean },
  ) => Promise<RemoteWindowScreenshotSaveResult>;
}

export interface UseRemoteWindowScreenshotResult {
  status: RemoteWindowScreenshotStatus;
  busy: boolean;
  feedback: RemoteWindowScreenshotFeedback | null;
  capture: (target: RemoteWindowStreamTargetManifest) => Promise<void>;
  reset: () => void;
}

type ScreenshotFeedbackTable = {
  readonly [K in RemoteWindowScreenshotStatus['phase']]: (
    status: Extract<RemoteWindowScreenshotStatus, { phase: K }>,
  ) => RemoteWindowScreenshotFeedback | null;
};

const RAW_REMOTE_WINDOW_SCREENSHOT_FEEDBACK_TABLE: ScreenshotFeedbackTable = {
  idle: () => null,
  capturing: () => ({
    phase: 'capturing',
    title: '远程原始截屏中',
    detail: '正在从目标窗口获取 PNG',
    tone: 'progress',
  }),
  saved: (status) => ({
    phase: 'saved',
    title: '原始截图已保存',
    detail: status.fileName,
    tone: 'success',
  }),
  failed: (status) => ({
    phase: 'failed',
    title: '截屏失败',
    detail: status.message,
    tone: 'error',
  }),
};

export const REMOTE_WINDOW_SCREENSHOT_FEEDBACK_TABLE: ScreenshotFeedbackTable = Object.freeze(
  RAW_REMOTE_WINDOW_SCREENSHOT_FEEDBACK_TABLE,
);

export function useRemoteWindowScreenshot({
  activeSessionId,
  requestScreenshot,
}: UseRemoteWindowScreenshotOptions): UseRemoteWindowScreenshotResult {
  const [status, setStatus] = useState<RemoteWindowScreenshotStatus>({ phase: 'idle' });

  const reset = useCallback(() => {
    setStatus({ phase: 'idle' });
  }, []);

  const capture = useCallback(async (target: RemoteWindowStreamTargetManifest) => {
const sessionId = activeSessionId?.trim() || '';
return (!sessionId || !requestScreenshot) ? (() => {
      setStatus({ phase: 'failed', message: '当前没有可用的截图通道' });
      return;
    })() : (async () => {
setStatus({ phase: 'capturing' });
try {
      const result = await requestScreenshot(sessionId, target, { persist: true });
      setStatus({ phase: 'saved', fileName: result.fileName, savedPath: result.savedPath });
    } catch (error) {
      setStatus({ phase: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
})();
}, [activeSessionId, requestScreenshot]);

  const feedback = useMemo<RemoteWindowScreenshotFeedback | null>(() => {
    const project = REMOTE_WINDOW_SCREENSHOT_FEEDBACK_TABLE[status.phase] as (
      candidate: RemoteWindowScreenshotStatus,
    ) => RemoteWindowScreenshotFeedback | null;
    return project(status);
  }, [status]);

  return {
    status,
    busy: status.phase === 'capturing',
    feedback,
    capture,
    reset,
  };
}
