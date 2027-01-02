import { AbilityConstant, common, UIAbility, Want, wantConstant } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { systemShare } from '@kit.ShareKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  ABILITY_IN_FOREGROUND_KEY,
  backgroundConnectionTaskCoordinator,
} from '../policy/BackgroundConnectionTaskCoordinator';

const CONTINUATION_STATE_KEY = 'ztermContinuationState';
const PENDING_CONTINUATION_KEY = 'ztermPendingContinuation';
const CONTINUATION_PARAM_KEY = 'ztermContinuation';
const CONTINUATION_EPOCH_KEY = 'ztermContinuationEpoch';
const CONTINUATION_SOURCE_DEVICE_KEY = 'ztermContinuationSourceDevice';
const ABILITY_FOREGROUND_EPOCH_KEY = 'ztermAbilityForegroundEpoch';
const PENDING_SYSTEM_SHARE_KEY = 'ztermPendingSystemShare';
const SYSTEM_SHARE_EPOCH_KEY = 'ztermSystemShareEpoch';
const SHARE_INBOX_DIR_NAME = 'zterm-shared-inbox';
const MAX_SHARE_FILE_BYTES = 64 * 1024 * 1024;
const SHARE_COPY_CHUNK_BYTES = 64 * 1024;

interface PendingSystemShareEntry {
  kind: 'text' | 'image' | 'file';
  text?: string;
  cachePath?: string;
  name?: string;
  mimeType?: string;
  size?: number;
}

function sanitizeShareName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return 'shared-file';
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  const cleaned = base.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  return cleaned.length > 0 ? cleaned : 'shared-file';
}

function extractNameFromUri(uri: string, title?: string): string {
  if (title && title.trim().length > 0) {
    return sanitizeShareName(title);
  }
  const withoutQuery = uri.split('?')[0].split('#')[0];
  try {
    return sanitizeShareName(decodeURIComponent(withoutQuery));
  } catch {
    return sanitizeShareName(withoutQuery);
  }
}

function copyShareUriToCache(
  context: common.UIAbilityContext,
  uri: string,
  displayName: string,
): { cachePath: string; size: number } | null {
  if (!uri || uri.trim().length === 0) return null;
  const inboxDir = `${context.cacheDir}/${SHARE_INBOX_DIR_NAME}`;
  try {
    fileIo.mkdirSync(inboxDir, true);
  } catch {
    // Directory may already exist.
  }
  const safeName = sanitizeShareName(displayName);
  const destPath = `${inboxDir}/${Date.now()}-${Math.floor(Math.random() * 100000)}-${safeName}`;
  let srcFd: number = -1;
  let dstFd: number = -1;
  try {
    const src = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
    srcFd = src.fd;
    const stat = fileIo.statSync(srcFd);
    if (stat.size <= 0 || stat.size > MAX_SHARE_FILE_BYTES) {
      return null;
    }
    const dst = fileIo.openSync(
      destPath,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC,
    );
    dstFd = dst.fd;
    const buf = new ArrayBuffer(SHARE_COPY_CHUNK_BYTES);
    let total = 0;
    while (total < stat.size) {
      const readLen = fileIo.readSync(srcFd, buf);
      if (readLen <= 0) break;
      const chunk = readLen === SHARE_COPY_CHUNK_BYTES ? buf : buf.slice(0, readLen);
      fileIo.writeSync(dstFd, chunk);
      total += readLen;
    }
    return { cachePath: destPath, size: total };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    hilog.warn(0x0000, 'ZTerm', 'Failed to copy shared uri to cache: %{public}s', msg);
    return null;
  } finally {
    if (srcFd >= 0) {
      try { fileIo.closeSync(srcFd); } catch { /* ignore */ }
    }
    if (dstFd >= 0) {
      try { fileIo.closeSync(dstFd); } catch { /* ignore */ }
    }
  }
}

function isImageUtdOrName(utd: string, name: string): boolean {
  const lowerUtd = utd.toLowerCase();
  if (lowerUtd.includes('image') || lowerUtd.includes('jpeg') || lowerUtd.includes('png') || lowerUtd.includes('webp')) {
    return true;
  }
  return /\.(png|jpe?g|gif|webp|bmp|heic|svg)$/i.test(name);
}

