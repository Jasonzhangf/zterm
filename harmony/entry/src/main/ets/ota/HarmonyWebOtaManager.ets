import { http } from '@kit.NetworkKit';
import { zlib } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { fileIo } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { util } from '@kit.ArkTS';

import {
  ALLOWED_ASSET_PATTERN,
  DEFAULT_MANIFEST_URL,
  FOREGROUND_CHECK_COOLDOWN_MS,
  LAUNCH_CHECK_DELAY_MS,
  MAX_BOOT_FAILURES,
  PROGRESS_THROTTLE_MS,
  SHA256_CHUNK_BYTES,
  decideAssetServePolicy,
  decideAutoCheckAction,
  decideBootReconcileAction,
  decideManifestCheckOutcome,
  decideRollbackTarget,
  decideStageGateAction,
  isManifestPayloadValid,
  resolveDownloadUrlMode,
  resolveEffectiveOtaSource,
  type OtaAutoCheckAction,
  type OtaBootReconcileAction,
  type OtaDownloadUrlMode,
  type OtaManifestCheckOutcome,
  type OtaStageGateAction,
} from '../policy/HarmonyWebOtaPolicy';

const HILOG_TAG = 'ZTermHarmonyOta';
const HILOG_DOMAIN = 0x0000;

export interface OtaManifest {
  versionName: string;
  versionCode: number;
  buildNumber: number;
  zipUrl: string;
  sha256: string;
  size: number;
  publishedAt: string;
  notes: string[];
}

interface BundledWebMeta {
  versionName: string;
  versionCode: number;
  buildNumber: number;
}

interface OtaState {
  activeVersionCode: number;
  activeVersionName: string;
  activeDir: string;
  previousVersionCode: number;
  previousVersionName: string;
  previousDir: string;
  pendingVerifyVersionCode: number;
  pendingVerifyFailures: number;
  lastCheckedAt: number;
  lastError: string;
  manifestUrl: string;
  autoCheck: boolean;
}

export interface OtaStatus {
  bundledVersionCode: number;
  bundledVersionName: string;
  activeVersionCode: number;
  activeVersionName: string;
  effectiveVersionCode: number;
  effectiveVersionName: string;
  source: string;
  canRollback: boolean;
  previousVersionCode: number;
  previousVersionName: string;
  manifestUrl: string;
  autoCheck: boolean;
  checking: boolean;
  downloading: boolean;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  readyVersionCode: number;
  readyVersionName: string;
  availableManifest: OtaManifest | null;
  lastCheckedAt: number;
  lastError: string;
}

export interface HarmonyOtaJsProxy {
  getStatusJson: () => string;
  setManifestUrl: (url: string) => void;
  setAutoCheck: (enabled: boolean) => void;
  checkForUpdates: (autoDownload: boolean) => void;
  downloadAvailableUpdate: () => void;
  applyReadyUpdate: () => void;
  rollbackToPrevious: () => void;
  confirmBootHealthy: () => void;
}

function formatArkError(error: Object): string {
  const errObj = error instanceof Error ? error : null;
  const record = error as Record<string, Object>;
  const rawCode = record['code'];
  const rawMessage = record['message'];
  const hasCode = typeof rawCode === 'number' || typeof rawCode === 'string';
  const codePart = hasCode ? String(rawCode) : '';
  const msgPart = typeof rawMessage === 'string' && rawMessage.length > 0 ? rawMessage : '';
  const rawString = String(error);
  const jsonFallback = rawString === '[object Object]' ? (JSON.stringify(error) || '未知错误') : rawString;
  return errObj !== null && errObj.message.length > 0
    ? errObj.message
    : codePart.length > 0 && msgPart.length > 0
      ? `[${codePart}] ${msgPart}`
      : msgPart.length > 0
        ? msgPart
        : codePart.length > 0
          ? `错误码 ${codePart}`
          : jsonFallback;
}

function defaultState(): OtaState {
  return {
    activeVersionCode: 0,
    activeVersionName: '',
    activeDir: '',
    previousVersionCode: 0,
    previousVersionName: '',
    previousDir: '',
    pendingVerifyVersionCode: 0,
    pendingVerifyFailures: 0,
    lastCheckedAt: 0,
    lastError: '',
    manifestUrl: DEFAULT_MANIFEST_URL,
    autoCheck: true,
  };
}

