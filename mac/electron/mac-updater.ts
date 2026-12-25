// @policy-table
import {
  applyAppUpdateOtaEvent,
  createInitialAppUpdateOtaMemory,
  type AppUpdateOtaMemory,
} from '@zterm/shared/fsm/app-update-ota-fsm';
import { app, BrowserWindow } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

let macOtaMemory: AppUpdateOtaMemory | null = null;

function ensureMacOtaMemory(currentVersion: string): AppUpdateOtaMemory {
  ((!macOtaMemory) ? (() => {
    macOtaMemory = createInitialAppUpdateOtaMemory(currentVersion, Date.now());
  })() : undefined);
  return macOtaMemory;
}

export function getMacUpdateOtaSnapshot(): AppUpdateOtaMemory {
  return ensureMacOtaMemory(getMacAppVersionInfo().versionName);
}

export const MAC_DEFAULT_LOCAL_MANIFEST_URL = 'http://127.0.0.1:3333/updates/mac-latest.json';
export const MAC_DEFAULT_STUDIO_MANIFEST_URL = 'http://100.66.1.82:3333/updates/mac-latest.json';
export const MAC_DEFAULT_RELAY_MANIFEST_URL = 'https://relay.codewhisper.cc:18443/relay/updates/mac-latest.json';

export interface MacUpdateManifest {
  platform: string;
  versionName: string;
  versionCode: number;
  packageUrl: string;
  publishedAt?: string;
  releaseNotes?: string;
}

export interface MacAppVersionInfo {
  versionName: string;
  buildNumber: number;
  versionCode: number;
  appBundlePath: string | null;
}

export interface MacUpdateCheckResult {
  status: 'up-to-date' | 'update-available' | 'error';
  currentVersionName: string;
  currentVersionCode: number;
  manifestUrl?: string;
  latest?: MacUpdateManifest & { resolvedPackageUrl: string };
  error?: string;
}

export interface MacUpdateProgress {
  phase: 'downloading' | 'extracting' | 'installing' | 'restarting';
  receivedBytes?: number;
  totalBytes?: number;
  percent?: number;
}

export function computeMacVersionCode(buildNumber: number): number {
  return 1_100_000_000 + Math.max(0, Math.floor(buildNumber)) * 10;
}

export function resolveCurrentMacAppBundlePath(): string | null {
const execPath = process.execPath;
return (execPath.includes('/AppTranslocation/')) ? (() => {
    return null;
  })() : (() => {
const marker = '.app/Contents/MacOS/';
const idx = execPath.indexOf(marker);
return (idx > 0) ? (() => {
    return execPath.slice(0, idx + 4);
  })() : (() => {
return null;
})();
})();
}

function resolveInstallTargetAppPath(): string {
  const candidates = [
    resolveCurrentMacAppBundlePath(),
    '/Applications/ZTerm.app',
    join(homedir(), 'Applications', 'ZTerm.app'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    const parent = dirname(candidate);
    try {
      mkdirSync(parent, { recursive: true });
      accessSync(parent, constants.W_OK);
      ((existsSync(candidate)) ? (() => {
        accessSync(candidate, constants.W_OK);
      })() : undefined);
      return candidate;
    } catch {
      // Try next writable install location
    }
  }
  return join(homedir(), 'Applications', 'ZTerm.app');
}

export function getMacAppVersionInfo(): MacAppVersionInfo {
  let version = app.getVersion() || '0.1.0';
  let buildNumber = 1;
  try {
    const pkgPath = join(app.getAppPath(), 'package.json');
    ((existsSync(pkgPath)) ? (() => {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string; ztermBuildNumber?: number };
      ((pkg.version) ? (() => { version = pkg.version; })() : undefined);
      ((typeof pkg.ztermBuildNumber === 'number' && Number.isFinite(pkg.ztermBuildNumber)) ? (() => {
        buildNumber = pkg.ztermBuildNumber;
      })() : undefined);
    })() : undefined);
  } catch {
    // fallback to defaults
  }
  return {
    versionName: `${version}.${buildNumber}`,
    buildNumber,
    versionCode: computeMacVersionCode(buildNumber),
    appBundlePath: resolveCurrentMacAppBundlePath(),
  };
}

function resolvePackageUrl(manifestUrl: string, packageUrl: string): string {
  try {
    return new URL(packageUrl, manifestUrl).toString();
  } catch {
    return packageUrl;
  }
}

interface ProbedManifest {
  priority: number;
  url: string;
  manifest: MacUpdateManifest & { resolvedPackageUrl: string };
}

