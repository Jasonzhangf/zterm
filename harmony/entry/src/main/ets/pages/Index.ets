import { webview } from '@kit.ArkWeb';
import { inputMethod } from '@kit.IMEKit';
import { connection } from '@kit.NetworkKit';
import { unifiedDataChannel, uniformTypeDescriptor } from '@kit.ArkData';
import { fileIo } from '@kit.CoreFileKit';
import { UIContext, window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { common } from '@kit.AbilityKit';
import { deviceInfo, pasteboard } from '@kit.BasicServicesKit';
import {
  CONNECTION_TASK_REQUIRED_KEY,
  backgroundConnectionTaskCoordinator,
} from '../policy/BackgroundConnectionTaskCoordinator';
import { SystemBarsBridge } from '../theme/SystemBarsBridge';
import { HarmonyWebOtaManager } from '../ota/HarmonyWebOtaManager';
import { HarmonyFileBridge } from '../files/HarmonyFileBridge';
import {
  HARMONY_CONTENT_TYPES,
  buildHarmonyDeviceProfile,
  classifyDropRecordKind,
  decideBackPressAction,
  decideHarmonyKeyboardShowAction,
  decidePageHideWebSuspendAction,
  decideRenderExitedRecoveryAction,
  inferDropMime,
  inferDropName,
  isImageFileName,
  resolveOrientationKey,
  routeLocalResourceRequest,
  type BackPressAction,
  type DropRecordKind,
  type HarmonyKeyboardShowAction,
  type LocalResourceRoute,
  type OrientationKey,
  type RenderExitedRecoveryAction,
} from '../policy/HarmonyFileAndShellPolicy';

// ArkWeb gives resource:// documents an opaque origin, so module scripts
// cannot load. Serve only the bundled Vite files under one local origin.
const APP_ORIGIN = 'http://zterm.localhost/';
// ArkWeb compares the canonical URL port. HTTP's default port is empty.
const LOCAL_APP_PERMISSION =
  '{"javascriptProxyPermission":{"urlPermissionList":[{"scheme":"http","host":"zterm.localhost","port":"","path":"/index.html"}]}}';
// Adapt the existing Web notification, after its owner has written the CSS
// palette. This is a production bridge, not a second theme or storage owner.
const SYSTEM_BARS_SCRIPT = `
if (location.origin === 'http://zterm.localhost' && window === window.top) {
  window.ZTermSystemBars = {
    setLight(light) {
      const style = getComputedStyle(document.documentElement);
      window.ZTermHarmonySystemBars.applyTheme(light,
        style.getPropertyValue('--zterm-settings-background').trim(),
        style.getPropertyValue('--zterm-settings-text').trim());
    },
    setImmersive(active) {
      if (window.ZTermHarmonySystemBars && window.ZTermHarmonySystemBars.setImmersive) {
        window.ZTermHarmonySystemBars.setImmersive(Boolean(active));
      }
    },
    setRemoteAndroidGestureCapture(active) {
      if (window.ZTermHarmonySystemBars && window.ZTermHarmonySystemBars.setRemoteAndroidGestureCapture) {
        window.ZTermHarmonySystemBars.setRemoteAndroidGestureCapture(Boolean(active));
      }
    }
  };
  const mediaSession = typeof navigator !== 'undefined' && navigator.mediaSession;
  if (mediaSession) {
    try {
      mediaSession.metadata = null;
      mediaSession.playbackState = 'none';
      ['play', 'pause', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack'].forEach((action) => {
        try {
          mediaSession.setActionHandler(action, null);
        } catch (_err) {
          // Ignore unsupported mediaSession actions.
        }
      });
    } catch (_err) {
      // Ignore read-only mediaSession implementations.
    }
  }
}
`;
const NATIVE_FOREGROUND_RESUME_SCRIPT =
  'window.ZTermNativeLifecycle && window.ZTermNativeLifecycle.notifyForegroundResume()';
const NATIVE_NETWORK_CHANGE_SCRIPT =
  'window.ZTermNativeLifecycle && window.ZTermNativeLifecycle.notifyNetworkChange && window.ZTermNativeLifecycle.notifyNetworkChange()';

interface StoredDropEntry {
  buffer: ArrayBuffer;
  mimeType: string;
  createdAt: number;
}

interface HarmonyDropPayloadItem {
  kind: string;
  text?: string;
  id?: string;
  url?: string;
  name?: string;
  mimeType?: string;
  size?: number;
}

const MAX_SUPERHUB_DROP_BYTES = 32 * 1024 * 1024;
const DROP_ENTRY_TTL_MS = 120_000;

class SuperHubDropBridge {
  private entries: Map<string, StoredDropEntry> = new Map();
  private seq: number = 0;
  private runJs: ((script: string) => void) | null = null;
  private pendingPayload: string = '';

  bind(runJs: (script: string) => void): void {
    this.runJs = runJs;
  }

  dispose(): void {
    this.runJs = null;
    this.entries.clear();
    this.pendingPayload = '';
  }

  release(id: string): void {
    if (typeof id === 'string' && id.length > 0) {
      this.entries.delete(id);
    }
  }

  consumePending(): string {
    const out = this.pendingPayload;
    this.pendingPayload = '';
    return out;
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - DROP_ENTRY_TTL_MS;
    const stale: string[] = [];
    this.entries.forEach((entry: StoredDropEntry, key: string) => {
      if (entry.createdAt < cutoff) {
        stale.push(key);
      }
    });
    for (let i = 0; i < stale.length; i++) {
      this.entries.delete(stale[i]);
    }
  }

  private storeUri(uri: string, preferredKind: 'image' | 'file'): HarmonyDropPayloadItem | null {
    if (!uri || uri.length === 0) {
      return null;
    }
    let fd: number = -1;
    try {
      const opened = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      fd = opened.fd;
      const stat = fileIo.statSync(fd);
      if (stat.size <= 0 || stat.size > MAX_SUPERHUB_DROP_BYTES) {
        return null;
      }
      const buffer = new ArrayBuffer(stat.size);
      fileIo.readSync(fd, buffer);
      this.seq += 1;
      const id = `drop-${this.seq}-${Date.now()}`;
      const defaultExt = preferredKind === 'image' ? 'image.png' : 'file.bin';
      const name = inferDropName(uri, `${id}-${defaultExt}`);
      const detectedImage = preferredKind === 'image' || isImageFileName(name);
      const kind = detectedImage ? 'image' : 'file';
      const mimeType = inferDropMime(name, detectedImage ? 'image/png' : 'application/octet-stream');
      this.pruneExpired();
      this.entries.set(id, { buffer, mimeType, createdAt: Date.now() });
      return {
        kind,
        id,
        url: `${APP_ORIGIN}__harmony_drop/${id}`,
        name,
        mimeType,
        size: stat.size,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.warn(0x0000, 'ZTerm', 'Cannot read SuperHub dropped file: %{public}s', message);
      return null;
    } finally {
      if (fd >= 0) {
        try {
          fileIo.closeSync(fd);
        } catch {
          // Ignore close errors after read.
        }
      }
    }
  }

  ingestCachedSystemShareJson(rawJson: string): void {
    if (!rawJson || rawJson.length === 0) {
      return;
    }
    try {
      const parsed = JSON.parse(rawJson) as Array<{
        kind?: string;
        text?: string;
        cachePath?: string;
        name?: string;
        mimeType?: string;
        size?: number;
      }>;
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return;
      }
      const items: HarmonyDropPayloadItem[] = [];
      for (let i = 0; i < parsed.length; i++) {
        const entry = parsed[i];
        if (entry.kind === 'text' && entry.text && entry.text.length > 0) {
          items.push({ kind: 'text', text: entry.text });
        } else if (entry.cachePath && entry.cachePath.length > 0) {
          const preferredKind: 'image' | 'file' = entry.kind === 'image' ? 'image' : 'file';
          const stored = this.storeUri(entry.cachePath, preferredKind);
          if (stored) {
            items.push({
              kind: stored.kind,
              id: stored.id,
              url: stored.url,
              name: entry.name && entry.name.length > 0 ? entry.name : stored.name,
              mimeType: entry.mimeType && entry.mimeType.length > 0 ? entry.mimeType : stored.mimeType,
              size: stored.size,
            });
          }
          try {
            fileIo.unlinkSync(entry.cachePath);
          } catch {
            // Ignore cache cleanup errors.
          }
        }
      }
      if (items.length === 0) {
        return;
      }
      const serialized = JSON.stringify(items);
      if (this.runJs) {
        this.pendingPayload = '';
        this.runJs(`window.ZTermHarmonyDrop && window.ZTermHarmonyDrop.onDrop(${JSON.stringify(serialized)})`);
      } else {
        this.pendingPayload = serialized;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.warn(0x0000, 'ZTerm', 'System share ingest failed: %{public}s', message);
    }
  }

  handleDrop(event: DragEvent): void {
    try {
      const unifiedData = event.getData();
      const records = unifiedData?.getRecords() ?? [];
      const items: HarmonyDropPayloadItem[] = [];
      for (let i = 0; i < records.length; i++) {
        const record = records[i];
        const kind: DropRecordKind = classifyDropRecordKind(record.getType(), {
          plainTextType: uniformTypeDescriptor.UniformDataType.PLAIN_TEXT,
          hyperlinkType: uniformTypeDescriptor.UniformDataType.HYPERLINK,
          imageType: uniformTypeDescriptor.UniformDataType.IMAGE,
          fileType: uniformTypeDescriptor.UniformDataType.FILE,
          fileUriType: uniformTypeDescriptor.UniformDataType.FILE_URI,
        });
        const handlers = new Map<DropRecordKind, () => void>([
          ['TEXT', (): void => {
            const textRecord = record as unifiedDataChannel.PlainText;
            if (textRecord.textContent && textRecord.textContent.length > 0) {
              items.push({ kind: 'text', text: textRecord.textContent });
            }
          }],
          ['HYPERLINK', (): void => {
            const linkRecord = record as unifiedDataChannel.Hyperlink;
            if (linkRecord.url && linkRecord.url.length > 0) {
              items.push({ kind: 'text', text: linkRecord.url });
            }
          }],
          ['IMAGE', (): void => {
            const imgRecord = record as unifiedDataChannel.Image;
            const stored = this.storeUri(imgRecord.imageUri || imgRecord.uri || '', 'image');
            if (stored) {
              items.push(stored);
            }
          }],
          ['FILE', (): void => {
            const fileRecord = record as unifiedDataChannel.File;
            const stored = this.storeUri(fileRecord.uri || '', 'file');
            if (stored) {
              items.push(stored);
            }
          }],
          ['IGNORE', (): void => {}],
        ]);
        handlers.get(kind)?.();
      }
      if (items.length === 0) {
        return;
      }
      event.setResult(DragResult.DRAG_SUCCESSFUL);
      const serialized = JSON.stringify(items);
      if (this.runJs) {
        this.pendingPayload = '';
        this.runJs(`window.ZTermHarmonyDrop && window.ZTermHarmonyDrop.onDrop(${JSON.stringify(serialized)})`);
      } else {
        this.pendingPayload = serialized;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.warn(0x0000, 'ZTerm', 'SuperHub drop handling failed: %{public}s', message);
    }
  }

  serveDropResource(path: string): WebResourceResponse {
    this.pruneExpired();
    const response = new WebResourceResponse();
    const id = path.slice('__harmony_drop/'.length);
    const entry = this.entries.get(id);
    if (!entry) {
      response.setResponseCode(404);
      response.setReasonMessage('Not Found');
      response.setResponseData('');
      return response;
    }
    response.setResponseCode(200);
    response.setReasonMessage('OK');
    response.setResponseMimeType(entry.mimeType);
    response.setResponseData(entry.buffer);
    return response;
  }
}

function localResource(
  url: string,
  superHubDrop?: SuperHubDropBridge,
  webOta?: HarmonyWebOtaManager,
): WebResourceResponse | null {
  const startsWithAppOrigin = url.startsWith(APP_ORIGIN);
  const path = startsWithAppOrigin ? url.slice(APP_ORIGIN.length).split(/[?#]/)[0] : '';
  const mime = HARMONY_CONTENT_TYPES[path.slice(path.lastIndexOf('.') + 1)];
  const route: LocalResourceRoute = routeLocalResourceRequest({
    startsWithAppOrigin,
    path,
    hasDropBridge: Boolean(superHubDrop),
    hasMime: Boolean(mime),
  });
  const handlers = new Map<LocalResourceRoute, () => WebResourceResponse | null>([
    ['PASS_THROUGH', (): WebResourceResponse | null => null],
    ['SERVE_DROP', (): WebResourceResponse | null => (superHubDrop as SuperHubDropBridge).serveDropResource(path)],
    ['NOT_FOUND', (): WebResourceResponse | null => {
      const response = new WebResourceResponse();
      response.setResponseCode(404);
      response.setReasonMessage('Not Found');
      response.setResponseData('');
      return response;
    }],
    ['SERVE_APP_ASSET', (): WebResourceResponse | null => {
      const otaResponse: WebResourceResponse | null = webOta ? webOta.tryServeAsset(path, mime) : null;
      if (otaResponse !== null) {
        return otaResponse;
      }
      const response = new WebResourceResponse();
      response.setResponseCode(200);
      response.setReasonMessage('OK');
      response.setResponseMimeType(mime);
      response.setResponseData($rawfile('web/' + path));
      return response;
    }],
  ]);
  return handlers.get(route)?.() ?? null;
}

// ArkWeb owns the focused editor, composition and keyboard avoidance. A tap
// on an already focused editor can arrive without another DOM focus event,
// and direct-IME / cross-thread focus notifications may arrive when ArkWeb
// has not bound an editable DOM node to IMF yet.
class KeyboardBridge {
  private runJs: ((script: string) => void) | null = null;
  private uiContext: UIContext | null = null;
  private nativeAttached: boolean = false;
  private listenersBound: boolean = false;
  private sessionGen: number = 0;
  private keyboardHeightPx: number = 0;
  private shadowText: string = '';
  private previewText: string = '';
  private previewRangeStart: number = 0;
  private previewRangeEnd: number = 0;
  private previewActive: boolean = false;
  private lastPreviewCommitText: string = '';
  private lastPreviewCommitAt: number = 0;
  private resetImeBuffer(): void {
    this.shadowText = '';
    this.previewText = '';
    this.previewRangeStart = 0;
    this.previewRangeEnd = 0;
    this.previewActive = false;
    this.lastPreviewCommitText = '';
    this.lastPreviewCommitAt = 0;
  }
  private appendShadowText(text: string): void {
    const combined = this.shadowText + text;
    this.shadowText = combined.length > 512 ? combined.slice(combined.length - 512) : combined;
  }
  private readonly onSetPreviewText = (text: string, range: inputMethod.Range): void => {
    const nextText = typeof text === 'string' ? text : '';
    this.previewText = nextText;
    this.previewRangeStart = typeof range?.start === 'number' ? range.start : this.shadowText.length;
    this.previewRangeEnd = typeof range?.end === 'number' ? range.end : this.shadowText.length;
    this.previewActive = nextText.length > 0;
  };
  private readonly onFinishTextPreview = (): void => {
    if (!this.previewActive) return;
    const committed = this.previewText;
    const rawStart = this.previewRangeStart;
    const rawEnd = this.previewRangeEnd;
    this.previewActive = false;
    this.previewText = '';
    this.previewRangeStart = 0;
    this.previewRangeEnd = 0;
    if (committed.length === 0) return;
    const shadowLen = this.shadowText.length;
    const start = Math.max(0, Math.min(rawStart, shadowLen));
    const end = Math.max(start, Math.min(rawEnd, shadowLen));
    if (end === shadowLen && start < end) {
      const delCount = end - start;
      this.shadowText = this.shadowText.slice(0, start);
      this.runJs?.(`window.ZTermHarmonyIme && window.ZTermHarmonyIme.onDelete(${delCount})`);
    }
    this.appendShadowText(committed);
    this.lastPreviewCommitText = committed;
    this.lastPreviewCommitAt = Date.now();
    this.runJs?.(`window.ZTermHarmonyIme && window.ZTermHarmonyIme.onText(${JSON.stringify(committed)})`);
  };
  private readonly onGetLeftTextOfCursor = (length: number): string => {
    const full = this.previewActive ? this.shadowText + this.previewText : this.shadowText;
    const count = Math.max(0, Math.trunc(Number(length) || 0));
    return full.slice(Math.max(0, full.length - count));
  };
  private readonly onGetRightTextOfCursor = (_length: number): string => {
    return '';
  };
  private readonly onGetTextIndexAtCursor = (): number => {
    return this.shadowText.length + (this.previewActive ? this.previewText.length : 0);
  };
  private readonly onInsertText = (text: string): void => {
    this.previewActive = false;
    this.previewText = '';
    this.previewRangeStart = 0;
    this.previewRangeEnd = 0;
    if (text === this.lastPreviewCommitText && Date.now() - this.lastPreviewCommitAt < 500) {
      this.lastPreviewCommitText = '';
      this.lastPreviewCommitAt = 0;
      return;
    }
    this.lastPreviewCommitText = '';
    this.lastPreviewCommitAt = 0;
    this.appendShadowText(text);
    this.runJs?.(`window.ZTermHarmonyIme && window.ZTermHarmonyIme.onText(${JSON.stringify(text)})`);
  };
  private readonly onDeleteLeft = (length: number): void => {
    let remaining = Math.max(1, Math.trunc(Number(length) || 1));
    if (this.previewActive && this.previewText.length > 0) {
      const consumed = Math.min(remaining, this.previewText.length);
      this.previewText = this.previewText.slice(0, this.previewText.length - consumed);
      this.previewActive = this.previewText.length > 0;
      remaining -= consumed;
    }
    if (remaining <= 0) return;
    this.shadowText = this.shadowText.slice(0, Math.max(0, this.shadowText.length - remaining));
    this.runJs?.(`window.ZTermHarmonyIme && window.ZTermHarmonyIme.onDelete(${remaining})`);
  };
  private readonly onFunctionKey = (): void => {
    this.previewActive = false;
    this.previewText = '';
    this.lastPreviewCommitText = '';
    this.lastPreviewCommitAt = 0;
    this.runJs?.('window.ZTermHarmonyIme && window.ZTermHarmonyIme.onEnter()');
  };

  bind(runJs: (script: string) => void, uiContext?: UIContext): void {
    this.runJs = runJs;
    this.uiContext = uiContext ?? null;
  }

  updateKeyboardHeight(heightPx: number): void {
    const nextHeight = heightPx > 0 ? Math.round(heightPx) : 0;
    const dismissed = this.keyboardHeightPx > 0 && nextHeight === 0;
    this.keyboardHeightPx = nextHeight;
    if (dismissed && this.nativeAttached) {
      this.detachIfNeeded();
    }
  }

  hide(): void {
    this.sessionGen += 1;
    this.resetImeBuffer();
    inputMethod.getController().hideTextInput().catch((error: Error) => {
      const msg = error?.message || '';
      if (msg.indexOf('detached') >= 0 || msg.indexOf('need to be attached') >= 0) {
        return;
      }
      hilog.error(0x0000, 'ZTerm', 'Cannot hide ArkWeb keyboard: %{public}s', msg);
    });
    this.detachIfNeeded();
  }

  detachIfNeeded(): void {
    this.resetImeBuffer();
    if (!this.nativeAttached) return;
    this.nativeAttached = false;
    const controller = inputMethod.getController();
    this.detachNativeListeners(controller);
    controller.stopInputSession().catch((_error: Error) => {});
  }

  show(): void {
    const gen = ++this.sessionGen;
    this.showForEditor(gen).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot show ArkWeb keyboard: %{public}s', error.message);
    });
  }

  showRemoteIme(): void {
    const gen = ++this.sessionGen;
    this.showForEditor(gen, true).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot show remote ArkWeb keyboard: %{public}s', error.message);
    });
  }

  private async attachNativeSession(
    controller: inputMethod.InputMethodController,
    textConfig: inputMethod.TextConfig,
  ): Promise<void> {
    if (this.uiContext !== null && typeof controller.attachWithUIContext === 'function') {
      try {
        await controller.attachWithUIContext(this.uiContext, textConfig, {
          showKeyboard: true,
          requestKeyboardReason: inputMethod.RequestKeyboardReason.TOUCH,
        });
        return;
      } catch (_uiContextError) {
        // Fall back to attach() when attachWithUIContext fails for an unfocused UIContext.
      }
    }
    await controller.attach(true, textConfig, inputMethod.RequestKeyboardReason.TOUCH);
  }

  private detachNativeListeners(controller: inputMethod.InputMethodController): void {
    if (!this.listenersBound) return;
    this.listenersBound = false;
    controller.off('insertText', this.onInsertText);
    controller.off('deleteLeft', this.onDeleteLeft);
    controller.off('sendFunctionKey', this.onFunctionKey);
    try {
      controller.off('setPreviewText', this.onSetPreviewText);
    } catch (_error) {}
    try {
      controller.off('finishTextPreview', this.onFinishTextPreview);
    } catch (_error) {}
    try {
      controller.off('getLeftTextOfCursor', this.onGetLeftTextOfCursor);
    } catch (_error) {}
    try {
      controller.off('getRightTextOfCursor', this.onGetRightTextOfCursor);
    } catch (_error) {}
    try {
      controller.off('getTextIndexAtCursor', this.onGetTextIndexAtCursor);
    } catch (_error) {}
  }

  private bindNativeListeners(controller: inputMethod.InputMethodController): void {
    if (this.listenersBound) return;
    controller.on('insertText', this.onInsertText);
    controller.on('deleteLeft', this.onDeleteLeft);
    controller.on('sendFunctionKey', this.onFunctionKey);
    try {
      controller.on('setPreviewText', this.onSetPreviewText);
    } catch (_error) {}
    try {
      controller.on('finishTextPreview', this.onFinishTextPreview);
    } catch (_error) {}
    try {
      controller.on('getLeftTextOfCursor', this.onGetLeftTextOfCursor);
    } catch (_error) {}
    try {
      controller.on('getRightTextOfCursor', this.onGetRightTextOfCursor);
    } catch (_error) {}
    try {
      controller.on('getTextIndexAtCursor', this.onGetTextIndexAtCursor);
    } catch (_error) {}
    this.listenersBound = true;
  }

  private async showForEditor(gen: number, isRemoteIme: boolean = false): Promise<void> {
    const controller = inputMethod.getController();
    const showAction: HarmonyKeyboardShowAction = decideHarmonyKeyboardShowAction({
      nativeAttached: this.nativeAttached,
      keyboardHeightPx: this.keyboardHeightPx,
      isRemoteIme,
    });
    if (showAction === 'KEEP_NATIVE_ATTACHED') {
      this.bindNativeListeners(controller);
      await controller.showTextInput(inputMethod.RequestKeyboardReason.TOUCH).catch((_showErr: Error) => {});
      return;
    }
    const hadNativeAttached = this.nativeAttached;
    if (this.nativeAttached) {
      this.detachIfNeeded();
    }
    let showErrorToThrow: Error | null = null;
    try {
      await controller.showTextInput(inputMethod.RequestKeyboardReason.TOUCH);
      if (gen !== this.sessionGen) return;
      if (isRemoteIme) {
        hilog.info(0x0000, 'ZTerm', 'showRemoteIme -> showTextInput succeeded');
      }
      // ArkWeb focus updates from JS can commit one frame after the proxy call.
      if (typeof setTimeout === 'function') {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 30);
        });
        if (gen !== this.sessionGen) return;
        await controller.showTextInput(inputMethod.RequestKeyboardReason.TOUCH);
      }
      if (!hadNativeAttached && this.keyboardHeightPx > 0) {
        return;
      }
      // On cold taps, ArkWeb may resolve showTextInput() as a silent no-op when
      // no editable DOM node was bound to IMF yet. Confirm keyboard height
      // before trusting it; otherwise fall back to native IMF attach.
      if (typeof setTimeout === 'function') {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 120);
        });
        if (gen !== this.sessionGen) return;
        if (!hadNativeAttached && this.keyboardHeightPx > 0) {
          return;
        }
      }
      hilog.info(0x0000, 'ZTerm', 'showTextInput resolved without visible keyboard; falling back to native IMF attach');
    } catch (showError) {
      if (gen !== this.sessionGen) return;
      showErrorToThrow = showError as Error;
      // Allow ArkWeb a brief frame to finish binding IMF after programmatic focus.
      if (typeof setTimeout === 'function') {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 90);
        });
        if (gen !== this.sessionGen) return;
        try {
          await controller.showTextInput(inputMethod.RequestKeyboardReason.TOUCH);
          if (isRemoteIme) {
            hilog.info(0x0000, 'ZTerm', 'showRemoteIme -> showTextInput succeeded');
          }
          if (!hadNativeAttached && this.keyboardHeightPx > 0) {
            return;
          }
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 120);
          });
          if (gen !== this.sessionGen) return;
          if (!hadNativeAttached && this.keyboardHeightPx > 0) {
            return;
          }
        } catch (_retryError) {
          if (gen !== this.sessionGen) return;
          // Fall through to ArkUI IMF session attach for direct-IME / unbound DOM.
        }
      }
    }
    try {
      this.resetImeBuffer();
      this.bindNativeListeners(controller);
      await this.attachNativeSession(controller, {
        inputAttribute: {
          textInputType: inputMethod.TextInputType.TEXT,
          enterKeyType: inputMethod.EnterKeyType.SEND,
        },
      });
      if (gen !== this.sessionGen) {
        this.detachNativeListeners(controller);
        controller.stopInputSession().catch((_error: Error) => {});
        return;
      }
      this.nativeAttached = true;
      await controller.showTextInput(inputMethod.RequestKeyboardReason.TOUCH).catch((_showErr: Error) => {});
    } catch (attachError) {
      if (gen !== this.sessionGen) return;
      this.nativeAttached = false;
      this.detachNativeListeners(controller);
      if (attachError instanceof TypeError && showErrorToThrow !== null) {
        throw showErrorToThrow;
      }
      throw attachError as Error;
    }
  }
}

