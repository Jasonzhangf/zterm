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

interface RemoteScreenshotPreviewTransitionOutput {
  matched: boolean;
  next: RemoteScreenshotPreviewState | null;
}

export function runRemoteScreenshotPreviewTransitionChip(
  state: RemoteScreenshotPreviewState | null,
  event: RemoteScreenshotFsmEvent,
  defaultFileName: string,
): RemoteScreenshotPreviewState | null {
  const out = evalNetworkWasm<
    { state: RemoteScreenshotPreviewState | null; event: RemoteScreenshotFsmEvent; defaultFileName: string },
    RemoteScreenshotPreviewTransitionOutput
  >('android_remote_window_screenshot_preview_transition', { state, event, defaultFileName });
  return out.matched ? out.next : state;
}