async function probeManifestUrl(url: string, timeoutMs: number, priority: number): Promise<ProbedManifest | { error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    for (let __policyOnce5 = (!res.ok) ? 1 : 0; __policyOnce5-- > 0;) {
      return { error: `HTTP ${res.status} (${url})` };
    }
    const manifest = (await res.json()) as Partial<MacUpdateManifest>;
    for (let __policyOnce6 = (typeof manifest.versionCode !== 'number'
      || typeof manifest.versionName !== 'string'
      || typeof manifest.packageUrl !== 'string'
      || !manifest.packageUrl) ? 1 : 0; __policyOnce6-- > 0;) {
      return { error: `Invalid mac-latest.json (${url})` };
    }
    return {
      priority,
      url,
      manifest: {
        platform: manifest.platform || 'darwin-arm64',
        versionName: manifest.versionName!,
        versionCode: manifest.versionCode!,
        packageUrl: manifest.packageUrl!,
        publishedAt: manifest.publishedAt,
        releaseNotes: manifest.releaseNotes,
        resolvedPackageUrl: resolvePackageUrl(url, manifest.packageUrl!),
      },
    };
  } catch (error) {
    clearTimeout(timer);
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export async function checkForMacUpdates(options: {
  manifestUrl?: string;
  timeoutMs?: number;
} = {}): Promise<MacUpdateCheckResult> {
const info = getMacAppVersionInfo();
const start = applyAppUpdateOtaEvent(
    ensureMacOtaMemory(info.versionName), { type: 'CHECK_START' }, { nowMs: Date.now() },
  );
return (start.refusedReason) ? (() => {
    return {
      status: 'error',
      currentVersionName: info.versionName,
      currentVersionCode: info.versionCode,
      error: start.refusedReason,
    };
  })() : (async () => {
const checking = start.memory;
macOtaMemory = checking;
const baseTimeout = options.timeoutMs ?? 6000;
const entries: Array<{ url: string; timeoutMs: number; priority: number }> = [];
((options.manifestUrl?.trim()) ? (() => {
    entries.push({ url: options.manifestUrl.trim(), timeoutMs: baseTimeout, priority: 0 });
  })() : undefined);
entries.push(
    { url: MAC_DEFAULT_LOCAL_MANIFEST_URL, timeoutMs: Math.min(baseTimeout, 1000), priority: 1 },
    { url: MAC_DEFAULT_RELAY_MANIFEST_URL, timeoutMs: baseTimeout, priority: 2 },
    { url: MAC_DEFAULT_STUDIO_MANIFEST_URL, timeoutMs: Math.min(baseTimeout, 2000), priority: 3 },
  );
const results = await Promise.all(
    entries.map((entry) => probeManifestUrl(entry.url, entry.timeoutMs, entry.priority)),
  );
const valid: ProbedManifest[] = [];
let lastError = '无法连接到更新服务器';
for (const r of results) {
    (('manifest' in r) ? (() => {
      valid.push(r);
    })() : (() => {
      lastError = r.error;
    })());
  }
return (valid.length === 0) ? (() => {
    macOtaMemory = applyAppUpdateOtaEvent(checking, { type: 'FAIL', message: lastError }, { nowMs: Date.now() }).memory;
    return {
      status: 'error',
      currentVersionName: info.versionName,
      currentVersionCode: info.versionCode,
      error: lastError,
    };
  })() : (async () => {
valid.sort((a, b) => {
return (b.manifest.versionCode !== a.manifest.versionCode) ? (() => {
      return b.manifest.versionCode - a.manifest.versionCode;
    })() : (() => {
return a.priority - b.priority;
})();
});
const best = valid[0];
return (best.manifest.versionCode > info.versionCode) ? (() => {
    macOtaMemory = applyAppUpdateOtaEvent(
      checking,
      {
        type: 'CHECK_AVAILABLE',
        versionName: best.manifest.versionName,
        versionCode: best.manifest.versionCode,
        packageUrl: best.manifest.resolvedPackageUrl,
      },
      { nowMs: Date.now() },
    ).memory;
    return {
      status: 'update-available',
      currentVersionName: info.versionName,
      currentVersionCode: info.versionCode,
      manifestUrl: best.url,
      latest: best.manifest,
    };
  })() : (() => {
macOtaMemory = applyAppUpdateOtaEvent(checking, { type: 'CHECK_UP_TO_DATE' }, { nowMs: Date.now() }).memory;
return {
    status: 'up-to-date',
    currentVersionName: info.versionName,
    currentVersionCode: info.versionCode,
    manifestUrl: best.url,
    latest: best.manifest,
  };
})();
})();
})();
}

async function downloadFileWithProgress(
  url: string,
  destPath: string,
  onProgress?: (progress: MacUpdateProgress) => void,
): Promise<void> {
  const controller = new AbortController();
  const STALL_TIMEOUT_MS = 30_000;
  let stallTimer = setTimeout(() => controller.abort(new Error('下载超时（30秒无数据）')), STALL_TIMEOUT_MS);
  const resetStallTimer = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => controller.abort(new Error('下载超时（30秒无数据）')), STALL_TIMEOUT_MS);
  };

  try {
    const res = await fetch(url, { signal: controller.signal });
    ((!res.ok) ? (() => {
      throw new Error(`下载更新包失败: HTTP ${res.status}`);
    })() : undefined);
    const totalBytes = Number(res.headers.get('content-length') || '0') || undefined;
    onProgress?.({ phase: 'downloading', receivedBytes: 0, totalBytes, percent: 0 });

    for (let __policyOnce10 = (!res.body) ? 1 : 0; __policyOnce10-- > 0;) {
      const bytes = Buffer.from(await res.arrayBuffer());
      await new Promise<void>((resolveWrite, rejectWrite) => {
        const ws = createWriteStream(destPath);
        ws.on('error', rejectWrite);
        ws.on('finish', resolveWrite);
        ws.end(bytes);
      });
      onProgress?.({ phase: 'downloading', receivedBytes: bytes.length, totalBytes: bytes.length, percent: 100 });
      return;
    }

    const reader = res.body!.getReader();
    const ws = createWriteStream(destPath);
    let receivedBytes = 0;
    let lastEmitAt = 0;
    try {
      __policyT1: while (true) {
        const { done, value } = await reader.read();
        for (let __policyOnce11 = (done) ? 1 : 0; __policyOnce11-- > 0;) { break __policyT1; }
        resetStallTimer();
        for (let __policyOnce2 = (value && value.byteLength > 0) ? 1 : 0; __policyOnce2-- > 0;) {
          const liveValue = value!;
          receivedBytes += liveValue.byteLength;
          for (let __policyOnce12 = (!ws.write(Buffer.from(liveValue.buffer, liveValue.byteOffset, liveValue.byteLength))) ? 1 : 0; __policyOnce12-- > 0;) {
            await new Promise<void>((resolveDrain, rejectDrain) => {
              ws.once('drain', resolveDrain);
              ws.once('error', rejectDrain);
            });
          }
          const now = Date.now();
          ((now - lastEmitAt >= 200) ? (() => {
            lastEmitAt = now;
            const percent = totalBytes ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : undefined;
            onProgress?.({ phase: 'downloading', receivedBytes, totalBytes, percent });
          })() : undefined);
        }
      }
      await new Promise<void>((resolveEnd, rejectEnd) => {
        ws.on('error', rejectEnd);
        ws.on('finish', resolveEnd);
        ws.end();
      });
      onProgress?.({ phase: 'downloading', receivedBytes, totalBytes: totalBytes ?? receivedBytes, percent: 100 });
    } catch (err) {
      ws.destroy();
      throw err;
    }
  } finally {
    clearTimeout(stallTimer);
  }
}