class ClipboardBridge {
  private present: (visible: boolean) => void;
  private pending?: (value: string | Error) => void;

  constructor(present: (visible: boolean) => void) {
    this.present = present;
  }

  readText(): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (this.pending) {
        reject(new Error('正在等待系统粘贴'));
        return;
      }
      this.pending = (value: string | Error) => {
        this.pending = undefined;
        this.present(false);
        if (value instanceof Error) reject(value);
        else resolve(value);
      };
      this.present(true);
    });
  }

  cancel(): void {
    this.pending?.(new Error('已取消粘贴'));
  }

  paste(result: PasteButtonOnClickResult): void {
    const done = this.pending;
    if (!done) return;
    if (result !== PasteButtonOnClickResult.SUCCESS) {
      done(new Error('系统未允许粘贴'));
      return;
    }
    try {
      done(pasteboard.getSystemPasteboard().getDataSync().getPrimaryText());
    } catch (error) {
      done(new Error('读取剪贴板文字失败'));
    }
  }

  async writeText(value: string): Promise<void> {
    await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, value));
  }
}

class ConnectionTask {
  private context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  setRequired(required: boolean): void {
    if (typeof required !== 'boolean') return;
    AppStorage.setOrCreate(CONNECTION_TASK_REQUIRED_KEY, required);
    required && backgroundConnectionTaskCoordinator.warmUp(this.context);
    backgroundConnectionTaskCoordinator.sync(this.context);
  }
}

