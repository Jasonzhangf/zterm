// @policy-table
import type { RemoteScreenshotCapture, RemoteScreenshotStatusPayload } from './types';
import {
  runRemoteScreenshotPreviewTransitionChip,
  type RemoteScreenshotFsmEvent,
} from './remote-screenshot-preview-chips';

export type RemoteScreenshotPreviewPhase =
  | 'request-sent'
  | 'capturing'
  | 'transferring'
  | 'transfer-complete'
  | 'preview-ready'
  | 'saving'
  | 'failed';

export interface RemoteScreenshotPreviewState {
  phase: RemoteScreenshotPreviewPhase;
  fileName: string;
  previewDataUrl?: string | null;
  rawDataBase64?: string | null;
  receivedChunks?: number;
  totalChunks?: number;
  totalBytes?: number;
  errorMessage?: string | null;
}

export type RemoteScreenshotQuickBarStatus =
  | 'idle'
  | 'capturing'
  | 'transferring'
  | 'preview-ready'
  | 'saving'
  | 'failed';

export interface RemoteScreenshotStepItem {
  readonly key: 'sent' | 'captured' | 'transferred' | 'displayed';
  readonly label: string;
  readonly status: 'done' | 'active' | 'pending' | 'error';
}

export interface RemoteScreenshotSheetView {
  title: string;
  detail: string;
  busy: boolean;
  steps: readonly RemoteScreenshotStepItem[];
}