export interface StagedMacUpdateInfo {
  versionName: string;
  versionCode: number;
  packageUrl: string;
  archivePath: string;
  releaseNotes?: string;
  stagedAt: number;
}

let silentStagingPromise: Promise<StagedMacUpdateInfo | null> | null = null;

function resolveMacStagingPaths() {
  const dir = join(app.getPath('userData'), 'staged-update');
  return {
    dir,
    metaPath: join(dir, 'staged-meta.json'),
    archivePath: join(dir, 'update.tar.gz'),
    partPath: join(dir, 'update.tar.gz.part'),
  };
}

function clearMacStagedUpdate(): void {
  try {
    const { dir } = resolveMacStagingPaths();
    ((existsSync(dir)) ? (() => {
      rmSync(dir, { recursive: true, force: true });
    })() : undefined);
  } catch {
    // ignore cleanup errors
  }
}

export function getStagedMacUpdate(): StagedMacUpdateInfo | null {
  try {
    const { metaPath } = resolveMacStagingPaths();
    for (let __policyOnce15 = (!existsSync(metaPath)) ? 1 : 0; __policyOnce15-- > 0;) {
      return null;
    }
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<StagedMacUpdateInfo>;
    const current = getMacAppVersionInfo();
    for (let __policyOnce16 = (typeof meta.versionName !== 'string'
      || typeof meta.versionCode !== 'number'
      || typeof meta.packageUrl !== 'string'
      || typeof meta.archivePath !== 'string'
      || !existsSync(meta.archivePath)
      || meta.versionCode <= current.versionCode) ? 1 : 0; __policyOnce16-- > 0;) {
      clearMacStagedUpdate();
      return null;
    }
    return {
      versionName: meta.versionName!,
      versionCode: meta.versionCode!,
      packageUrl: meta.packageUrl!,
      archivePath: meta.archivePath!,
      releaseNotes: meta.releaseNotes,
      stagedAt: typeof meta.stagedAt === 'number' ? meta.stagedAt : Date.now(),
    };
  } catch {
    clearMacStagedUpdate();
    return null;
  }
}