function bytesToHex(bytes: Uint8Array): string {
  const hexChars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += hexChars.charAt((b >> 4) & 0x0f);
    out += hexChars.charAt(b & 0x0f);
  }
  return out;
}

function parseManifest(raw: string): OtaManifest | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, Object>;
    if (!parsed) return null;
    const versionName = typeof parsed['versionName'] === 'string' ? (parsed['versionName'] as string).trim() : '';
    const versionCode = typeof parsed['versionCode'] === 'number' ? (parsed['versionCode'] as number) : 0;
    const buildNumber = typeof parsed['buildNumber'] === 'number' ? (parsed['buildNumber'] as number) : 0;
    const zipUrl = typeof parsed['zipUrl'] === 'string' ? (parsed['zipUrl'] as string).trim() : '';
    const sha256 = typeof parsed['sha256'] === 'string' ? (parsed['sha256'] as string).trim().toLowerCase() : '';
    const size = typeof parsed['size'] === 'number' ? (parsed['size'] as number) : 0;
    const publishedAt = typeof parsed['publishedAt'] === 'string' ? (parsed['publishedAt'] as string) : '';
    const rawNotes = parsed['notes'];
    const notes: string[] = [];
    if (Array.isArray(rawNotes)) {
      for (let i = 0; i < rawNotes.length; i++) {
        const entry: Object = rawNotes[i] as Object;
        if (typeof entry === 'string') {
          notes.push(entry);
        }
      }
    }
    if (!isManifestPayloadValid({ versionName, versionCode, zipUrl, sha256 })) {
      return null;
    }
    return {
      versionName,
      versionCode,
      buildNumber,
      zipUrl,
      sha256,
      size,
      publishedAt,
      notes,
    };
  } catch {
    return null;
  }
}

function resolveDownloadUrl(manifestUrl: string, zipUrl: string): string {
  const cleanManifest = manifestUrl.split('?')[0];
  const lastSlash = cleanManifest.lastIndexOf('/');
  const baseDir = lastSlash >= 0 ? cleanManifest.slice(0, lastSlash + 1) : '';
  const mode: OtaDownloadUrlMode = resolveDownloadUrlMode({ zipUrl, hasBaseSlash: lastSlash >= 0 });
  const resolvers = new Map<OtaDownloadUrlMode, string>([
    ['AS_IS', zipUrl],
    ['JOIN_TRIM_LEADING_SLASH', baseDir + zipUrl.slice(1)],
    ['JOIN_DIRECT', baseDir + zipUrl],
  ]);
  return resolvers.get(mode) ?? baseDir + zipUrl;
}

function removePathSafe(targetPath: string): void {
  try {
    if (!fileIo.accessSync(targetPath)) return;
    const stat = fileIo.statSync(targetPath);
    if (stat.isDirectory()) {
      fileIo.rmdirSync(targetPath);
    } else {
      fileIo.unlinkSync(targetPath);
    }
  } catch {
    // Best-effort cleanup.
  }
}

function ensureDir(dirPath: string): void {
  try {
    if (!fileIo.accessSync(dirPath)) {
      fileIo.mkdirSync(dirPath, true);
    }
  } catch {
    fileIo.mkdirSync(dirPath, true);
  }
}