function publishPendingSystemShare(entries: PendingSystemShareEntry[]): void {
  if (entries.length === 0) return;
  AppStorage.setOrCreate(PENDING_SYSTEM_SHARE_KEY, JSON.stringify(entries));
  const prevEpoch = AppStorage.get<number>(SYSTEM_SHARE_EPOCH_KEY) ?? 0;
  AppStorage.setOrCreate(SYSTEM_SHARE_EPOCH_KEY, prevEpoch + 1);
  hilog.info(0x0000, 'ZTerm', 'Captured %{public}d incoming system share item(s)', entries.length);
}

function captureIncomingSystemShare(want: Want, context: common.UIAbilityContext): void {
  const isSendAction = want.action === 'ohos.want.action.sendData';
  const hasUri = typeof want.uri === 'string' && want.uri.length > 0;
  const streamParam = want.parameters?.['ability.params.stream'];
  if (!isSendAction && !hasUri && !streamParam) {
    return;
  }

  const collectFallback = (): void => {
    const entries: PendingSystemShareEntry[] = [];
    const uris: string[] = [];
    if (hasUri && want.uri) uris.push(want.uri);
    if (Array.isArray(streamParam)) {
      for (let i = 0; i < streamParam.length; i++) {
        const val = streamParam[i];
        if (typeof val === 'string' && val.length > 0 && !uris.includes(val)) {
          uris.push(val);
        }
      }
    } else if (typeof streamParam === 'string' && streamParam.length > 0 && !uris.includes(streamParam)) {
      uris.push(streamParam);
    }
    const wantType = typeof want.type === 'string' ? want.type : '';
    for (let i = 0; i < uris.length; i++) {
      const uri = uris[i];
      const name = extractNameFromUri(uri);
      const copied = copyShareUriToCache(context, uri, name);
      if (copied) {
        const asImage = isImageUtdOrName(wantType, name);
        entries.push({
          kind: asImage ? 'image' : 'file',
          cachePath: copied.cachePath,
          name,
          mimeType: wantType.length > 0 ? wantType : (asImage ? 'image/png' : 'application/octet-stream'),
          size: copied.size,
        });
      }
    }
    const sharedText = want.parameters?.['ohos.want.param.text'] ?? want.parameters?.['text'];
    if (entries.length === 0 && typeof sharedText === 'string' && sharedText.length > 0) {
      entries.push({ kind: 'text', text: sharedText });
    }
    publishPendingSystemShare(entries);
  };

  systemShare.getSharedData(want).then((data) => {
    const records = data.getRecords();
    const entries: PendingSystemShareEntry[] = [];
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (rec.uri && rec.uri.length > 0) {
        const name = extractNameFromUri(rec.uri, rec.title);
        const copied = copyShareUriToCache(context, rec.uri, name);
        if (copied) {
          const utd = rec.utd ?? '';
          const asImage = isImageUtdOrName(utd, name);
          entries.push({
            kind: asImage ? 'image' : 'file',
            cachePath: copied.cachePath,
            name,
            mimeType: asImage ? 'image/png' : 'application/octet-stream',
            size: copied.size,
          });
        }
      } else if (rec.content && rec.content.length > 0) {
        entries.push({ kind: 'text', text: rec.content });
      }
    }
    if (entries.length > 0) {
      publishPendingSystemShare(entries);
    } else {
      collectFallback();
    }
  }).catch(() => {
    collectFallback();
  });
}