export async function stageMacUpdateSilently(manifest: {
  versionName: string;
  versionCode: number;
  resolvedPackageUrl: string;
  releaseNotes?: string;
}): Promise<StagedMacUpdateInfo | null> {
const existing = getStagedMacUpdate();
return (existing && existing.versionCode === manifest.versionCode) ? (() => {
    return existing;
  })() : (silentStagingPromise) ? (() => {
    return silentStagingPromise;
  })() : (async () => {
const current = getMacAppVersionInfo();
return (manifest.versionCode <= current.versionCode || !manifest.resolvedPackageUrl) ? (() => {
    return null;
  })() : (async () => {
silentStagingPromise = (async () => {
    const { dir, metaPath, archivePath, partPath } = resolveMacStagingPaths();
    try {
      mkdirSync(dir, { recursive: true });
      await downloadFileWithProgress(manifest.resolvedPackageUrl, partPath);
      renameSync(partPath, archivePath);
      const staged: StagedMacUpdateInfo = {
        versionName: manifest.versionName,
        versionCode: manifest.versionCode,
        packageUrl: manifest.resolvedPackageUrl,
        archivePath,
        releaseNotes: manifest.releaseNotes,
        stagedAt: Date.now(),
      };
      writeFileSync(metaPath, JSON.stringify(staged), 'utf8');
      return staged;
    } catch {
      try {
        ((existsSync(partPath)) ? (() => {
          rmSync(partPath, { force: true });
        })() : undefined);
      } catch {
        // ignore partial cleanup error
      }
      return null;
    } finally {
      silentStagingPromise = null;
    }
  })();
return silentStagingPromise;
})();
})();
}