class MediaBridge {
  private controller: webview.WebviewController;

  constructor(controller: webview.WebviewController) {
    this.controller = controller;
  }

  setAudioMuted(muted: boolean): void {
    try {
      this.controller.setAudioMuted(Boolean(muted));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.warn(0x0000, 'ZTerm', 'Cannot set ArkWeb audio muted=%{public}s: %{public}s', String(Boolean(muted)), message);
    }
  }
}

class OrientationBridge {
  private onChanged: (() => void) | null = null;
  private resolveWindow: (() => Promise<window.Window>) | null = null;

  bind(resolveWindow: () => Promise<window.Window>, onChanged: () => void): void {
    this.resolveWindow = resolveWindow;
    this.onChanged = onChanged;
  }

  setOrientation(mode: string): void {
    const orientationMap = new Map<OrientationKey, window.Orientation>([
      ['LANDSCAPE', window.Orientation.LANDSCAPE],
      ['PORTRAIT', window.Orientation.PORTRAIT],
      ['FOLLOW_DESKTOP', window.Orientation.FOLLOW_DESKTOP],
    ]);
    const targetMode = orientationMap.get(resolveOrientationKey(mode)) ?? window.Orientation.FOLLOW_DESKTOP;
    const winPromise = this.resolveWindow
      ? this.resolveWindow()
      : Promise.reject(new Error('Harmony window unavailable'));
    winPromise.then((win) => win.setPreferredOrientation(targetMode)).then(() => {
      this.onChanged?.();
    }).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot set Harmony orientation: %{public}s', error.message);
    });
  }
}