function dirHasIndexHtml(dirPath: string): boolean {
  try {
    const indexPath = dirPath + '/index.html';
    if (!fileIo.accessSync(indexPath)) return false;
    const stat = fileIo.statSync(indexPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export class HarmonyWebOtaManager {
  private baseDir: string = '';
  private statePath: string = '';
  private state: OtaState = defaultState();
  private bundledMeta: BundledWebMeta = { versionName: '', versionCode: 0, buildNumber: 0 };
  private runJs: ((script: string) => void) | null = null;
  private reloadWeb: (() => void) | null = null;
  private checking: boolean = false;
  private downloading: boolean = false;
  private downloadedBytes: number = 0;
  private totalBytes: number = 0;
  private readyVersionCode: number = 0;
  private readyVersionName: string = '';
  private availableManifest: OtaManifest | null = null;
  private lastForegroundCheckAt: number = 0;
  private lastProgressNotifyAt: number = 0;
  private launchTimerId: number = -1;
  private disposed: boolean = false;

  init(context: common.UIAbilityContext): void {
    this.disposed = false;
    this.baseDir = context.filesDir + '/web-ota';
    this.statePath = this.baseDir + '/state.json';
    ensureDir(this.baseDir);
    this.bundledMeta = this.readBundledMeta(context);
    this.state = this.loadState();
    this.reconcileOnBoot();
    hilog.info(
      HILOG_DOMAIN,
      HILOG_TAG,
      'init bundled=%{public}s/%{public}d active=%{public}s/%{public}d pendingVerify=%{public}d',
      this.bundledMeta.versionName,
      this.bundledMeta.versionCode,
      this.state.activeVersionName,
      this.state.activeVersionCode,
      this.state.pendingVerifyVersionCode,
    );
  }

  bind(runJs: (script: string) => void, reloadWeb: () => void): void {
    this.runJs = runJs;
    this.reloadWeb = reloadWeb;
    this.notifyWeb();
  }

  dispose(): void {
    this.disposed = true;
    if (this.launchTimerId >= 0) {
      clearTimeout(this.launchTimerId);
      this.launchTimerId = -1;
    }
    this.runJs = null;
    this.reloadWeb = null;
  }

  private readBundledMeta(context: common.UIAbilityContext): BundledWebMeta {
    try {
      const bytes = context.resourceManager.getRawFileContentSync('web/web-meta.json');
      const decoder = util.TextDecoder.create('utf-8');
      const text = decoder.decodeToString(bytes);
      const parsed = JSON.parse(text) as Record<string, Object>;
      return {
        versionName: typeof parsed['versionName'] === 'string' ? (parsed['versionName'] as string) : '',
        versionCode: typeof parsed['versionCode'] === 'number' ? (parsed['versionCode'] as number) : 0,
        buildNumber: typeof parsed['buildNumber'] === 'number' ? (parsed['buildNumber'] as number) : 0,
      };
    } catch {
      return { versionName: '', versionCode: 0, buildNumber: 0 };
    }
  }

  private loadState(): OtaState {
    try {
      if (!fileIo.accessSync(this.statePath)) {
        return defaultState();
      }
      const stat = fileIo.statSync(this.statePath);
      if (stat.size <= 0 || stat.size > 64 * 1024) {
        return defaultState();
      }
      const file = fileIo.openSync(this.statePath, fileIo.OpenMode.READ_ONLY);
      try {
        const buffer = new ArrayBuffer(stat.size);
        fileIo.readSync(file.fd, buffer);
        const decoder = util.TextDecoder.create('utf-8');
        const parsed = JSON.parse(decoder.decodeToString(new Uint8Array(buffer))) as Record<string, Object>;
        const next = defaultState();
        next.activeVersionCode = typeof parsed['activeVersionCode'] === 'number' ? (parsed['activeVersionCode'] as number) : 0;
        next.activeVersionName = typeof parsed['activeVersionName'] === 'string' ? (parsed['activeVersionName'] as string) : '';
        next.activeDir = typeof parsed['activeDir'] === 'string' ? (parsed['activeDir'] as string) : '';
        next.previousVersionCode = typeof parsed['previousVersionCode'] === 'number' ? (parsed['previousVersionCode'] as number) : 0;
        next.previousVersionName = typeof parsed['previousVersionName'] === 'string' ? (parsed['previousVersionName'] as string) : '';
        next.previousDir = typeof parsed['previousDir'] === 'string' ? (parsed['previousDir'] as string) : '';
        next.pendingVerifyVersionCode = typeof parsed['pendingVerifyVersionCode'] === 'number' ? (parsed['pendingVerifyVersionCode'] as number) : 0;
        next.pendingVerifyFailures = typeof parsed['pendingVerifyFailures'] === 'number' ? (parsed['pendingVerifyFailures'] as number) : 0;
        next.lastCheckedAt = typeof parsed['lastCheckedAt'] === 'number' ? (parsed['lastCheckedAt'] as number) : 0;
        next.lastError = typeof parsed['lastError'] === 'string' ? (parsed['lastError'] as string) : '';
        const savedUrl = typeof parsed['manifestUrl'] === 'string' ? (parsed['manifestUrl'] as string).trim() : '';
        next.manifestUrl = savedUrl.startsWith('https://') || savedUrl.startsWith('http://') ? savedUrl : DEFAULT_MANIFEST_URL;
        next.autoCheck = typeof parsed['autoCheck'] === 'boolean' ? (parsed['autoCheck'] as boolean) : true;
        return next;
      } finally {
        fileIo.closeSync(file);
      }
    } catch {
      return defaultState();
    }
  }

  private saveState(): void {
    if (!this.baseDir || !this.statePath) return;
    ensureDir(this.baseDir);
    const tmpPath = this.statePath + '.tmp';
    try {
      const encoder = new util.TextEncoder();
      const encoded = encoder.encodeInto(JSON.stringify(this.state));
      const file = fileIo.openSync(
        tmpPath,
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC,
      );
      try {
        fileIo.writeSync(file.fd, encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength));
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmpPath, this.statePath);
    } catch (error) {
      hilog.error(HILOG_DOMAIN, HILOG_TAG, 'saveState failed: %{public}s', String(error));
    }
  }

  private reconcileOnBoot(): void {
    const action: OtaBootReconcileAction = decideBootReconcileAction({
      bundledVersionCode: this.bundledMeta.versionCode,
      activeVersionCode: this.state.activeVersionCode,
      hasActiveDir: this.state.activeDir.length > 0,
      activeDirHasIndex: this.state.activeDir.length > 0 && dirHasIndexHtml(this.baseDir + '/' + this.state.activeDir),
      pendingVerifyVersionCode: this.state.pendingVerifyVersionCode,
      pendingVerifyFailures: this.state.pendingVerifyFailures,
      maxBootFailures: MAX_BOOT_FAILURES,
    });
    const clearActiveState = (): void => {
      this.state.activeDir = '';
      this.state.activeVersionCode = 0;
      this.state.activeVersionName = '';
      this.state.pendingVerifyVersionCode = 0;
      this.state.pendingVerifyFailures = 0;
      this.saveState();
    };
    const handlers = new Map<OtaBootReconcileAction, () => void>([
      ['CLEAR_BUNDLED_SUPERSEDED', clearActiveState],
      ['CLEAR_MISSING_ACTIVE_DIR', clearActiveState],
      ['ROLLBACK_BOOT_LOOP', (): void => {
        this.state.pendingVerifyFailures += 1;
        hilog.warn(
          HILOG_DOMAIN,
          HILOG_TAG,
          'rolling back unverified OTA %{public}s after %{public}d boot failures',
          this.state.activeVersionName,
          this.state.pendingVerifyFailures,
        );
        this.applyRollbackState('检测到启动异常，已自动回滚到上一版本');
      }],
      ['RECORD_BOOT_ATTEMPT', (): void => {
        this.state.pendingVerifyFailures += 1;
        this.saveState();
      }],
      ['KEEP_ACTIVE', (): void => {}],
    ]);
    handlers.get(action)?.();
  }

  private applyRollbackState(errorMessage: string): void {
    const rollback = decideRollbackTarget({
      hasActiveDir: this.state.activeDir.length > 0,
      hasValidPreviousDir:
        this.state.previousDir.length > 0 &&
        dirHasIndexHtml(this.baseDir + '/' + this.state.previousDir),
      bundledVersionCode: this.bundledMeta.versionCode,
    });
    const restorePrev = rollback.target === 'RESTORE_PREVIOUS';
    this.state.activeDir = restorePrev ? this.state.previousDir : '';
    this.state.activeVersionCode = restorePrev ? this.state.previousVersionCode : 0;
    this.state.activeVersionName = restorePrev ? this.state.previousVersionName : '';
    this.state.previousDir = '';
    this.state.previousVersionCode = 0;
    this.state.previousVersionName = '';
    this.state.pendingVerifyVersionCode = 0;
    this.state.pendingVerifyFailures = 0;
    this.readyVersionCode = 0;
    this.readyVersionName = '';
    this.state.lastError = errorMessage;
    this.saveState();
  }

  private effectiveSource() {
    return resolveEffectiveOtaSource({
      activeVersionCode: this.state.activeVersionCode,
      bundledVersionCode: this.bundledMeta.versionCode,
      hasActiveName: this.state.activeVersionName.length > 0,
      hasActiveDir: this.state.activeDir.length > 0,
    });
  }

  private effectiveVersionCode(): number {
    return this.effectiveSource().useActiveCode
      ? this.state.activeVersionCode
      : this.bundledMeta.versionCode;
  }

  private effectiveVersionName(): string {
    return this.effectiveSource().useActiveName
      ? this.state.activeVersionName
      : this.bundledMeta.versionName;
  }

  private canRollback(): boolean {
    return decideRollbackTarget({
      hasActiveDir: this.state.activeDir.length > 0,
      hasValidPreviousDir:
        this.state.previousDir.length > 0 &&
        dirHasIndexHtml(this.baseDir + '/' + this.state.previousDir),
      bundledVersionCode: this.bundledMeta.versionCode,
    }).canRollback;
  }

  tryServeAsset(path: string, mime: string): WebResourceResponse | null {
    const decision = decideAssetServePolicy({
      hasActiveDir: this.state.activeDir.length > 0,
      hasBaseDir: this.baseDir.length > 0,
      hasTraversal: path.indexOf('..') >= 0,
      matchesAllowedPattern: ALLOWED_ASSET_PATTERN.test(path),
      path,
    });
    if (!decision.allow) return null;
    const filePath = this.baseDir + '/' + this.state.activeDir + '/' + path;
    try {
      if (!fileIo.accessSync(filePath)) return null;
      const stat = fileIo.statSync(filePath);
      if (!stat.isFile() || stat.size < 0) return null;
      const file = fileIo.openSync(filePath, fileIo.OpenMode.READ_ONLY);
      try {
        const buffer = new ArrayBuffer(stat.size);
        if (stat.size > 0) {
          fileIo.readSync(file.fd, buffer);
        }
        const response = new WebResourceResponse();
        response.setResponseCode(200);
        response.setReasonMessage('OK');
        response.setResponseMimeType(mime);
        if (decision.noStore) {
          response.setResponseHeader([
            { headerKey: 'Cache-Control', headerValue: 'no-store' },
          ]);
        }
        response.setResponseData(buffer);
        return response;
      } finally {
        fileIo.closeSync(file);
      }
    } catch {
      return null;
    }
  }

  getStatus(): OtaStatus {
    const effective = this.effectiveSource();
    const usingOta = effective.source === 'ota';
    const percent = this.totalBytes > 0
      ? Math.min(100, Math.round((this.downloadedBytes * 100) / this.totalBytes))
      : 0;
    return {
      bundledVersionCode: this.bundledMeta.versionCode,
      bundledVersionName: this.bundledMeta.versionName,
      activeVersionCode: this.state.activeVersionCode,
      activeVersionName: this.state.activeVersionName,
      effectiveVersionCode: this.effectiveVersionCode(),
      effectiveVersionName: this.effectiveVersionName(),
      source: usingOta ? 'ota' : 'bundled',
      canRollback: this.canRollback(),
      previousVersionCode: usingOta ? this.state.previousVersionCode : 0,
      previousVersionName: usingOta ? this.state.previousVersionName : '',
      manifestUrl: this.state.manifestUrl,
      autoCheck: this.state.autoCheck,
      checking: this.checking,
      downloading: this.downloading,
      downloadedBytes: this.downloadedBytes,
      totalBytes: this.totalBytes,
      percent,
      readyVersionCode: this.readyVersionCode,
      readyVersionName: this.readyVersionName,
      availableManifest: this.availableManifest,
      lastCheckedAt: this.state.lastCheckedAt,
      lastError: this.state.lastError,
    };
  }

  getStatusJson(): string {
    return JSON.stringify(this.getStatus());
  }

  private notifyWeb(): void {
    if (this.disposed || !this.runJs) return;
    const encoded = JSON.stringify(this.getStatusJson());
    this.runJs(`window.ZTermHarmonyOtaCallback && window.ZTermHarmonyOtaCallback(${encoded})`);
  }

  setManifestUrl(url: string): void {
    if (typeof url !== 'string') return;
    const trimmed = url.trim();
    if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) return;
    if (trimmed === this.state.manifestUrl) return;
    this.state.manifestUrl = trimmed;
    this.saveState();
    this.notifyWeb();
  }

  setAutoCheck(enabled: boolean): void {
    this.state.autoCheck = Boolean(enabled);
    this.saveState();
    this.notifyWeb();
  }

  scheduleAutoCheck(reason: string): void {
    const now = Date.now();
    const action: OtaAutoCheckAction = decideAutoCheckAction({
      disposed: this.disposed,
      autoCheck: this.state.autoCheck,
      reason,
      elapsedSinceForegroundCheckMs: now - this.lastForegroundCheckAt,
      cooldownMs: FOREGROUND_CHECK_COOLDOWN_MS,
    });
    const handlers = new Map<OtaAutoCheckAction, () => void>([
      ['SKIP', (): void => {}],
      ['SCHEDULE_LAUNCH_DELAY', (): void => {
        if (this.launchTimerId >= 0) {
          clearTimeout(this.launchTimerId);
        }
        this.launchTimerId = setTimeout(() => {
          this.launchTimerId = -1;
          if (!this.disposed && this.state.autoCheck) {
            this.checkForUpdates(true);
          }
        }, LAUNCH_CHECK_DELAY_MS);
      }],
      ['CHECK_IMMEDIATE', (): void => {
        this.lastForegroundCheckAt = now;
        this.checkForUpdates(true);
      }],
    ]);
    handlers.get(action)?.();
  }

  checkForUpdates(autoDownload: boolean): void {
    if (this.checking || this.downloading || this.disposed) return;
    this.checking = true;
    this.state.lastError = '';
    this.notifyWeb();
    void this.runCheck(autoDownload);
  }

  private async runCheck(autoDownload: boolean): Promise<void> {
    const httpClient = http.createHttp();
    try {
      const response = await httpClient.request(this.state.manifestUrl, {
        method: http.RequestMethod.GET,
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 15_000,
        readTimeout: 15_000,
      });
      this.state.lastCheckedAt = Date.now();
      const raw = typeof response.result === 'string' ? response.result : String(response.result);
      const manifest = response.responseCode >= 200 && response.responseCode < 300 ? parseManifest(raw) : null;
      const currentCode = this.effectiveVersionCode();
      const outcome: OtaManifestCheckOutcome = decideManifestCheckOutcome({
        statusCode: response.responseCode,
        manifestValid: manifest !== null,
        manifestVersionCode: manifest ? manifest.versionCode : 0,
        currentVersionCode: currentCode,
        autoDownload,
        alreadyReady: manifest !== null && this.readyVersionCode === manifest.versionCode,
      });
      const handlers = new Map<OtaManifestCheckOutcome, () => Promise<void>>([
        ['HTTP_ERROR', async (): Promise<void> => {
          this.state.lastError = `检查更新失败 (HTTP ${response.responseCode})`;
          this.saveState();
        }],
        ['INVALID_MANIFEST', async (): Promise<void> => {
          this.state.lastError = '更新清单格式无效';
          this.saveState();
        }],
        ['AVAILABLE_AUTO_DOWNLOAD', async (): Promise<void> => {
          const available = manifest as OtaManifest;
          hilog.info(
            HILOG_DOMAIN,
            HILOG_TAG,
            'checked manifest=%{public}s/%{public}d current=%{public}d',
            available.versionName,
            available.versionCode,
            currentCode,
          );
          this.availableManifest = available;
          this.state.lastError = '';
          this.saveState();
          this.checking = false;
          this.notifyWeb();
          await this.runDownloadAndStage(available);
        }],
        ['AVAILABLE_NOTIFY_ONLY', async (): Promise<void> => {
          const available = manifest as OtaManifest;
          hilog.info(
            HILOG_DOMAIN,
            HILOG_TAG,
            'checked manifest=%{public}s/%{public}d current=%{public}d',
            available.versionName,
            available.versionCode,
            currentCode,
          );
          this.availableManifest = available;
          this.state.lastError = '';
          this.saveState();
        }],
        ['UP_TO_DATE', async (): Promise<void> => {
          this.availableManifest = null;
          this.state.lastError = '';
          this.saveState();
        }],
      ]);
      const handler = handlers.get(outcome);
      void (handler && await handler());
    } catch (error) {
      this.state.lastError = `检查更新失败: ${formatArkError(error as Object)}`;
      hilog.warn(HILOG_DOMAIN, HILOG_TAG, '%{public}s', this.state.lastError);
      this.saveState();
    } finally {
      httpClient.destroy();
      this.checking = false;
      this.notifyWeb();
    }
  }

  downloadAvailableUpdate(): void {
    if (this.downloading || this.disposed) return;
    if (!this.availableManifest) return;
    void this.runDownloadAndStage(this.availableManifest);
  }

  private async runDownloadAndStage(manifest: OtaManifest): Promise<void> {
    if (this.downloading || this.disposed) return;
    this.downloading = true;
    this.downloadedBytes = 0;
    this.totalBytes = manifest.size > 0 ? manifest.size : 0;
    this.state.lastError = '';
    this.notifyWeb();

    const tmpZip = this.baseDir + '/download-' + String(manifest.versionCode) + '.zip.tmp';
    const stageDir = this.baseDir + '/stage-' + String(manifest.versionCode);
    const targetDirName = 'v-' + String(manifest.versionCode);
    const targetDir = this.baseDir + '/' + targetDirName;
    removePathSafe(tmpZip);
    removePathSafe(stageDir);

    const resolvedUrl = resolveDownloadUrl(this.state.manifestUrl, manifest.zipUrl);
    const httpClient = http.createHttp();
    let outFile: fileIo.File | null = null;
    try {
      outFile = fileIo.openSync(
        tmpZip,
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC,
      );
      const openedFile = outFile;
      httpClient.on('headersReceive', (header: Object) => {
        const record = header as Record<string, Object>;
        const rawLen = record['content-length'] ?? record['Content-Length'];
        if (typeof rawLen === 'string') {
          const parsed = Number.parseInt(rawLen, 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            this.totalBytes = parsed;
          }
        }
      });
      httpClient.on('dataReceive', (chunk: ArrayBuffer) => {
        fileIo.writeSync(openedFile.fd, chunk);
        this.downloadedBytes += chunk.byteLength;
        const now = Date.now();
        if (now - this.lastProgressNotifyAt >= PROGRESS_THROTTLE_MS) {
          this.lastProgressNotifyAt = now;
          this.notifyWeb();
        }
      });
      const statusCode = await httpClient.requestInStream(resolvedUrl, {
        method: http.RequestMethod.GET,
        connectTimeout: 20_000,
        readTimeout: 60_000,
      });
      fileIo.fsyncSync(openedFile.fd);
      fileIo.closeSync(openedFile);
      outFile = null;

      const httpOk = statusCode >= 200 && statusCode < 300;
      const actualSha = httpOk ? await this.computeFileSha256Async(tmpZip) : '';
      const shaMatches = httpOk && actualSha === manifest.sha256.toLowerCase();
      if (shaMatches) {
        ensureDir(stageDir);
        await zlib.decompressFile(tmpZip, stageDir);
      }
      const stageHasIndexHtml = shaMatches && dirHasIndexHtml(stageDir);
      const gateAction: OtaStageGateAction = decideStageGateAction({
        statusCode,
        shaMatches,
        stageHasIndexHtml,
      });
      const gateHandlers = new Map<OtaStageGateAction, () => void>([
        ['HTTP_ERROR', (): void => {
          removePathSafe(tmpZip);
          this.state.lastError = `下载更新失败 (HTTP ${statusCode})`;
          this.saveState();
        }],
        ['SHA_MISMATCH', (): void => {
          removePathSafe(tmpZip);
          this.state.lastError = '更新包 SHA-256 校验失败';
          hilog.error(
            HILOG_DOMAIN,
            HILOG_TAG,
            'sha256 mismatch expected=%{public}s actual=%{public}s',
            manifest.sha256,
            actualSha,
          );
          this.saveState();
        }],
        ['MISSING_INDEX_HTML', (): void => {
          removePathSafe(stageDir);
          removePathSafe(tmpZip);
          this.state.lastError = '更新包缺少 index.html';
          this.saveState();
        }],
        ['ACTIVATE', (): void => {
          removePathSafe(targetDir);
          fileIo.renameSync(stageDir, targetDir);
          removePathSafe(tmpZip);

          this.state.previousDir = this.state.activeDir;
          this.state.previousVersionCode = this.state.activeVersionCode;
          this.state.previousVersionName = this.state.activeVersionName;
          this.state.activeDir = targetDirName;
          this.state.activeVersionCode = manifest.versionCode;
          this.state.activeVersionName = manifest.versionName;
          this.state.pendingVerifyVersionCode = manifest.versionCode;
          this.state.pendingVerifyFailures = 0;
          this.state.lastError = '';
          this.readyVersionCode = manifest.versionCode;
          this.readyVersionName = manifest.versionName;
          this.availableManifest = null;
          this.saveState();
          hilog.info(
            HILOG_DOMAIN,
            HILOG_TAG,
            'staged and activated OTA %{public}s/%{public}d',
            manifest.versionName,
            manifest.versionCode,
          );
        }],
      ]);
      gateHandlers.get(gateAction)?.();
    } catch (error) {
      if (outFile !== null) {
        try {
          fileIo.closeSync(outFile);
        } catch {
          // ignore
        }
      }
      removePathSafe(stageDir);
      removePathSafe(tmpZip);
      this.state.lastError = `更新失败: ${formatArkError(error as Object)}`;
      hilog.error(HILOG_DOMAIN, HILOG_TAG, '%{public}s', this.state.lastError);
      this.saveState();
    } finally {
      httpClient.off('headersReceive');
      httpClient.off('dataReceive');
      httpClient.destroy();
      this.downloading = false;
      this.notifyWeb();
    }
  }

  private async computeFileSha256Async(filePath: string): Promise<string> {
    const md = cryptoFramework.createMd('SHA256');
    const file = fileIo.openSync(filePath, fileIo.OpenMode.READ_ONLY);
    try {
      const buffer = new ArrayBuffer(SHA256_CHUNK_BYTES);
      let offset = 0;
      let chunks = 0;
      while (true) {
        const readLen = fileIo.readSync(file.fd, buffer, { offset, length: SHA256_CHUNK_BYTES });
        if (readLen <= 0) break;
        const slice = new Uint8Array(buffer.slice(0, readLen));
        md.updateSync({ data: slice });
        offset += readLen;
        chunks += 1;
        // Yield periodically so SHA-256 verification of multi-MB OTA ZIPs never blocks ArkUI frames.
        if (chunks % 4 === 0 && typeof setTimeout === 'function') {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          });
        }
      }
      const digest = md.digestSync();
      return bytesToHex(digest.data);
    } finally {
      fileIo.closeSync(file);
    }
  }

  applyReadyUpdate(): void {
    if (this.reloadWeb) {
      this.readyVersionCode = 0;
      this.readyVersionName = '';
      this.notifyWeb();
      this.reloadWeb();
    }
  }

  rollbackToPrevious(): void {
    if (!this.canRollback()) return;
    this.applyRollbackState('');
    if (this.reloadWeb) {
      this.reloadWeb();
    }
    this.notifyWeb();
  }

  confirmBootHealthy(): void {
    if (this.state.pendingVerifyVersionCode !== 0 || this.state.pendingVerifyFailures !== 0) {
      this.state.pendingVerifyVersionCode = 0;
      this.state.pendingVerifyFailures = 0;
      this.state.lastError = '';
      this.saveState();
      this.pruneOldDirs();
      hilog.info(HILOG_DOMAIN, HILOG_TAG, 'confirmed healthy boot %{public}s', this.effectiveVersionName());
    }
  }

  private pruneOldDirs(): void {
    try {
      const names = fileIo.listFileSync(this.baseDir);
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (!name.startsWith('v-')) continue;
        if (name === this.state.activeDir || name === this.state.previousDir) continue;
        removePathSafe(this.baseDir + '/' + name);
      }
    } catch {
      // Best-effort pruning.
    }
  }

  getJsProxy(): HarmonyOtaJsProxy {
    return {
      getStatusJson: (): string => this.getStatusJson(),
      setManifestUrl: (url: string): void => this.setManifestUrl(url),
      setAutoCheck: (enabled: boolean): void => this.setAutoCheck(enabled),
      checkForUpdates: (autoDownload: boolean): void => this.checkForUpdates(autoDownload),
      downloadAvailableUpdate: (): void => this.downloadAvailableUpdate(),
      applyReadyUpdate: (): void => this.applyReadyUpdate(),
      rollbackToPrevious: (): void => this.rollbackToPrevious(),
      confirmBootHealthy: (): void => this.confirmBootHealthy(),
    };
  }
}