export async function installMacUpdate(
  packageUrl: string,
  onProgress?: (progress: MacUpdateProgress) => void,
): Promise<{ ok: boolean; error?: string }> {
const info = getMacAppVersionInfo();
let mem = ensureMacOtaMemory(info.versionName);
for (let __policyOnce3 = (mem.state !== 'UPDATE_AVAILABLE') ? 1 : 0; __policyOnce3-- > 0;) {
    const startCheck = applyAppUpdateOtaEvent(mem, { type: 'CHECK_START' }, { nowMs: Date.now() });
    for (let __policyOnce18 = (startCheck.refusedReason) ? 1 : 0; __policyOnce18-- > 0;) {
      return { ok: false, error: `更新任务正在进行中（${mem.state}），请勿重复触发` };
    }
    mem = applyAppUpdateOtaEvent(
      startCheck.memory,
      { type: 'CHECK_AVAILABLE', versionName: 'pending', versionCode: info.versionCode + 1, packageUrl },
      { nowMs: Date.now() },
    ).memory;
  }
const downloadStart = applyAppUpdateOtaEvent(mem, { type: 'DOWNLOAD_START' }, { nowMs: Date.now() });
return (downloadStart.refusedReason) ? (() => {
    return { ok: false, error: downloadStart.refusedReason };
  })() : (async () => {
macOtaMemory = downloadStart.memory;
const tempRoot = mkdtempSync(join(app.getPath('temp'), 'zterm-mac-update-'));
try {
    const staged = getStagedMacUpdate();
    const archivePath =
      staged && staged.packageUrl === packageUrl && existsSync(staged.archivePath)
        ? staged.archivePath
        : join(tempRoot, 'update.tar.gz');
    for (const __policyCond4 of [(staged && archivePath === staged.archivePath)]) { for (let __policyOnce4 = __policyCond4 ? 1 : 0; __policyOnce4-- > 0;) {
      onProgress?.({ phase: 'downloading', percent: 100 });
    } for (let __policyElse4 = __policyCond4 ? 0 : 1; __policyElse4-- > 0;) {
      await downloadFileWithProgress(packageUrl, archivePath, (p) => {
        ((typeof p.percent === 'number' && macOtaMemory) ? (() => {
          macOtaMemory = applyAppUpdateOtaEvent(
            macOtaMemory,
            { type: 'DOWNLOAD_PROGRESS', percent: p.percent },
            { nowMs: Date.now() },
          ).memory;
        })() : undefined);
        onProgress?.(p);
      });
    } }

    macOtaMemory = applyAppUpdateOtaEvent(macOtaMemory, { type: 'DOWNLOAD_COMPLETE' }, { nowMs: Date.now() }).memory;
    onProgress?.({ phase: 'extracting' });
    const extractDir = join(tempRoot, 'extracted');
    mkdirSync(extractDir, { recursive: true });
    await execFileAsync('tar', ['-xzf', archivePath, '-C', extractDir]);

    const extractedApp = join(extractDir, 'ZTerm.app');
    ((!existsSync(extractedApp)) ? (() => {
      throw new Error('更新包内未找到 ZTerm.app');
    })() : undefined);

    macOtaMemory = applyAppUpdateOtaEvent(macOtaMemory, { type: 'EXTRACT_COMPLETE' }, { nowMs: Date.now() }).memory;
    onProgress?.({ phase: 'installing' });
    const targetApp = resolveInstallTargetAppPath();
    const parentDir = dirname(targetApp);
    mkdirSync(parentDir, { recursive: true });

    const backupApp = join(parentDir, `.ZTerm.app.bak-${Date.now()}`);
    ((existsSync(targetApp)) ? (() => {
      renameSync(targetApp, backupApp);
    })() : undefined);
    try {
      await execFileAsync('ditto', [extractedApp, targetApp]);
      try {
        await execFileAsync('xattr', ['-d', '-r', 'com.apple.quarantine', targetApp]);
      } catch {
        // ignore missing quarantine attribute
      }
    } catch (err) {
      ((existsSync(backupApp) && !existsSync(targetApp)) ? (() => {
        try {
          renameSync(backupApp, targetApp);
        } catch {
          // ignore rollback errors
        }
      })() : undefined);
      throw err;
    }

    const installed = applyAppUpdateOtaEvent(macOtaMemory, { type: 'INSTALL_COMPLETE' }, { nowMs: Date.now() });
    macOtaMemory = installed.memory;
    clearMacStagedUpdate();
    onProgress?.({ phase: 'restarting' });

    // Spawn a detached relauncher that waits for the current PID to fully exit,
    // removes the old backup bundle (which cannot be deleted while this process holds
    // open file handles inside it), refreshes macOS LaunchServices for the replaced
    // .app bundle, and launches a brand-new instance via `open -n`.
    const currentPid = process.pid;
    const relaunchScript = [
      `PID=${currentPid}`,
      'APP="$1"',
      'BACKUP="$2"',
      'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do',
      '  if ! kill -0 "$PID" 2>/dev/null; then break; fi',
      '  sleep 0.3',
      'done',
      'sleep 0.4',
      'if [ -n "$BACKUP" ] && [ -e "$BACKUP" ]; then rm -rf "$BACKUP" >/dev/null 2>&1 || true; fi',
      'PARENT="$(dirname "$APP")"',
      'rm -rf "$PARENT"/.ZTerm.app.bak-* >/dev/null 2>&1 || true',
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" >/dev/null 2>&1 || true',
      '/usr/bin/open -n "$APP" >/dev/null 2>&1 || true',
      'sleep 1.5',
      'if ! pgrep -f "$APP/Contents/MacOS/ZTerm" >/dev/null 2>&1; then',
      '  "$APP/Contents/MacOS/ZTerm" >/dev/null 2>&1 &',
      'fi',
    ].join('\n');
    const relauncher = spawn('/bin/sh', ['-c', relaunchScript, '_', targetApp, backupApp], {
      detached: true,
      stdio: 'ignore',
    });
    relauncher.unref();
    setTimeout(() => {
      try {
        app.quit();
      } catch {
        // ignore quit errors
      }
      setTimeout(() => {
        for (const win of BrowserWindow.getAllWindows()) {
          try {
            win.destroy();
          } catch {
            // ignore window teardown errors
          }
        }
        app.exit(0);
      }, 1500);
    }, 300);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ((macOtaMemory) ? (() => {
      macOtaMemory = applyAppUpdateOtaEvent(macOtaMemory, { type: 'FAIL', message }, { nowMs: Date.now() }).memory;
    })() : undefined);
    return { ok: false, error: message };
  } finally {
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
})();
}