class ContinuationBridge {
  private deviceProfileJson: string = '';

  publishSnapshot(snapshotJson: string): void {
    if (typeof snapshotJson !== 'string' || snapshotJson.length === 0) return;
    AppStorage.setOrCreate('ztermContinuationState', snapshotJson);
  }

  consumePending(): string {
    const pending = AppStorage.get<string>('ztermPendingContinuation') ?? '';
    if (pending.length > 0) {
      AppStorage.setOrCreate('ztermPendingContinuation', '');
    }
    return pending;
  }

  setDeviceProfileJson(profileJson: string): void {
    this.deviceProfileJson = typeof profileJson === 'string' && profileJson.length > 0
      ? profileJson
      : this.deviceProfileJson;
  }

  getDeviceProfileJson(): string {
    return this.deviceProfileJson;
  }
}

interface HarmonyLocalAddressItem {
  address: string;
  interfaceName: string;
  family: string;
  vpn: boolean;
  transport: string;
}

interface HarmonyLocalAddressesPayload {
  connected: boolean;
  connectionType: string;
  addresses: HarmonyLocalAddressItem[];
}

const HARMONY_BEARER_LABELS = new Map<connection.NetBearType, string>([
  [connection.NetBearType.BEARER_WIFI, 'wifi'],
  [connection.NetBearType.BEARER_CELLULAR, 'cellular'],
  [connection.NetBearType.BEARER_ETHERNET, 'ethernet'],
  [connection.NetBearType.BEARER_VPN, 'vpn'],
]);