function storeIncomingContinuation(want: Want, launchParam: AbilityConstant.LaunchParam): void {
  if (launchParam.launchReason !== AbilityConstant.LaunchReason.CONTINUATION) {
    return;
  }
  const raw = want.parameters?.[CONTINUATION_PARAM_KEY];
  if (typeof raw === 'string' && raw.length > 0) {
    const sourceDevice = want.parameters?.[CONTINUATION_SOURCE_DEVICE_KEY];
    const sourceLabel = typeof sourceDevice === 'string' && sourceDevice.length > 0 ? sourceDevice : 'unknown';
    AppStorage.setOrCreate(CONTINUATION_SOURCE_DEVICE_KEY, sourceLabel);
    AppStorage.setOrCreate(PENDING_CONTINUATION_KEY, raw);
    const prevEpoch = AppStorage.get<number>(CONTINUATION_EPOCH_KEY) ?? 0;
    AppStorage.setOrCreate(CONTINUATION_EPOCH_KEY, prevEpoch + 1);
    hilog.info(0x0000, 'ZTerm', 'Continuation received from %{public}s to %{public}s', sourceLabel, deviceInfo.deviceType);
  }
}

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    this.context.setMissionContinueState(AbilityConstant.ContinueState.ACTIVE).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot activate continuation state: %{public}s', error.message);
    });
    storeIncomingContinuation(want, launchParam);
    captureIncomingSystemShare(want, this.context);
    if (launchParam.launchReason === AbilityConstant.LaunchReason.CONTINUATION) {
      this.context.restoreWindowStage(new LocalStorage());
    }
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    this.context.setMissionContinueState(AbilityConstant.ContinueState.ACTIVE).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot refresh continuation state: %{public}s', error.message);
    });
    storeIncomingContinuation(want, launchParam);
    captureIncomingSystemShare(want, this.context);
  }

  onContinue(wantParam: Record<string, Object>): AbilityConstant.OnContinueResult {
    // ArkWeb is a single-page shell whose route/workspace restores from ztermContinuation.
    wantParam[wantConstant.Params.SUPPORT_CONTINUE_PAGE_STACK_KEY] = false;
    wantParam[CONTINUATION_SOURCE_DEVICE_KEY] = deviceInfo.deviceType;
    const snapshot = AppStorage.get<string>(CONTINUATION_STATE_KEY);
    if (typeof snapshot === 'string' && snapshot.length > 0) {
      wantParam[CONTINUATION_PARAM_KEY] = snapshot;
    }
    hilog.info(0x0000, 'ZTerm', 'Continuation requested from source device=%{public}s', deviceInfo.deviceType);
    return AbilityConstant.OnContinueResult.AGREE;
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (error) => {
      if (error.code) {
        hilog.error(0x0000, 'ZTerm', 'Cannot load ZTerm page: %{public}d %{public}s', error.code, error.message);
        return;
      }
      windowStage.getMainWindow((winErr, mainWindow) => {
        if (winErr.code) {
          hilog.warn(0x0000, 'ZTerm', 'Cannot inspect main window: %{public}d %{public}s', winErr.code, winErr.message);
          return;
        }
        mainWindow.setPreferredOrientation(window.Orientation.FOLLOW_DESKTOP).catch((oriErr: Error) => {
          hilog.warn(0x0000, 'ZTerm', 'Cannot set FOLLOW_DESKTOP orientation: %{public}s', oriErr.message);
        });
        mainWindow.enableLandscapeMultiWindow().catch((mwErr: Error) => {
          hilog.warn(0x0000, 'ZTerm', 'Cannot enable landscape multi-window: %{public}s', mwErr.message);
        });
      });
    });
  }

  onWindowStageRestore(windowStage: window.WindowStage): void {
    this.onWindowStageCreate(windowStage);
  }

  onForeground(): void {
    const previous = AppStorage.get<number>(ABILITY_FOREGROUND_EPOCH_KEY) ?? 0;
    AppStorage.setOrCreate(ABILITY_IN_FOREGROUND_KEY, true);
    AppStorage.setOrCreate(ABILITY_FOREGROUND_EPOCH_KEY, previous + 1);
    backgroundConnectionTaskCoordinator.warmUp(this.context);
    backgroundConnectionTaskCoordinator.sync(this.context);
  }

  onBackground(): void {
    AppStorage.setOrCreate(ABILITY_IN_FOREGROUND_KEY, false);
    backgroundConnectionTaskCoordinator.sync(this.context);
  }
}
