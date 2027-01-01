// @policy-table
import { evalNetworkWasm } from '@zterm/shared';
import type {
  RemoteScreenshotCapture,
  RemoteScreenshotStatusPayload,
} from './types';
import type { RemoteScreenshotPreviewState } from './remote-screenshot-preview-runtime';

export type RemoteScreenshotFsmEvent =
  | { type: 'PROGRESS'; progress: RemoteScreenshotStatusPayload; defaultFileName: string }
  | { type: 'TRANSFER_COMPLETE'; capture: RemoteScreenshotCapture }
  | { type: 'COMPLETE_CAPTURE'; capture: RemoteScreenshotCapture; previewUrl: string }
  | { type: 'FAIL_CAPTURE'; errorMessage: string; defaultFileName: string }
  | { type: 'BEGIN_SAVE' }
  | { type: 'RESTORE_PREVIEW_READY' };


export const REMOTE_SCREENSHOT_PREVIEW_TRANSITION_TABLE = Object.freeze({
  eventPath: 'event.type',
  statePath: 'state.phase',
  defaults: {
    state: { phase: 'request-sent', fileName: { $get: 'defaultFileName' } },
  },
  rows: [
    {
      on: 'PROGRESS',
      effects: [
        {
          op: 'set',
          path: 'state',
          value: {
            phase: { $str: { $get: 'event.progress.phase' } },
            fileName: {
              $firstNonEmptyString: [
                { $get: 'event.progress.fileName' },
                { $get: 'state.fileName' },
                { $get: 'defaultFileName' },
              ],
            },
            previewDataUrl: {
              $if: [
                {
                  $and: [
                    { $ne: [{ $get: 'state.previewDataUrl' }, null] },
                    { $ne: [{ $get: 'state.previewDataUrl' }, ''] },
                  ],
                },
                { $get: 'state.previewDataUrl' },
                null,
              ],
            },
            rawDataBase64: {
              $if: [
                {
                  $and: [
                    { $ne: [{ $get: 'state.rawDataBase64' }, null] },
                    { $ne: [{ $get: 'state.rawDataBase64' }, ''] },
                  ],
                },
                { $get: 'state.rawDataBase64' },
                null,
              ],
            },
            receivedChunks: {
              $max: [
                0,
                {
                  $floor: {
                    $firstPositiveNumber: [
                      { $get: 'event.progress.receivedChunks' },
                      { $get: 'state.receivedChunks' },
                    ],
                  },
                },
              ],
            },
            totalChunks: {
              $max: [
                0,
                {
                  $floor: {
                    $firstPositiveNumber: [
                      { $get: 'event.progress.totalChunks' },
                      { $get: 'state.totalChunks' },
                    ],
                  },
                },
              ],
            },
            totalBytes: {
              $max: [
                0,
                {
                  $floor: {
                    $firstPositiveNumber: [
                      { $get: 'event.progress.totalBytes' },
                      { $get: 'state.totalBytes' },
                    ],
                  },
                },
              ],
            },
            errorMessage: null,
          },
        },
      ],
    },
    {
      on: 'TRANSFER_COMPLETE',
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'transfer-complete',
            fileName: { $str: { $get: 'event.capture.fileName' } },
            totalBytes: { $get: 'event.capture.totalBytes' },
          },
        },
      ],
    },
    {
      on: 'COMPLETE_CAPTURE',
      effects: [
        {
          op: 'set',
          path: 'state',
          value: {
            phase: 'preview-ready',
            fileName: { $str: { $get: 'event.capture.fileName' } },
            previewDataUrl: { $str: { $get: 'event.previewUrl' } },
            rawDataBase64: { $get: 'event.capture.dataBase64' },
            totalBytes: { $get: 'event.capture.totalBytes' },
            errorMessage: null,
          },
        },
      ],
    },
    {
      on: 'FAIL_CAPTURE',
      effects: [
        {
          op: 'set',
          path: 'state',
          omitNullKeys: ['receivedChunks', 'totalChunks', 'totalBytes'],
          value: {
            phase: 'failed',
            fileName: {
              $firstNonEmptyString: [{ $get: 'state.fileName' }, { $get: 'defaultFileName' }],
            },
            previewDataUrl: null,
            rawDataBase64: null,
            receivedChunks: { $get: 'state.receivedChunks' },
            totalChunks: { $get: 'state.totalChunks' },
            totalBytes: { $get: 'state.totalBytes' },
            errorMessage: { $str: { $get: 'event.errorMessage' } },
          },
        },
      ],
    },
    {
      on: 'BEGIN_SAVE',
      from: 'preview-ready',
      effects: [{ op: 'merge', path: 'state', value: { phase: 'saving' } }],
    },
    {
      on: 'RESTORE_PREVIEW_READY',
      from: 'saving',
      effects: [{ op: 'merge', path: 'state', value: { phase: 'preview-ready' } }],
    },
  ],
} as const);

export function runRemoteScreenshotPreviewTransitionChip(
  state: RemoteScreenshotPreviewState | null,
  event: RemoteScreenshotFsmEvent,
  defaultFileName: string,
): RemoteScreenshotPreviewState | null {
  const out = evalNetworkWasm<
    {
      table: typeof REMOTE_SCREENSHOT_PREVIEW_TRANSITION_TABLE;
      state: RemoteScreenshotPreviewState | null;
      event: RemoteScreenshotFsmEvent;
      defaultFileName: string;
    },
    { matched: boolean; next: RemoteScreenshotPreviewState | null }
  >('android_remote_window_screenshot_preview_transition', {
    table: REMOTE_SCREENSHOT_PREVIEW_TRANSITION_TABLE,
    state,
    event,
    defaultFileName,
  });
  const pick: Record<'true' | 'false', RemoteScreenshotPreviewState | null> = {
    true: out.next,
    false: state,
  };
  return pick[String(out.matched) as 'true' | 'false'];
}