class NetworkBridge {
  private netCon: connection.NetConnection | null = null;
  private runJs: ((script: string) => void) | null = null;
  private debounceTimer: number = -1;
  private startedAt: number = 0;
  private lastNetworkFingerprint: string = '';

  start(runJs: (script: string) => void): void {
    this.runJs = runJs;
    if (this.netCon !== null) return;
    try {
      const con = connection.createNetConnection();
      this.netCon = con;
      this.startedAt = Date.now();
      const onChange = (): void => this.scheduleNotify();
      con.on('netAvailable', onChange);
      con.on('netCapabilitiesChange', onChange);
      con.on('netConnectionPropertiesChange', onChange);
      con.on('netLost', onChange);
      con.register((error) => {
        if (error) {
          hilog.warn(0x0000, 'ZTerm', 'Cannot register Harmony net listener: %{public}s', error.message ?? String(error.code));
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.warn(0x0000, 'ZTerm', 'Cannot create Harmony net connection: %{public}s', message);
    }
  }

  private computeNetworkFingerprint(rawJson: string): string {
    try {
      const parsed = JSON.parse(rawJson) as HarmonyLocalAddressesPayload;
      const connected = parsed.connected ? '1' : '0';
      const connType = parsed.connectionType ?? 'unknown';
      const addrs = (parsed.addresses ?? [])
        .map((item) => (item.address ?? '').trim().toLowerCase())
        .filter((addr) => addr.length > 0 && addr !== '::1' && !addr.startsWith('fe80:') && !addr.startsWith('169.254.') && !addr.startsWith('127.'))
        .sort();
      return `${connected}|${connType}|${addrs.join(',')}`;
    } catch {
      return '';
    }
  }

  private scheduleNotify(): void {
    this.cachedAddressesAt = 0;
    if (Date.now() - this.startedAt < 800) {
      return;
    }
    if (this.debounceTimer !== -1) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = -1;
      const nextFingerprint = this.computeNetworkFingerprint(this.getLocalAddressesJson());
      if (this.lastNetworkFingerprint.length > 0 && nextFingerprint === this.lastNetworkFingerprint) {
        return;
      }
      this.lastNetworkFingerprint = nextFingerprint;
      this.runJs?.(NATIVE_NETWORK_CHANGE_SCRIPT);
    }, 400);
  }

  private cachedAddressesJson: string = '';
  private cachedAddressesAt: number = 0;

  getLocalAddressesJson(): string {
    const now = Date.now();
    if (this.cachedAddressesJson.length > 0 && now - this.cachedAddressesAt < 3000) {
      return this.cachedAddressesJson;
    }
    try {
      const nets = connection.getAllNetsSync();
      const defaultNet = connection.getDefaultNetSync();
      const defaultCaps = defaultNet.netId > 0 ? connection.getNetCapabilitiesSync(defaultNet) : null;
      const defaultBearers = defaultCaps?.bearerTypes ?? [];
      const defaultType = defaultBearers.length > 0
        ? (HARMONY_BEARER_LABELS.get(defaultBearers[0]) ?? 'unknown')
        : 'none';
      const addresses: HarmonyLocalAddressItem[] = nets.reduce<HarmonyLocalAddressItem[]>((acc, net) => {
        try {
          const props = connection.getConnectionPropertiesSync(net);
          const caps = connection.getNetCapabilitiesSync(net);
          const bearers = caps.bearerTypes ?? [];
          const isVpn = bearers.includes(connection.NetBearType.BEARER_VPN);
          const transport = bearers.length > 0 ? (HARMONY_BEARER_LABELS.get(bearers[0]) ?? 'unknown') : 'unknown';
          const ifaceName = props.interfaceName ?? '';
          const mapped = (props.linkAddresses ?? [])
            .map((linkAddr): HarmonyLocalAddressItem => {
              const rawAddr = linkAddr.address?.address ?? '';
              return {
                address: rawAddr,
                interfaceName: ifaceName,
                family: rawAddr.indexOf(':') >= 0 ? 'ipv6' : 'ipv4',
                vpn: isVpn,
                transport,
              };
            })
            .filter((item) => item.address.length > 0);
          return acc.concat(mapped);
        } catch {
          return acc;
        }
      }, []);
      const payload: HarmonyLocalAddressesPayload = {
        connected: defaultNet.netId > 0 || addresses.length > 0,
        connectionType: defaultType,
        addresses,
      };
      const serialized = JSON.stringify(payload);
      this.cachedAddressesJson = serialized;
      this.cachedAddressesAt = Date.now();
      return serialized;
    } catch {
      const emptyPayload: HarmonyLocalAddressesPayload = {
        connected: false,
        connectionType: 'unknown',
        addresses: [],
      };
      return JSON.stringify(emptyPayload);
    }
  }

  dispose(): void {
    if (this.debounceTimer !== -1) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = -1;
    }
    const con = this.netCon;
    this.netCon = null;
    this.runJs = null;
    if (con) {
      con.unregister((_error) => {});
    }
  }
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private controllerAttached: boolean = false;
  private mediaBridge: MediaBridge = new MediaBridge(this.controller);
  private keyboard: KeyboardBridge = new KeyboardBridge();
  @State private pasteVisible: boolean = false;
  private clipboard: ClipboardBridge = new ClipboardBridge((visible: boolean) => { this.pasteVisible = visible; });
  private connectionTask: ConnectionTask = new ConnectionTask(this.getUIContext().getHostContext() as common.UIAbilityContext);
  private fileBridge: HarmonyFileBridge = new HarmonyFileBridge(this.getUIContext().getHostContext() as common.UIAbilityContext);
  private continuation: ContinuationBridge = new ContinuationBridge();
  private orientation: OrientationBridge = new OrientationBridge();
  private network: NetworkBridge = new NetworkBridge();
  private superHubDrop: SuperHubDropBridge = new SuperHubDropBridge();
  private webOta: HarmonyWebOtaManager = new HarmonyWebOtaManager();
  @State private dropOverlayVisible: boolean = false;
  @StorageProp('ztermSystemShareEpoch') @Watch('onSystemShareEpochChange') private systemShareEpoch: number = 0;
  private lastConsumedSystemShareEpoch: number = 0;
  private appWindow: window.Window | null = null;