interface RemoteScreenshotPreviewRuntimeOptions {
  now?: () => number;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

export const REMOTE_SCREENSHOT_QUICKBAR_STATUS_TABLE: Readonly<
  Record<RemoteScreenshotPreviewPhase, RemoteScreenshotQuickBarStatus>
> = {
  'request-sent': 'capturing',
  capturing: 'capturing',
  transferring: 'transferring',
  'transfer-complete': 'transferring',
  'preview-ready': 'preview-ready',
  saving: 'saving',
  failed: 'failed',
};

function formatScreenshotBytes(bytes?: number) {
const safe = Math.max(0, Math.floor(bytes || 0));
return (safe >= 1024 * 1024) ? (() => {
    return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  })() : (safe >= 1024) ? (() => {
    return `${(safe / 1024).toFixed(1)} KB`;
  })() : (() => {
return `${safe} B`;
})();
}

export const REMOTE_SCREENSHOT_SHEET_UI_TABLE: Readonly<
  Record<
    RemoteScreenshotPreviewPhase,
    {
      title: string;
      busy: boolean;
      formatDetail: (state: RemoteScreenshotPreviewState) => string;
      steps: readonly RemoteScreenshotStepItem[];
    }
  >
> = {
  'request-sent': {
    title: '截图请求已发送',
    busy: true,
    formatDetail: () => '等待远端开始处理截图请求…',
    steps: [
      { key: 'sent', label: '发送成功', status: 'active' },
      { key: 'captured', label: '截图成功', status: 'pending' },
      { key: 'transferred', label: '传送成功', status: 'pending' },
      { key: 'displayed', label: '显示', status: 'pending' },
    ],
  },
  capturing: {
    title: '远端正在截图',
    busy: true,
    formatDetail: () => '等待远端截屏完成…',
    steps: [
      { key: 'sent', label: '发送成功', status: 'done' },
      { key: 'captured', label: '截图成功', status: 'active' },
      { key: 'transferred', label: '传送成功', status: 'pending' },
      { key: 'displayed', label: '显示', status: 'pending' },
    ],
  },
  transferring: {
    title: '远端正在传图',
    busy: true,
    formatDetail: (state) => (
      state.totalChunks
        ? `已接收 ${Math.max(0, state.receivedChunks || 0)}/${state.totalChunks} 块 · ${formatScreenshotBytes(state.totalBytes)}`
        : '截图已完成，正在传输…'
    ),
    steps: [
      { key: 'sent', label: '发送成功', status: 'done' },
      { key: 'captured', label: '截图成功', status: 'done' },
      { key: 'transferred', label: '传送成功', status: 'active' },
      { key: 'displayed', label: '显示', status: 'pending' },
    ],
  },
  'transfer-complete': {
    title: '传图完成',
    busy: true,
    formatDetail: () => '截图数据已接收，正在准备预览…',
    steps: [
      { key: 'sent', label: '发送成功', status: 'done' },
      { key: 'captured', label: '截图成功', status: 'done' },
      { key: 'transferred', label: '传送成功', status: 'active' },
      { key: 'displayed', label: '显示', status: 'active' },
    ],
  },
  'preview-ready': {
    title: '截图预览',
    busy: false,
    formatDetail: (state) => `请确认是否保存：${state.fileName}`,
    steps: [
      { key: 'sent', label: '发送成功', status: 'done' },
      { key: 'captured', label: '截图成功', status: 'done' },
      { key: 'transferred', label: '传送成功', status: 'done' },
      { key: 'displayed', label: '显示', status: 'done' },
    ],
  },
  saving: {
    title: '正在保存截图',
    busy: true,
    formatDetail: (state) => `写入 Download/zterm/${state.fileName}`,
    steps: [
      { key: 'sent', label: '发送成功', status: 'done' },
      { key: 'captured', label: '截图成功', status: 'done' },
      { key: 'transferred', label: '传送成功', status: 'done' },
      { key: 'displayed', label: '显示', status: 'done' },
    ],
  },
  failed: {
    title: '截图失败',
    busy: false,
    formatDetail: (state) => state.errorMessage || '远端截图失败',
    steps: [
      { key: 'sent', label: '发送成功', status: 'done' },
      { key: 'captured', label: '截图成功', status: 'error' },
      { key: 'transferred', label: '传送成功', status: 'pending' },
      { key: 'displayed', label: '显示', status: 'pending' },
    ],
  },
};

export function projectRemoteScreenshotSheetView(
  state: RemoteScreenshotPreviewState,
): RemoteScreenshotSheetView {
  const row = REMOTE_SCREENSHOT_SHEET_UI_TABLE[state.phase];
  return {
    title: row.title,
    detail: row.formatDetail(state),
    busy: row.busy,
    steps: row.steps,
  };
}

export function buildRemoteScreenshotPreviewBlob(capture: RemoteScreenshotCapture) {
  const binary = capture.dataBytes
    ?? Uint8Array.from(atob(capture.dataBase64), (char) => char.charCodeAt(0));
  return new Blob([binary.buffer as ArrayBuffer], { type: capture.mimeType || 'image/png' });
}

export function resolveRemoteScreenshotQuickBarStatus(
  state: RemoteScreenshotPreviewState | null,
): RemoteScreenshotQuickBarStatus {
return (!state) ? (() => { return 'idle' as RemoteScreenshotQuickBarStatus; })() : (() => {
return REMOTE_SCREENSHOT_QUICKBAR_STATUS_TABLE[state.phase];
})();
}

function evalScreenshotTransition(
  current: RemoteScreenshotPreviewState | null,
  event: RemoteScreenshotFsmEvent,
  defaultFileName: string,
): RemoteScreenshotPreviewState | null {
  // The preview phase transition table and reducers live in the Rust workspace chip.
  return runRemoteScreenshotPreviewTransitionChip(current, event, defaultFileName);
}

export function createRemoteScreenshotPreviewRuntime(
  options: RemoteScreenshotPreviewRuntimeOptions = {},
) {
  const now = options.now ?? (() => Date.now());
  const createObjectUrl = options.createObjectUrl ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectUrl = options.revokeObjectUrl ?? ((url: string) => URL.revokeObjectURL(url));

  let requestEpoch = 0;
  let previewUrl: string | null = null;

  const revokePreviewUrl = () => {
return (!previewUrl) ? (() => {
      return;
    })() : (() => {
revokeObjectUrl(previewUrl);
previewUrl = null;
})();
};

  return {
    beginRequest() {
      requestEpoch += 1;
      revokePreviewUrl();
      return {
        requestEpoch,
        state: {
          phase: 'request-sent',
          fileName: `remote-screenshot-${now()}.png`,
          previewDataUrl: null,
          rawDataBase64: null,
        } satisfies RemoteScreenshotPreviewState,
      };
    },

    closePreview() {
      requestEpoch += 1;
      revokePreviewUrl();
      return null;
    },

    dispose() {
      revokePreviewUrl();
    },

    isRequestCurrent(epoch: number) {
      return requestEpoch === epoch;
    },

    applyProgress(
      current: RemoteScreenshotPreviewState | null,
      epoch: number,
      progress: RemoteScreenshotStatusPayload,
    ) {
return (requestEpoch !== epoch) ? (() => {
        return current;
      })() : (() => {
const defaultFileName = `remote-screenshot-${now()}.png`;
return evalScreenshotTransition(current, { type: 'PROGRESS', progress, defaultFileName }, defaultFileName);
})();
},

    completeCapture(
      current: RemoteScreenshotPreviewState | null,
      epoch: number,
      capture: RemoteScreenshotCapture,
    ) {
return (requestEpoch !== epoch) ? (() => {
        return current;
      })() : (() => {
revokePreviewUrl();
previewUrl = createObjectUrl(buildRemoteScreenshotPreviewBlob(capture));
return evalScreenshotTransition(
        current,
        { type: 'COMPLETE_CAPTURE', capture, previewUrl },
        capture.fileName,
      );
})();
},

    failCapture(
      current: RemoteScreenshotPreviewState | null,
      epoch: number,
      error: unknown,
    ) {
return (requestEpoch !== epoch) ? (() => {
        return current;
      })() : (() => {
const defaultFileName = `remote-screenshot-${now()}.png`;
return evalScreenshotTransition(
        current,
        {
          type: 'FAIL_CAPTURE',
          errorMessage: error instanceof Error ? error.message : '远程截图失败',
          defaultFileName,
        },
        defaultFileName,
      );
})();
},

    markTransferComplete(current: RemoteScreenshotPreviewState | null, epoch: number, capture: RemoteScreenshotCapture) {
return (requestEpoch !== epoch || !current) ? (() => {
        return current;
      })() : (() => {
return evalScreenshotTransition(current, { type: 'TRANSFER_COMPLETE', capture }, capture.fileName);
})();
},

    beginSave(current: RemoteScreenshotPreviewState | null) {
return (!current) ? (() => { return current; })() : (() => {
return evalScreenshotTransition(current, { type: 'BEGIN_SAVE' }, current.fileName);
})();
},

    restorePreviewReady(current: RemoteScreenshotPreviewState | null) {
return (!current) ? (() => { return current; })() : (() => {
return evalScreenshotTransition(current, { type: 'RESTORE_PREVIEW_READY' }, current.fileName);
})();
},
  };
}

export async function persistRemoteScreenshotCaptureRuntime<TDirectory>(options: {
  fileName: string;
  dataBase64: string;
  downloadDir?: string;
  directory: TDirectory;
  mkdir: (input: { path: string; directory: TDirectory; recursive: boolean }) => Promise<unknown>;
  writeFile: (input: { path: string; data: string; directory: TDirectory }) => Promise<unknown>;
}) {
  const downloadDir = options.downloadDir || '/storage/emulated/0/Download/zterm';
  try {
    await options.mkdir({
      path: downloadDir,
      directory: options.directory,
      recursive: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const alreadyExists = /exist/i.test(message) || /EEXIST/i.test(message);
    ((!alreadyExists) ? (() => {
      throw new Error(`创建截图保存目录失败: ${message}`);
    })() : undefined);
  }

  const savedPath = `${downloadDir}/${options.fileName}`;
  await options.writeFile({
    path: savedPath,
    data: options.dataBase64,
    directory: options.directory,
  });
  return savedPath;
}
