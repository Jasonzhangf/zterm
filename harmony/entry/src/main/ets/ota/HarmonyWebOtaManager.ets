import { http } from '@kit.NetworkKit';
import { zlib } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { fileIo } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { util } from '@kit.ArkTS';

const HILOG_TAG = 'ZTermHarmonyOta';
const HILOG_DOMAIN = 0x0000;
const DEFAULT_MANIFEST_URL = 'https://relay.codewhisper.cc:18443/relay/updates/harmony-web-latest.json';
const FOREGROUND_CHECK_COOLDOWN_MS = 300_000;
const LAUNCH_CHECK_DELAY_MS = 3_000;
const SHA256_CHUNK_BYTES = 64 * 1024;
const ALLOWED_ASSET_PATTERN = /^(index\.html|web-meta\.json|assets\/[\w.-]+\.[a-z0-9]+)$/;
const PROGRESS_THROTTLE_MS = 300;
const MAX_BOOT_FAILURES = 2;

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
    if (!versionName || !Number.isFinite(versionCode) || versionCode <= 0 || !zipUrl || sha256.length !== 64) {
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
  if (zipUrl.startsWith('https://') || zipUrl.startsWith('http://')) {
    return zipUrl;
  }
  const cleanManifest = manifestUrl.split('?')[0];
  const lastSlash = cleanManifest.lastIndexOf('/');
  if (lastSlash < 0) {
    return zipUrl;
  }
  const baseDir = cleanManifest.slice(0, lastSlash + 1);
  return zipUrl.startsWith('/') ? baseDir + zipUrl.slice(1) : baseDir + zipUrl;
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
    // Bundled HAP takes precedence if its version is equal or newer than the active OTA.
    if (
      this.bundledMeta.versionCode > 0 &&
      this.state.activeVersionCode > 0 &&
      this.bundledMeta.versionCode >= this.state.activeVersionCode
    ) {
      this.state.activeDir = '';
      this.state.activeVersionCode = 0;
      this.state.activeVersionName = '';
      this.state.pendingVerifyVersionCode = 0;
      this.state.pendingVerifyFailures = 0;
      this.saveState();
      return;
    }

    // Verify activeDir still exists on disk.
    if (this.state.activeDir && !dirHasIndexHtml(this.baseDir + '/' + this.state.activeDir)) {
      this.state.activeDir = '';
      this.state.activeVersionCode = 0;
      this.state.activeVersionName = '';
      this.state.pendingVerifyVersionCode = 0;
      this.state.pendingVerifyFailures = 0;
      this.saveState();
      return;
    }

    // Boot-loop crash protection: rollback after consecutive unconfirmed launches.
    if (
      this.state.activeDir &&
      this.state.pendingVerifyVersionCode > 0 &&
      this.state.pendingVerifyVersionCode === this.state.activeVersionCode
    ) {
      this.state.pendingVerifyFailures += 1;
      if (this.state.pendingVerifyFailures >= MAX_BOOT_FAILURES) {
        hilog.warn(
          HILOG_DOMAIN,
          HILOG_TAG,
          'rolling back unverified OTA %{public}s after %{public}d boot failures',
          this.state.activeVersionName,
          this.state.pendingVerifyFailures,
        );
        this.applyRollbackState('检测到启动异常，已自动回滚到上一版本');
        return;
      }
      this.saveState();
    }
  }

  private applyRollbackState(errorMessage: string): void {
    const canRestorePrev =
      this.state.previousDir.length > 0 &&
      dirHasIndexHtml(this.baseDir + '/' + this.state.previousDir);
    if (canRestorePrev) {
      this.state.activeDir = this.state.previousDir;
      this.state.activeVersionCode = this.state.previousVersionCode;
      this.state.activeVersionName = this.state.previousVersionName;
    } else {
      this.state.activeDir = '';
      this.state.activeVersionCode = 0;
      this.state.activeVersionName = '';
    }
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

  private effectiveVersionCode(): number {
    return this.state.activeVersionCode > this.bundledMeta.versionCode
      ? this.state.activeVersionCode
      : this.bundledMeta.versionCode;
  }

  private effectiveVersionName(): string {
    return this.state.activeVersionCode > this.bundledMeta.versionCode && this.state.activeVersionName
      ? this.state.activeVersionName
      : this.bundledMeta.versionName;
  }

  private canRollback(): boolean {
    if (this.state.activeDir.length === 0) return false;
    if (this.state.previousDir.length > 0 && dirHasIndexHtml(this.baseDir + '/' + this.state.previousDir)) {
      return true;
    }
    return this.bundledMeta.versionCode > 0;
  }

  tryServeAsset(path: string, mime: string): WebResourceResponse | null {
    if (!this.state.activeDir || !this.baseDir) return null;
    if (path.indexOf('..') >= 0 || !ALLOWED_ASSET_PATTERN.test(path)) return null;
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
        if (path === 'index.html' || path === 'web-meta.json') {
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
    const usingOta = this.state.activeVersionCode > this.bundledMeta.versionCode && this.state.activeDir.length > 0;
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
    if (this.disposed || !this.state.autoCheck) return;
    if (reason === 'launch') {
      if (this.launchTimerId >= 0) {
        clearTimeout(this.launchTimerId);
      }
      this.launchTimerId = setTimeout(() => {
        this.launchTimerId = -1;
        if (!this.disposed && this.state.autoCheck) {
          this.checkForUpdates(true);
        }
      }, LAUNCH_CHECK_DELAY_MS);
      return;
    }
    const now = Date.now();
    if (now - this.lastForegroundCheckAt < FOREGROUND_CHECK_COOLDOWN_MS) return;
    this.lastForegroundCheckAt = now;
    this.checkForUpdates(true);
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
      if (response.responseCode < 200 || response.responseCode >= 300) {
        this.state.lastError = `检查更新失败 (HTTP ${response.responseCode})`;
        this.saveState();
        return;
      }
      const raw = typeof response.result === 'string' ? response.result : String(response.result);
      const manifest = parseManifest(raw);
      if (!manifest) {
        this.state.lastError = '更新清单格式无效';
        this.saveState();
        return;
      }
      const currentCode = this.effectiveVersionCode();
      hilog.info(
        HILOG_DOMAIN,
        HILOG_TAG,
        'checked manifest=%{public}s/%{public}d current=%{public}d',
        manifest.versionName,
        manifest.versionCode,
        currentCode,
      );
      if (manifest.versionCode > currentCode) {
        this.availableManifest = manifest;
        this.state.lastError = '';
        this.saveState();
        if (autoDownload && this.readyVersionCode !== manifest.versionCode) {
          this.checking = false;
          this.notifyWeb();
          await this.runDownloadAndStage(manifest);
          return;
        }
      } else {
        this.availableManifest = null;
        this.state.lastError = '';
        this.saveState();
      }
    } catch (error) {
      this.state.lastError = `检查更新失败: ${error instanceof Error ? error.message : String(error)}`;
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

      if (statusCode < 200 || statusCode >= 300) {
        removePathSafe(tmpZip);
        this.state.lastError = `下载更新失败 (HTTP ${statusCode})`;
        this.saveState();
        return;
      }

      // Fail-closed SHA-256 verification before unpacking.
      const actualSha = this.computeFileSha256(tmpZip);
      if (actualSha !== manifest.sha256.toLowerCase()) {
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
        return;
      }

      ensureDir(stageDir);
      await zlib.decompressFile(tmpZip, stageDir);
      if (!dirHasIndexHtml(stageDir)) {
        removePathSafe(stageDir);
        removePathSafe(tmpZip);
        this.state.lastError = '更新包缺少 index.html';
        this.saveState();
        return;
      }

      // Atomic activation.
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
      this.state.lastError = `更新失败: ${error instanceof Error ? error.message : String(error)}`;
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

  private computeFileSha256(filePath: string): string {
    const md = cryptoFramework.createMd('SHA256');
    const file = fileIo.openSync(filePath, fileIo.OpenMode.READ_ONLY);
    try {
      const buffer = new ArrayBuffer(SHA256_CHUNK_BYTES);
      let offset = 0;
      while (true) {
        const readLen = fileIo.readSync(file.fd, buffer, { offset, length: SHA256_CHUNK_BYTES });
        if (readLen <= 0) break;
        const slice = new Uint8Array(buffer.slice(0, readLen));
        md.updateSync({ data: slice });
        offset += readLen;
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