  private onSystemShareEpochChange(): void {
    this.flushPendingSystemShare();
  }

  private flushPendingSystemShare(): void {
    const raw = AppStorage.get<string>('ztermPendingSystemShare') ?? '';
    if (raw.length === 0) {
      return;
    }
    this.lastConsumedSystemShareEpoch = this.systemShareEpoch;
    AppStorage.setOrCreate('ztermPendingSystemShare', '');
    this.superHubDrop.ingestCachedSystemShareJson(raw);
  }
  private lastWindowStatus: string = '';
  private readonly onWindowSizeChange = (): void => {
    if (!this.controllerAttached) return;
    let widthVp = 0;
    let heightVp = 0;
    try {
      const rect = this.appWindow?.getWindowProperties().windowRect;
      widthVp = rect && rect.width > 0 ? Math.round(this.getUIContext().px2vp(rect.width)) : 0;
      heightVp = rect && rect.height > 0 ? Math.round(this.getUIContext().px2vp(rect.height)) : 0;
    } catch {
      widthVp = 0;
      heightVp = 0;
    }
    const profileJson = JSON.stringify(
      buildHarmonyDeviceProfile(deviceInfo.deviceType, widthVp, heightVp, this.lastWindowStatus),
    );
    this.continuation.setDeviceProfileJson(profileJson);
    this.controller.runJavaScript(
      `window.__ZTERM_HARMONY_DEVICE_PROFILE=${profileJson};if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitHarmonyDeviceProfile){window.__ztermNativeBridge.emitHarmonyDeviceProfile(${profileJson});}window.dispatchEvent(new Event('resize'));`
    ).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot notify Web window resize: %{public}s', error.message);
    });
  };
  private readonly onWindowStatusChange = (status: window.WindowStatusType): void => {
    this.lastWindowStatus = String(status);
    this.onWindowSizeChange();
  };
  private readonly onKeyboardHeightChange = (heightPx: number): void => {
    this.keyboard.updateKeyboardHeight(heightPx);
    if (!this.controllerAttached) return;
    const heightVp = heightPx > 0 ? Math.max(0, Math.round(this.getUIContext().px2vp(heightPx))) : 0;
    this.controller.runJavaScript(
      `window.__ZTERM_HARMONY_KEYBOARD_INSET_PX=${heightVp};if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitHarmonyKeyboardInset){window.__ztermNativeBridge.emitHarmonyKeyboardInset(${heightVp});}`
    ).catch((error: Error) => {
      hilog.warn(0x0000, 'ZTerm', 'Cannot notify Web keyboard height: %{public}s', error.message);
    });
  };
  @State private themeBackground: string = 'transparent';
  @StorageProp('ztermAbilityForegroundEpoch') @Watch('onAbilityForegroundChanged') private abilityForegroundEpoch: number = 0;
  @StorageProp('ztermAbilityInForeground') private abilityInForeground: boolean = true;
  @StorageProp('ztermContinuationEpoch') @Watch('onContinuationEpochChanged') private continuationEpoch: number = 0;
  private onContinuationEpochChanged(): void {
    const ready = this.controllerAttached && this.continuationEpoch > 0;
    ready && this.controller.runJavaScript("if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitHarmonyContinuation){window.__ztermNativeBridge.emitHarmonyContinuation();}").catch((error: Error) => {
      hilog.warn(0x0000, 'ZTerm', 'Cannot notify Web continuation: %{public}s', error.message);
    });
  }
  private lastResumeNotifiedAt: number = 0;
  private foregroundOtaTimerId: number = -1;
  private pendingRenderRecovery: boolean = false;
  private renderRecoveryAttempts: number = 0;
  private renderRecoveryWindowStartAt: number = 0;
  private lastRenderRecoveryAt: number = -1;
  private renderRecoveryTimerId: number = -1;
  private systemBars: SystemBarsBridge = new SystemBarsBridge(async (light: boolean, background: string, foreground: string) => {
    const name = this.getUIContext().getWindowName();
    if (!name) {
      throw new Error('Theme update requires the current ArkUI window');
    }
    const target = window.findWindow(name);
    // Non-immersive layout keeps the system's insets. Apply the system bars
    // first, then paint the window behind the bottom navigation indicator.
    await target.setWindowSystemBarProperties({
      statusBarColor: background,
      navigationBarColor: background,
      statusBarContentColor: foreground,
      navigationBarContentColor: foreground,
      isStatusBarLightIcon: !light,
      isNavigationBarLightIcon: !light,
      enableStatusBarAnimation: false,
      enableNavigationBarAnimation: false
    });
    target.setWindowBackgroundColor(background);
    this.themeBackground = background;
  }, (message: string) => {
    hilog.error(0x0000, 'ZTerm', 'Cannot apply system bar theme: %{public}s', message);
  });

  private notifyForegroundResume(): void {
    if (!this.controllerAttached) return;
    const now = Date.now();
    if (now - this.lastResumeNotifiedAt < 120) return;
    this.lastResumeNotifiedAt = now;
    this.controller.onActive();
    if (this.pendingRenderRecovery) {
      this.pendingRenderRecovery = false;
      this.lastRenderRecoveryAt = now;
      this.controller.refresh();
      return;
    }
    try {
      this.controller.resumeAllMedia();
    } catch {
      // Ignore on OS builds where resumeAllMedia is unavailable before media init.
    }
    this.controller.runJavaScript(NATIVE_FOREGROUND_RESUME_SCRIPT).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot notify Web foreground recovery: %{public}s', error.message);
    });
    if (typeof setTimeout === 'function') {
      if (this.foregroundOtaTimerId !== -1) {
        clearTimeout(this.foregroundOtaTimerId);
      }
      this.foregroundOtaTimerId = setTimeout(() => {
        this.foregroundOtaTimerId = -1;
        this.webOta?.scheduleAutoCheck('foreground');
      }, 3000);
    }
  }

  private handleRenderExited(reason?: string): void {
    const now = Date.now();
    if (this.renderRecoveryWindowStartAt === 0 || now - this.renderRecoveryWindowStartAt > 60_000) {
      this.renderRecoveryWindowStartAt = now;
      this.renderRecoveryAttempts = 0;
    }
    const action: RenderExitedRecoveryAction = decideRenderExitedRecoveryAction({
      controllerAttached: this.controllerAttached,
      inForeground: this.abilityInForeground,
      attemptsInWindow: this.renderRecoveryAttempts,
      maxAttempts: 3,
      elapsedSinceLastMs: this.lastRenderRecoveryAt >= 0 ? now - this.lastRenderRecoveryAt : -1,
      cooldownMs: 1500,
    });
    hilog.warn(0x0000, 'ZTerm', 'ArkWeb render exited reason=%{public}s action=%{public}s', reason ?? 'unknown', action);
    if (action === 'DEFER_TO_FOREGROUND') {
      this.pendingRenderRecovery = true;
      return;
    }
    if (action !== 'REFRESH_NOW') {
      return;
    }
    this.renderRecoveryAttempts += 1;
    this.lastRenderRecoveryAt = now;
    if (this.renderRecoveryTimerId !== -1) {
      clearTimeout(this.renderRecoveryTimerId);
    }
    this.renderRecoveryTimerId = setTimeout(() => {
      this.renderRecoveryTimerId = -1;
      if (this.controllerAttached && this.abilityInForeground) {
        this.controller.refresh();
      } else if (this.controllerAttached) {
        this.pendingRenderRecovery = true;
      }
    }, 100);
  }

  aboutToAppear(): void {
    this.webOta.init(this.getUIContext().getHostContext() as common.UIAbilityContext);
  }

  private onAbilityForegroundChanged(): void {
    if (!this.abilityInForeground) return;
    this.notifyForegroundResume();
  }

  onPageShow(): void {
    this.notifyForegroundResume();
  }

  onPageHide(): void {
    this.lastResumeNotifiedAt = 0;
    if (this.foregroundOtaTimerId !== -1) {
      clearTimeout(this.foregroundOtaTimerId);
      this.foregroundOtaTimerId = -1;
    }
    this.clipboard.cancel();
    this.keyboard.detachIfNeeded();
    this.onKeyboardHeightChange(0);
    const keepConnectionAlive = Boolean(AppStorage.get<boolean>(CONNECTION_TASK_REQUIRED_KEY) ?? false);
    const suspendAction = decidePageHideWebSuspendAction({
      controllerAttached: this.controllerAttached,
      keepConnectionAlive,
    });
    if (suspendAction === 'SUSPEND_MEDIA_AND_WEB') {
      try {
        this.controller.pauseAllMedia();
      } catch {
        // Ignore on OS builds where pauseAllMedia is unavailable before media init.
      }
      this.controller.onInactive();
    }
  }

  aboutToDisappear(): void {
    if (this.foregroundOtaTimerId !== -1) {
      clearTimeout(this.foregroundOtaTimerId);
      this.foregroundOtaTimerId = -1;
    }
    if (this.renderRecoveryTimerId !== -1) {
      clearTimeout(this.renderRecoveryTimerId);
      this.renderRecoveryTimerId = -1;
    }
    this.applyRemoteAndroidGestureCapture(false);
    this.clipboard.cancel();
    this.keyboard.detachIfNeeded();
    this.network.dispose();
    this.superHubDrop.dispose();
    this.webOta.dispose();
    this.appWindow?.off('windowSizeChange', this.onWindowSizeChange);
    try {
      this.appWindow?.off('keyboardHeightChange', this.onKeyboardHeightChange);
    } catch {
      // Ignore on OS builds without keyboardHeightChange unregistration.
    }
    try {
      this.appWindow?.off('windowStatusChange', this.onWindowStatusChange);
    } catch {
      // Ignore on OS builds without windowStatusChange unregistration.
    }
    this.appWindow = null;
    if (this.controllerAttached) {
      this.connectionTask.setRequired(false);
      this.controller.deleteJavaScriptRegister('ZTermConnectionTask');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyMedia');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyKeyboard');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyClipboard');
      this.controller.deleteJavaScriptRegister('ZTermHarmonySystemBars');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyContinuation');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyOrientation');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyDropBridge');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyOta');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyFileBridge');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyNetwork');
      this.controllerAttached = false;
    }
  }

  private remoteAndroidGestureCaptureActive: boolean = false;

  private applyRemoteAndroidGestureCapture(active: boolean): void {
    const enabled = Boolean(active);
    this.remoteAndroidGestureCaptureActive = enabled;
    const win = this.appWindow;
    if (!win) {
      return;
    }
    try {
      win.setGestureBackEnabled(!enabled).catch((err: Error) => {
        hilog.warn(0x0000, 'ZTerm', 'setGestureBackEnabled(%{public}s) failed: %{public}s', String(!enabled), err?.message || String(err));
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      hilog.warn(0x0000, 'ZTerm', 'setGestureBackEnabled sync error: %{public}s', message);
    }
    try {
      win.setSpecificSystemBarEnabled('navigationIndicator', !enabled, false).catch((err: Error) => {
        hilog.warn(0x0000, 'ZTerm', 'setSpecificSystemBarEnabled(navigationIndicator, %{public}s) failed: %{public}s', String(!enabled), err?.message || String(err));
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      hilog.warn(0x0000, 'ZTerm', 'setSpecificSystemBarEnabled sync error: %{public}s', message);
    }
    hilog.info(0x0000, 'ZTerm', 'Remote Android gesture capture=%{public}s', String(enabled));
  }

  // Controller history is the only history owner. Before attachment or at the
  // root, let the system perform its normal Back action.
  onBackPress(): boolean {
    const action: BackPressAction = decideBackPressAction({
      remoteAndroidGestureCaptureActive: this.remoteAndroidGestureCaptureActive,
      controllerAttached: this.controllerAttached,
      pasteVisible: this.pasteVisible,
      canGoBack: this.controllerAttached && this.controller.accessBackward(),
    });
    const handlers = new Map<BackPressAction, () => boolean>([
      ['DISPATCH_REMOTE_BACK', (): boolean => {
        this.controller.runJavaScript("if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitRemoteAndroidBack){window.__ztermNativeBridge.emitRemoteAndroidBack();}").catch((_error: Error) => {});
        return true;
      }],
      ['CANCEL_PASTE', (): boolean => {
        this.clipboard.cancel();
        return true;
      }],
      ['SYSTEM_BACK', (): boolean => false],
      ['WEB_BACKWARD', (): boolean => {
        this.controller.backward();
        return true;
      }],
    ]);
    return handlers.get(action)?.() ?? false;
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Web({ src: APP_ORIGIN + 'index.html', controller: this.controller })
        // The SDK documents null for pass-through but omits it from the callback type.
        .onInterceptRequest((event) => localResource(event.request.getRequestUrl(), this.superHubDrop, this.webOta)!)
        .onControllerAttached(() => {
          this.controllerAttached = true;
          this.keyboard.bind((script: string) => {
            if (!this.controllerAttached) return;
            this.controller.runJavaScript(script).catch((error: Error) => {
              hilog.warn(0x0000, 'ZTerm', 'Harmony IME JS dispatch failed: %{public}s', error?.message || String(error));
            });
          }, this.getUIContext());
          this.network.start((script: string) => {
            if (!this.controllerAttached) return;
            this.controller.runJavaScript(script).catch((_error: Error) => {});
          });
          this.superHubDrop.bind((script: string) => {
            if (!this.controllerAttached) return;
            this.controller.runJavaScript(script).catch((_error: Error) => {});
          });
          this.webOta.bind(
            (script: string) => {
              if (!this.controllerAttached) return;
              this.controller.runJavaScript(script).catch((_error: Error) => {});
            },
            () => {
              if (!this.controllerAttached) return;
              this.controller.removeCache(true);
              this.controller.refresh();
            },
          );
          this.controller.registerJavaScriptProxy(this.webOta.getJsProxy(), 'ZTermHarmonyOta', ['getStatusJson', 'setManifestUrl', 'setAutoCheck', 'checkForUpdates', 'downloadAvailableUpdate', 'applyReadyUpdate', 'rollbackToPrevious', 'confirmBootHealthy'], [], LOCAL_APP_PERMISSION);
          this.webOta.scheduleAutoCheck('launch');
          this.controller.registerJavaScriptProxy(this.connectionTask, 'ZTermConnectionTask', ['setRequired'], [], LOCAL_APP_PERMISSION);
          this.mediaBridge.setAudioMuted(true);
          this.controller.registerJavaScriptProxy(this.mediaBridge, 'ZTermHarmonyMedia', ['setAudioMuted'], [], LOCAL_APP_PERMISSION);
          this.controller.registerJavaScriptProxy(this.keyboard, 'ZTermHarmonyKeyboard', ['show', 'hide', 'showRemoteIme'], [], LOCAL_APP_PERMISSION);
          this.controller.registerJavaScriptProxy(this.clipboard, 'ZTermHarmonyClipboard', ['readText', 'writeText'], [], LOCAL_APP_PERMISSION);
          this.controller.registerJavaScriptProxy(this.continuation, 'ZTermHarmonyContinuation', ['publishSnapshot', 'consumePending', 'getDeviceProfileJson'], [], LOCAL_APP_PERMISSION);
          this.controller.registerJavaScriptProxy(this.superHubDrop, 'ZTermHarmonyDropBridge', ['release', 'consumePending'], [], LOCAL_APP_PERMISSION);
          this.controller.registerJavaScriptProxy(this.fileBridge, 'ZTermHarmonyFileBridge', ['saveFileBase64', 'openOrShareFile'], [], LOCAL_APP_PERMISSION);
          this.controller.registerJavaScriptProxy(this.network, 'ZTermHarmonyNetwork', ['getLocalAddressesJson'], [], LOCAL_APP_PERMISSION);
          this.orientation.bind(
            () => this.appWindow
              ? Promise.resolve(this.appWindow)
              : window.getLastWindow(this.getUIContext().getHostContext() as common.UIAbilityContext),
            this.onWindowSizeChange,
          );
          this.controller.registerJavaScriptProxy(this.orientation, 'ZTermHarmonyOrientation', ['setOrientation'], [], LOCAL_APP_PERMISSION);
          window.getLastWindow(this.getUIContext().getHostContext() as common.UIAbilityContext).then((win) => {
            if (!this.controllerAttached) return;
            this.appWindow = win;
            win.on('windowSizeChange', this.onWindowSizeChange);
            try {
              win.on('keyboardHeightChange', this.onKeyboardHeightChange);
            } catch (kbdErr) {
              const message = kbdErr instanceof Error ? kbdErr.message : String(kbdErr);
              hilog.warn(0x0000, 'ZTerm', 'Cannot subscribe keyboardHeightChange: %{public}s', message);
            }
            try {
              win.on('windowStatusChange', this.onWindowStatusChange);
            } catch (statusErr) {
              const message = statusErr instanceof Error ? statusErr.message : String(statusErr);
              hilog.warn(0x0000, 'ZTerm', 'Cannot subscribe windowStatusChange: %{public}s', message);
            }
            this.onWindowSizeChange();
          }).catch((error: Error) => {
            hilog.error(0x0000, 'ZTerm', 'Cannot subscribe windowSizeChange: %{public}s', error.message);
          });
        })
        .onPageEnd(() => {
          this.onWindowSizeChange();
          this.flushPendingSystemShare();
        })
        .onRenderExited((event) => {
          this.handleRenderExited(event?.renderExitReason !== undefined ? String(event.renderExitReason) : undefined);
        })
        .javaScriptProxy({
          object: {
            applyTheme: (light: boolean, background: string, foreground: string) => {
              this.systemBars.applyTheme(light, background, foreground);
            },
            setImmersive: (active: boolean) => {
              if (this.appWindow) {
                this.appWindow.setWindowSystemBarEnable(active ? [] : ['status', 'navigation']).catch((_error: Error) => {});
              }
            },
            setRemoteAndroidGestureCapture: (active: boolean) => {
              this.applyRemoteAndroidGestureCapture(Boolean(active));
            }
          },
          name: 'ZTermHarmonySystemBars',
          methodList: ['applyTheme', 'setImmersive', 'setRemoteAndroidGestureCapture'],
          controller: this.controller,
          permission: LOCAL_APP_PERMISSION
        })
        .javaScriptOnDocumentStart([{ script: SYSTEM_BARS_SCRIPT, scriptRules: ['http://zterm.localhost'] }])
        // This is ArkWeb's default: resize both viewports. The existing Web
        // viewport owner handles layout; do not add native IME offsets/focus.
        .keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_CONTENT)
        // Terminal/remote-window app must never appear as a lock-screen or Control Center player.
        .enableWebAVSession(false)
        .mediaOptions({ resumeInterval: 0, audioExclusive: false, audioSessionType: AudioSessionType.AMBIENT })
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(false)
        .onlineImageAccess(true)
        .mixedMode(MixedMode.None)
        .backgroundColor(this.themeBackground)
        .width('100%')
        .height('100%')
        .allowDrop([
          uniformTypeDescriptor.UniformDataType.PLAIN_TEXT,
          uniformTypeDescriptor.UniformDataType.HYPERLINK,
          uniformTypeDescriptor.UniformDataType.IMAGE,
          uniformTypeDescriptor.UniformDataType.FILE,
          uniformTypeDescriptor.UniformDataType.FILE_URI
        ])
        .onDragEnter(() => { this.dropOverlayVisible = true; })
        .onDragLeave(() => { this.dropOverlayVisible = false; })
        .onDrop((event: DragEvent) => {
          this.dropOverlayVisible = false;
          this.superHubDrop.handleDrop(event);
        })
      if (this.dropOverlayVisible) {
        Text('松手选择发送到远端或 File Hub')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor('#ffffff')
          .backgroundColor('#cc2563eb')
          .padding({ left: 14, right: 14, top: 8, bottom: 8 })
          .borderRadius(999)
          .margin({ top: 16 })
          .hitTestBehavior(HitTestMode.None)
      }
      if (this.pasteVisible) {
        Stack() {
          Row({ space: 16 }) {
            Button('取消').onClick(() => this.clipboard.cancel())
            PasteButton().onClick((_event: ClickEvent, result: PasteButtonOnClickResult) => {
              this.clipboard.paste(result);
            })
          }.padding(16).borderRadius(20).backgroundColor(this.themeBackground)
        }.width('100%').height('100%').backgroundColor('#66000000')
          .hitTestBehavior(HitTestMode.Default)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.themeBackground)
    .allowDrop([
      uniformTypeDescriptor.UniformDataType.PLAIN_TEXT,
      uniformTypeDescriptor.UniformDataType.HYPERLINK,
      uniformTypeDescriptor.UniformDataType.IMAGE,
      uniformTypeDescriptor.UniformDataType.FILE,
      uniformTypeDescriptor.UniformDataType.FILE_URI
    ])
    .onDragEnter(() => { this.dropOverlayVisible = true; })
    .onDragLeave(() => { this.dropOverlayVisible = false; })
    .onDrop((event: DragEvent) => {
      this.dropOverlayVisible = false;
      this.superHubDrop.handleDrop(event);
    })
  }
}
