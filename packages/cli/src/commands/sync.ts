// @policy-table
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  evaluateCliSubcommandTable,
  type CliSubcommandRow,
} from './cli-context.js';
import {
  buildBasicAuthHeader,
  deleteTargetFile,
  downloadFileResumable,
  isHttpUrl,
  isZtermUri,
  parseZtermUri,
  readRemoteText,
  sha256File,
  writeTargetFileAtomic,
  type ZtermTransferResolver,
} from './sync-transfer.js';
import { parseSlot, type MainContext } from './cli-context.js';
import { resolveRemoteTarget } from './remote-ops.js';
import {
  CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS,
  CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE,
  CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS,
  CLI_SYNC_PUBLISH_ENTRY_DIFF_TABLE,
  CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS,
  CLI_SYNC_PULL_ENTRY_DISPOSITION_TABLE,
  CLI_SYNC_PULL_PRUNE_POLICY_CHIPS,
  CLI_SYNC_PULL_PRUNE_POLICY_TABLE,
} from '../operators/cli-sync-chips.js';

const execFileAsync = promisify(execFile);

export interface SyncCommandContext {
  stdout: { write: (chunk: string) => unknown };
  stderr: { write: (chunk: string) => unknown };
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  ztermResolver?: ZtermTransferResolver;
  store?: MainContext['store'];
  accountClient?: MainContext['accountClient'];
  connectionFactory?: MainContext['connectionFactory'];
}

export interface SyncManifestFileEntry {
  path: string;
  size: number;
  sha256: string;
  mtimeMs: number;
  mode: number;
}

export interface SyncManifest {
  schemaVersion: 'zterm-folder-sync/v2';
  channel: string;
  version: string;
  contentHash: string;
  publishedAt: string;
  publisherHost: string;
  totalFiles: number;
  totalBytes: number;
  files: SyncManifestFileEntry[];
  excludes: string[];
}

export interface SyncLocalState {
  channel: string;
  version: string;
  contentHash: string;
  syncedAt: string;
  source: string;
  files: Record<string, { size: number; mtimeMs: number; sha256: string }>;
}

export interface SyncScheduleJob {
  id: string;
  mode: 'publish' | 'pull';
  source: string;
  target: string;
  name: string;
  intervalMinutes: number;
  exclude?: string[];
  preserve?: string[];
  concurrency?: number;
  chunkKb?: number;
  bandwidthKbps?: number;
  retries?: number;
  auth?: string;
  createdAt: string;
}

const SYNC_HELP = `用法：
  zterm sync publish --source <localDir> --target <dirOrUrl> [--name <channel>] [--exclude <csv>] [--concurrency <n>] [--auth <user:pass>] [--force] [--json]
  zterm sync pull --source <dirOrUrl> --dest <localDir> [--name <channel>] [--preserve <csv>] [--concurrency <n>] [--chunk-kb <kb>] [--bandwidth-kbps <kbps>] [--retries <n>] [--auth <user:pass>] [--force] [--json]
  zterm sync schedule add --id <jobId> --mode publish|pull --source <src> --target <dst> [--interval <min>] [--name <channel>] [--exclude <csv>] [--preserve <csv>] [--concurrency <n>] [--bandwidth-kbps <kbps>] [--chunk-kb <kb>] [--auth <user:pass>] [--json]
  zterm sync schedule list [--json]
  zterm sync schedule remove --id <jobId> [--json]
  zterm sync schedule run [--id <jobId>] [--json]
  zterm sync status [--dest <dir>] [--json]

通用增量文件级同步与断点续传工具（免压缩/免解压，支持多文件夹独立任务）：
  - 发布端仅增量上传新增或变更的文件，删除远端多余文件，零压缩开销。
  - 拉取端逐文件比对 SHA-256，仅并发拉取变更文件，大文件支持 HTTP Range 分片断点续传与令牌桶限速。
  - 支持任意多个文件夹通过不同 --id 分别配置定时发布或定时拉取（macOS LaunchAgent / Linux crontab）。
`;

function writeOut(stream: { write: (chunk: string) => unknown }, text: string) {
  stream.write(text.endsWith('\n') ? text : `${text}\n`);
}

function resolvePath(raw: string): string {
const trimmed = raw.trim();
return (trimmed === '~') ? (() => { return homedir(); })() : (trimmed.startsWith('~/')) ? (() => { return join(homedir(), trimmed.slice(2)); })() : (() => {
return resolve(trimmed);
})();
}

function joinTarget(base: string, ...parts: string[]): string {
return (isZtermUri(base)) ? (() => {
    const cleanBase = base.replace(/\/+$/, '');
    const joined = parts
      .flatMap((p) => p.split('/'))
      .filter(Boolean)
      .join('/');
    return joined ? `${cleanBase}/${joined}` : cleanBase;
  })() : (isHttpUrl(base)) ? (() => {
    const cleanBase = base.replace(/\/+$/, '');
    const encoded = parts
      .flatMap((p) => p.split('/'))
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${cleanBase}/${encoded}`;
  })() : (() => {
return join(resolvePath(base), ...parts);
})();
}

function ztermHome(env?: NodeJS.ProcessEnv): string {
  return env?.ZTERM_HOME ? resolvePath(env.ZTERM_HOME) : join(homedir(), '.zterm');
}

function parseCsv(raw: string | undefined): string[] {
return (!raw) ? (() => { return []; })() : (() => {
return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
})();
}

function shouldMatchPath(relPath: string, patterns: string[]): boolean {
  const parts = relPath.split('/');
  __policyT1: for (const pat of patterns) {
    const clean = pat.replace(/^\/+|\/+$/g, '');
    for (let __policyOnce1 = (!clean) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
    for (let __policyOnce2 = (relPath === clean || relPath.startsWith(`${clean}/`) || parts.includes(clean)) ? 1 : 0; __policyOnce2-- > 0;) {
      return true;
    }
  }
  return false;
}

function formatVersionStamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const limit = Math.max(1, Math.min(16, concurrency));
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

async function scanDirectoryFiles(
  rootDir: string,
  excludes: string[],
  previousByPath?: Map<string, SyncManifestFileEntry>,
): Promise<{ files: SyncManifestFileEntry[]; contentHash: string; totalBytes: number }> {
  const files: SyncManifestFileEntry[] = [];

  async function walk(current: string) {
    const items = await readdir(current, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    __policyT2: for (const item of items) {
      const full = join(current, item.name);
      const rel = relative(rootDir, full).split('\\').join('/');
      for (let __policyOnce3 = (shouldMatchPath(rel, excludes)) ? 1 : 0; __policyOnce3-- > 0;) { continue __policyT2; }
      for (let __policyOnce4 = (item.isDirectory()) ? 1 : 0; __policyOnce4-- > 0;) {
        await walk(full);
        continue __policyT2;
      }
      for (let __policyOnce1 = (item.isFile() || item.isSymbolicLink()) ? 1 : 0; __policyOnce1-- > 0;) {
        const st = await stat(full).catch(() => null);
        for (let __policyOnce5 = (!st || !st.isFile()) ? 1 : 0; __policyOnce5-- > 0;) { continue __policyT2; }
        const mtimeMs = Math.trunc(st!.mtimeMs);
        const prev = previousByPath?.get(rel);
        const sha256 =
          prev && prev.size === st!.size && prev.mtimeMs === mtimeMs
            ? prev.sha256
            : await sha256File(full);
        files.push({
          path: rel,
          size: st!.size,
          sha256,
          mtimeMs,
          mode: st!.mode & 0o777,
        });
      }
    }
  }

  await walk(rootDir);
  const hash = createHash('sha256');
  let totalBytes = 0;
  for (const f of files) {
    totalBytes += f.size;
    hash.update(`${f.path}\0${f.size}\0${f.sha256}\n`);
  }
  return {
    files,
    contentHash: hash.digest('hex'),
    totalBytes,
  };
}

/**
 * Incremental file-level folder publisher (ZERO tar/gzip compression):
 * - Compares local files against target `latest/manifest.json`
 * - Uploads ONLY added or changed files into `<target>/latest/files/<relPath>`
 * - Removes files deleted from source
 * - Atomically writes updated `<target>/latest/manifest.json`
 */
export async function publishFolderSync(options: {
  sourceDir: string;
  target: string;
  channel: string;
  excludes?: string[];
  concurrency?: number;
  auth?: string;
  force?: boolean;
  fetchImpl?: typeof fetch;
  ztermResolver?: ZtermTransferResolver;
  signal?: AbortSignal;
}) {
const srcRoot = resolvePath(options.sourceDir);
const st = await stat(srcRoot).catch(() => null);
return (!st || !st.isDirectory()) ? (() => {
    throw new Error(`源目录不存在：${srcRoot}`);
  })() : (async () => {
const excludes = [...new Set([
    '.DS_Store',
    '.git',
    '.zterm-sync-state.json',
    '.zterm-sync-part',
    ...(options.excludes ?? []),
  ])];
const authHeader = buildBasicAuthHeader(options.auth);
const manifestUrlOrPath = joinTarget(options.target, 'latest', 'manifest.json');
let existingManifest: SyncManifest | null = null;
const prevByPath = new Map<string, SyncManifestFileEntry>();
const existingRaw = await readRemoteText(manifestUrlOrPath, {
    authHeader,
    fetchImpl: options.fetchImpl,
    ztermResolver: options.ztermResolver,
    signal: options.signal,
  }).catch(() => null);
((existingRaw) ? (() => {
    try {
      const parsed = JSON.parse(existingRaw) as Partial<SyncManifest>;
      ((parsed.schemaVersion === 'zterm-folder-sync/v2' && Array.isArray(parsed.files)) ? (() => {
        existingManifest = parsed as SyncManifest;
        for (const f of existingManifest.files) {
          prevByPath.set(f.path, f);
        }
      })() : undefined);
    } catch {
      existingManifest = null;
    }
  })() : undefined);
const scan = await scanDirectoryFiles(srcRoot, excludes, prevByPath);
return (!options.force && existingManifest && existingManifest.contentHash === scan.contentHash) ? (() => {
    return {
      ok: true,
      changed: false,
      channel: options.channel,
      version: existingManifest.version,
      totalFiles: scan.files.length,
      totalBytes: scan.totalBytes,
      uploadedFiles: 0,
      uploadedBytes: 0,
      deletedFiles: 0,
      target: options.target,
    };
  })() : (async () => {
const toUpload: SyncManifestFileEntry[] = [];
const nextPaths = new Set<string>();
for (const f of scan.files) {
    nextPaths.add(f.path);
    const prev = prevByPath.get(f.path);
    const entryAction = CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS.run(
      CLI_SYNC_PUBLISH_ENTRY_DIFF_TABLE,
      {
        force: Boolean(options.force),
        hasPrevEntry: Boolean(prev),
        prevSha256: prev?.sha256 ?? null,
        currentSha256: f.sha256,
        prevSize: prev?.size ?? null,
        currentSize: f.size,
      },
    );
    ((entryAction === 'upload-changed-file') ? (() => {
      toUpload.push(f);
    })() : undefined);
  }
const toDelete: string[] = [];
((existingManifest) ? (() => {
    for (const prev of existingManifest.files) {
      ((!nextPaths.has(prev.path)) ? (() => {
        toDelete.push(prev.path);
      })() : undefined);
    }
  })() : undefined);
let uploadedBytes = 0;
await runWithConcurrency(toUpload, options.concurrency ?? 4, async (entry) => {
    const localPath = join(srcRoot, ...entry.path.split('/'));
    const destTarget = joinTarget(options.target, 'latest', 'files', ...entry.path.split('/'));
    await writeTargetFileAtomic({
      localSourcePath: localPath,
      target: destTarget,
      authHeader,
      fetchImpl: options.fetchImpl,
      ztermResolver: options.ztermResolver,
      signal: options.signal,
    });
    uploadedBytes += entry.size;
  });
await runWithConcurrency(toDelete, options.concurrency ?? 4, async (relPath) => {
    const destTarget = joinTarget(options.target, 'latest', 'files', ...relPath.split('/'));
    await deleteTargetFile({
      target: destTarget,
      authHeader,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    });
  });
const version = formatVersionStamp();
const manifest: SyncManifest = {
    schemaVersion: 'zterm-folder-sync/v2',
    channel: options.channel,
    version,
    contentHash: scan.contentHash,
    publishedAt: new Date().toISOString(),
    publisherHost: hostname(),
    totalFiles: scan.files.length,
    totalBytes: scan.totalBytes,
    files: scan.files,
    excludes,
  };
await writeTargetFileAtomic({
    textContent: `${JSON.stringify(manifest, null, 2)}\n`,
    target: manifestUrlOrPath,
    authHeader,
    fetchImpl: options.fetchImpl,
    ztermResolver: options.ztermResolver,
    signal: options.signal,
  });
return {
    ok: true,
    changed: true,
    channel: options.channel,
    version,
    totalFiles: scan.files.length,
    totalBytes: scan.totalBytes,
    uploadedFiles: toUpload.length,
    uploadedBytes,
    deletedFiles: toDelete.length,
    target: options.target,
  };
})();
})();
}

/**
 * Incremental file-level folder puller (ZERO tar/gzip decompression):
 * - Fetches `latest/manifest.json`
 * - Skips every unchanged local file
 * - Concurrently downloads ONLY added/changed files with per-file HTTP Range
 *   resumable `.part` transfer, token-bucket bandwidth pacing, and SHA-256 verification
 * - Atomically replaces each updated file in place and prunes deleted upstream files
 *   while preserving `--preserve` subpaths (e.g. `.system`).
 */
export async function pullFolderSync(options: {
  source: string;
  destDir: string;
  channel?: string;
  preserve?: string[];
  concurrency?: number;
  chunkKb?: number;
  bandwidthKbps?: number;
  maxRetries?: number;
  auth?: string;
  force?: boolean;
  fetchImpl?: typeof fetch;
  ztermResolver?: ZtermTransferResolver;
  signal?: AbortSignal;
}) {
const destRoot = resolvePath(options.destDir);
const authHeader = buildBasicAuthHeader(options.auth);
const manifestSource = joinTarget(options.source, 'latest', 'manifest.json');
const rawManifest = await readRemoteText(manifestSource, {
    authHeader,
    fetchImpl: options.fetchImpl,
    ztermResolver: options.ztermResolver,
    signal: options.signal,
  });
return (!rawManifest) ? (() => {
    throw new Error(`未找到同步清单：${manifestSource}`);
  })() : (async () => {
const manifest = JSON.parse(rawManifest) as SyncManifest;
return (manifest.schemaVersion !== 'zterm-folder-sync/v2' || !Array.isArray(manifest.files)) ? (() => {
    throw new Error(`同步清单版本不受支持（需要 zterm-folder-sync/v2）：${manifestSource}`);
  })() : (async () => {
await mkdir(destRoot, { recursive: true });
const stateFile = join(destRoot, '.zterm-sync-state.json');
let prevState: SyncLocalState | null = null;
try {
    prevState = JSON.parse(await readFile(stateFile, 'utf8')) as SyncLocalState;
  } catch {
    prevState = null;
  }
return (!options.force && prevState && prevState.contentHash === manifest.contentHash) ? (() => {
    return {
      ok: true,
      updated: false,
      channel: manifest.channel,
      version: manifest.version,
      destDir: destRoot,
      downloadedFiles: 0,
      skippedFiles: manifest.files.length,
      deletedFiles: 0,
      resumedBytes: 0,
      transferredBytes: 0,
    };
  })() : (async () => {
const preserveList = [...new Set([
    '.zterm-sync-state.json',
    '.zterm-sync-part',
    ...(options.preserve ?? []),
  ])];
const toDownload: SyncManifestFileEntry[] = [];
let skippedFiles = 0;
const manifestPaths = new Set<string>();
__policyT3: for (const entry of manifest.files) {
    manifestPaths.add(entry.path);
    const matchesPreserve = shouldMatchPath(entry.path, preserveList);
    const localFile = join(destRoot, ...entry.path.split('/'));
    const localStat =
      !matchesPreserve && !options.force
        ? await stat(localFile).catch(() => null)
        : null;
    const cached = prevState?.files?.[entry.path];
    const disposition = CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS.run(
      CLI_SYNC_PULL_ENTRY_DISPOSITION_TABLE,
      {
        matchesPreservePattern: matchesPreserve,
        force: Boolean(options.force),
        localIsFile: Boolean(localStat?.isFile()),
        localSize: localStat?.size ?? null,
        localMtimeTruncMs: localStat ? Math.trunc(localStat.mtimeMs) : null,
        expectedSize: entry.size,
        expectedSha256: entry.sha256,
        cachedSize: cached?.size ?? null,
        cachedMtimeMs: cached?.mtimeMs ?? null,
        cachedSha256: cached?.sha256 ?? null,
      },
    );
    for (let __policyOnce9 = (disposition === 'skip-preserved-entry'
      || disposition === 'skip-cached-stat-match') ? 1 : 0; __policyOnce9-- > 0;) {
      skippedFiles += 1;
      continue __policyT3;
    }
    for (let __policyOnce4 = (disposition === 'verify-local-sha256') ? 1 : 0; __policyOnce4-- > 0;) {
      const actualSha = await sha256File(localFile).catch(() => '');
      for (let __policyOnce10 = (actualSha === entry.sha256) ? 1 : 0; __policyOnce10-- > 0;) {
        skippedFiles += 1;
        continue __policyT3;
      }
    }
    toDownload.push(entry);
  }
const partDir = join(destRoot, '.zterm-sync-part');
let resumedBytes = 0;
let transferredBytes = 0;
const startedAt = Date.now();
const perWorkerBandwidthKbps = options.bandwidthKbps
    ? Math.max(16, Math.floor(options.bandwidthKbps / Math.max(1, Math.min(options.concurrency ?? 4, toDownload.length || 1))))
    : undefined;
await runWithConcurrency(toDownload, options.concurrency ?? 4, async (entry) => {
    const fileSource = joinTarget(options.source, 'latest', 'files', ...entry.path.split('/'));
    const safeKey = createHash('sha256').update(`${entry.path}:${entry.sha256}`).digest('hex').slice(0, 16);
    const partPath = join(partDir, `${safeKey}.part`);
    const dl = await downloadFileResumable({
      source: fileSource,
      partPath,
      expectedSize: entry.size,
      expectedSha256: entry.sha256,
      chunkBytes: (options.chunkKb ?? 1024) * 1024,
      bandwidthKbps: perWorkerBandwidthKbps,
      maxRetries: options.maxRetries ?? 5,
      authHeader,
      fetchImpl: options.fetchImpl,
      ztermResolver: options.ztermResolver,
      signal: options.signal,
    });
    resumedBytes += dl.resumedBytes;
    transferredBytes += dl.transferredBytes;

    const finalPath = join(destRoot, ...entry.path.split('/'));
    await mkdir(dirname(finalPath), { recursive: true });
    await rename(partPath, finalPath);
    for (let __policyOnce11 = (entry.mode) ? 1 : 0; __policyOnce11-- > 0;) {
      await chmod(finalPath, entry.mode).catch(() => {});
    }
  });
let deletedFiles = 0;
for (let __policyOnce5 = (prevState?.files) ? 1 : 0; __policyOnce5-- > 0;) {
    for (const prevPath of Object.keys(prevState!.files)) {
      const pruneAction = CLI_SYNC_PULL_PRUNE_POLICY_CHIPS.run(
        CLI_SYNC_PULL_PRUNE_POLICY_TABLE,
        {
          presentInManifest: manifestPaths.has(prevPath),
          matchesPreservePattern: shouldMatchPath(prevPath, preserveList),
        },
      );
      for (let __policyOnce12 = (pruneAction === 'prune-deleted-upstream-file') ? 1 : 0; __policyOnce12-- > 0;) {
        await rm(join(destRoot, ...prevPath.split('/')), { force: true }).catch(() => {});
        deletedFiles += 1;
      }
    }
  }
const nextFilesCache: Record<string, { size: number; mtimeMs: number; sha256: string }> = {};
__policyT4: for (const entry of manifest.files) {
    for (let __policyOnce13 = (shouldMatchPath(entry.path, preserveList)) ? 1 : 0; __policyOnce13-- > 0;) { continue __policyT4; }
    const localFile = join(destRoot, ...entry.path.split('/'));
    const st = await stat(localFile).catch(() => null);
    ((st && st.isFile()) ? (() => {
      nextFilesCache[entry.path] = {
        size: st!.size,
        mtimeMs: Math.trunc(st.mtimeMs),
        sha256: entry.sha256,
      };
    })() : undefined);
  }
const nextState: SyncLocalState = {
    channel: manifest.channel,
    version: manifest.version,
    contentHash: manifest.contentHash,
    syncedAt: new Date().toISOString(),
    source: options.source,
    files: nextFilesCache,
  };
await writeFile(stateFile, `${JSON.stringify(nextState, null, 2)}\n`, 'utf8');
await rm(partDir, { recursive: true, force: true }).catch(() => {});
const elapsedMs = Math.max(1, Date.now() - startedAt);
const throughputKBps = Math.round(((transferredBytes / 1024) / (elapsedMs / 1000)) * 10) / 10;
return {
    ok: true,
    updated: true,
    channel: manifest.channel,
    version: manifest.version,
    destDir: destRoot,
    totalFiles: manifest.files.length,
    downloadedFiles: toDownload.length,
    skippedFiles,
    deletedFiles,
    resumedBytes,
    transferredBytes,
    throughputKBps,
  };
})();
})();
})();
}

async function readScheduleJobs(env?: NodeJS.ProcessEnv): Promise<SyncScheduleJob[]> {
  const jobsPath = join(ztermHome(env), 'sync-jobs.json');
  try {
    const raw = await readFile(jobsPath, 'utf8');
    const parsed = JSON.parse(raw) as SyncScheduleJob[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeScheduleJobs(jobs: SyncScheduleJob[], env?: NodeJS.ProcessEnv): Promise<void> {
  const dir = ztermHome(env);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'sync-jobs.json'), `${JSON.stringify(jobs, null, 2)}\n`, 'utf8');
}

function buildJobArgv(job: SyncScheduleJob): string[] {
  const argv = [
    'sync',
    job.mode,
    '--source',
    job.source,
    job.mode === 'publish' ? '--target' : '--dest',
    job.target,
    '--name',
    job.name,
  ];
  ((job.exclude?.length) ? (() => { argv.push('--exclude', job.exclude.join(',')); })() : undefined);
  ((job.preserve?.length) ? (() => { argv.push('--preserve', job.preserve.join(',')); })() : undefined);
  ((job.concurrency !== undefined) ? (() => { argv.push('--concurrency', String(job.concurrency)); })() : undefined);
  ((job.chunkKb !== undefined) ? (() => { argv.push('--chunk-kb', String(job.chunkKb)); })() : undefined);
  ((job.bandwidthKbps !== undefined) ? (() => { argv.push('--bandwidth-kbps', String(job.bandwidthKbps)); })() : undefined);
  ((job.retries !== undefined) ? (() => { argv.push('--retries', String(job.retries)); })() : undefined);
  ((job.auth) ? (() => { argv.push('--auth', job.auth); })() : undefined);
  return argv;
}

async function installOsSchedule(job: SyncScheduleJob, env?: NodeJS.ProcessEnv): Promise<string> {
const schedulerPlan = CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS.run(
    CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE,
    {
      skipEnvFlag: env?.ZTERM_SYNC_SKIP_OS_SCHEDULE ?? null,
      platform: process.platform,
      intervalMinutes: job.intervalMinutes,
    },
  );
return (schedulerPlan.backend === 'skipped-by-env') ? (() => {
    return 'skipped-by-env';
  })() : (async () => {
const safeId = job.id.replace(/[^a-zA-Z0-9._-]/g, '_');
const ztermBin = process.argv[1] && process.argv[1].endsWith('.mjs')
    ? process.execPath
    : 'zterm';
const programArgs = ztermBin === process.execPath
    ? [process.execPath, process.argv[1], ...buildJobArgv(job)]
    : ['zterm', ...buildJobArgv(job)];
return (schedulerPlan.backend === 'darwin-launchd') ? (async () => {
    const label = `com.zterm.sync.${safeId}`;
    const agentsDir = join(homedir(), 'Library', 'LaunchAgents');
    await mkdir(agentsDir, { recursive: true });
    const plistPath = join(agentsDir, `${label}.plist`);
    const logsDir = join(ztermHome(env), 'logs');
    await mkdir(logsDir, { recursive: true });
    const escapeXml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs.map((a) => `    <string>${escapeXml(a)}</string>`).join('\n')}
  </array>
  <key>StartInterval</key>
  <integer>${schedulerPlan.launchdIntervalSeconds}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(join(logsDir, `sync-${safeId}.log`))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(join(logsDir, `sync-${safeId}.err.log`))}</string>
</dict>
</plist>
`;
    await writeFile(plistPath, plist, 'utf8');
    await execFileAsync('launchctl', ['unload', plistPath]).catch(() => {});
    await execFileAsync('launchctl', ['load', plistPath]).catch(() => {});
    return `launchd:${plistPath}`;
  })() : (async () => {
const marker = `# zterm-sync:${safeId}`;
const mins = schedulerPlan.crontabIntervalMinutes;
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const cmdLine = programArgs.map(shellQuote).join(' ');
const cronLine = `*/${mins} * * * * ${cmdLine} >/dev/null 2>&1 ${marker}`;
const existing = await execFileAsync('crontab', ['-l']).then((r) => r.stdout).catch(() => '');
const filtered = existing
    .split('\n')
    .filter((line) => line.trim() && !line.includes(marker));
filtered.push(cronLine);
const { spawn } = await import('node:child_process');
await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn('crontab', ['-'], { stdio: ['pipe', 'ignore', 'pipe'] });
    child.stdin.write(`${filtered.join('\n')}\n`);
    child.stdin.end();
    child.on('exit', (code) => (code === 0 ? resolvePromise() : rejectPromise(new Error(`crontab exited ${code}`))));
    child.on('error', rejectPromise);
  });
return `crontab:${marker}`;
})();
})();
}

async function uninstallOsSchedule(jobId: string, env?: NodeJS.ProcessEnv): Promise<void> {
const schedulerPlan = CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS.run(
    CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE,
    {
      skipEnvFlag: env?.ZTERM_SYNC_SKIP_OS_SCHEDULE ?? null,
      platform: process.platform,
      intervalMinutes: 30,
    },
  );
return (schedulerPlan.backend === 'skipped-by-env') ? (() => { return; })() : (async () => {
const safeId = jobId.replace(/[^a-zA-Z0-9._-]/g, '_');
return (schedulerPlan.backend === 'darwin-launchd') ? (async () => {
    const plistPath = join(homedir(), 'Library', 'LaunchAgents', `com.zterm.sync.${safeId}.plist`);
    await execFileAsync('launchctl', ['unload', plistPath]).catch(() => {});
    await rm(plistPath, { force: true }).catch(() => {});
    return;
  })() : (async () => {
const marker = `# zterm-sync:${safeId}`;
const existing = await execFileAsync('crontab', ['-l']).then((r) => r.stdout).catch(() => '');
return (!existing.includes(marker)) ? (() => { return; })() : (async () => {
const filtered = existing.split('\n').filter((line) => line.trim() && !line.includes(marker));
const { spawn } = await import('node:child_process');
await new Promise<void>((resolvePromise) => {
    const child = spawn('crontab', ['-'], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin.write(filtered.length > 0 ? `${filtered.join('\n')}\n` : '');
    child.stdin.end();
    child.on('exit', () => resolvePromise());
    child.on('error', () => resolvePromise());
  });
})();
})();
})();
}

function parseFlags(args: readonly string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  __policyT5: for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    for (let __policyOnce22 = (!arg.startsWith('--')) ? 1 : 0; __policyOnce22-- > 0;) { continue __policyT5; }
    const key = arg.slice(2);
    const next = args[i + 1];
    ((next !== undefined && !next.startsWith('--')) ? (() => {
      flags[key] = next;
      i += 1;
    })() : (() => {
      flags[key] = true;
    })());
  }
  return flags;
}

interface SyncScheduleActionContext {
  readonly context: SyncCommandContext;
  readonly jobs: SyncScheduleJob[];
}

export const SYNC_SCHEDULE_ACTION_TABLE: readonly CliSubcommandRow<SyncScheduleActionContext>[] = [
  {
    name: 'list',
    aliases: ['ls'],
    run: (rest, { context, jobs }) => {
      const subJson = parseFlags(rest).json === true;
      const lines = subJson
        ? [JSON.stringify({ ok: true, jobs }, null, 2)]
        : jobs.length === 0
          ? ['当前没有配置定时同步任务。']
          : jobs.map((j) => `${j.id}\t${j.mode}\t每 ${j.intervalMinutes} 分钟\t${j.source} → ${j.target}`);
      for (const line of lines) {
        writeOut(context.stdout, line);
      }
      return 0;
    },
  },
  {
    name: 'add',
    run: async (rest, { context, jobs }) => {
const subFlags = parseFlags(rest);
const subJson = subFlags.json === true;
const id = typeof subFlags.id === 'string' ? subFlags.id.trim() : '';
const mode = subFlags.mode === 'publish' || subFlags.mode === 'pull' ? subFlags.mode : null;
const source = typeof subFlags.source === 'string' ? subFlags.source.trim() : '';
const target = typeof subFlags.target === 'string'
        ? subFlags.target.trim()
        : (typeof subFlags.dest === 'string' ? subFlags.dest.trim() : '');
return (!id || !mode || !source || !target) ? (() => {
        writeOut(context.stderr, '用法：zterm sync schedule add --id <jobId> --mode publish|pull --source <src> --target <dst> [--interval <min>]');
        return 2;
      })() : (async () => {
const job: SyncScheduleJob = {
        id,
        mode,
        source,
        target,
        name: typeof subFlags.name === 'string' && subFlags.name.trim() ? subFlags.name.trim() : id,
        intervalMinutes: typeof subFlags.interval === 'string' ? Math.max(1, Number(subFlags.interval) || 30) : 30,
        exclude: parseCsv(typeof subFlags.exclude === 'string' ? subFlags.exclude : undefined),
        preserve: parseCsv(typeof subFlags.preserve === 'string' ? subFlags.preserve : undefined),
        concurrency: typeof subFlags.concurrency === 'string' ? Number(subFlags.concurrency) : undefined,
        chunkKb: typeof subFlags['chunk-kb'] === 'string' ? Number(subFlags['chunk-kb']) : undefined,
        bandwidthKbps: typeof subFlags['bandwidth-kbps'] === 'string' ? Number(subFlags['bandwidth-kbps']) : undefined,
        retries: typeof subFlags.retries === 'string' ? Number(subFlags.retries) : undefined,
        auth: typeof subFlags.auth === 'string' ? subFlags.auth : undefined,
        createdAt: new Date().toISOString(),
      };
await writeScheduleJobs([...jobs.filter((j) => j.id !== id), job], context.env);
const backend = await installOsSchedule(job, context.env);
((subJson) ? (() => {
        writeOut(context.stdout, JSON.stringify({ ok: true, job, scheduler: backend }, null, 2));
      })() : (() => {
        writeOut(context.stdout, `已登记定时同步任务 ${id}（${mode}，每 ${job.intervalMinutes} 分钟，调度器：${backend}）`);
      })());
return 0;
})();
},
  },
  {
    name: 'remove',
    aliases: ['rm', 'delete'],
    run: async (rest, { context, jobs }) => {
const subFlags = parseFlags(rest);
const subJson = subFlags.json === true;
const id = typeof subFlags.id === 'string' ? subFlags.id.trim() : '';
return (!id) ? (() => {
        writeOut(context.stderr, '用法：zterm sync schedule remove --id <jobId>');
        return 2;
      })() : (async () => {
await uninstallOsSchedule(id, context.env);
await writeScheduleJobs(jobs.filter((j) => j.id !== id), context.env);
((subJson) ? (() => {
        writeOut(context.stdout, JSON.stringify({ ok: true, removedId: id }, null, 2));
      })() : (() => {
        writeOut(context.stdout, `已移除定时同步任务：${id}`);
      })());
return 0;
})();
},
  },
  {
    name: 'run',
    run: async (rest, { context, jobs }) => {
      const subFlags = parseFlags(rest);
      const subJson = subFlags.json === true;
      const filterId = typeof subFlags.id === 'string' ? subFlags.id.trim() : '';
      const selected = filterId ? jobs.filter((j) => j.id === filterId) : jobs;
      const results: unknown[] = [];
      for (const job of selected) {
        results.push(
          job.mode === 'publish'
            ? await publishFolderSync({
                sourceDir: job.source, target: job.target, channel: job.name, excludes: job.exclude,
                concurrency: job.concurrency, auth: job.auth, fetchImpl: context.fetchImpl,
                ztermResolver: context.ztermResolver, signal: context.signal,
              })
            : await pullFolderSync({
                source: job.source, destDir: job.target, channel: job.name, preserve: job.preserve,
                concurrency: job.concurrency, chunkKb: job.chunkKb, bandwidthKbps: job.bandwidthKbps,
                maxRetries: job.retries, auth: job.auth, fetchImpl: context.fetchImpl,
                ztermResolver: context.ztermResolver, signal: context.signal,
              }),
        );
      }
      ((subJson) ? (() => {
        writeOut(context.stdout, JSON.stringify({ ok: true, results }, null, 2));
      })() : (() => {
        writeOut(context.stdout, `已执行 ${results.length} 个同步任务。`);
      })());
      return 0;
    },
  },
];

export const SYNC_SUBCOMMAND_TABLE: readonly CliSubcommandRow<SyncCommandContext>[] = [
  {
    name: 'publish',
    run: async (rest, context) => {
const flags = parseFlags(rest);
const source = typeof flags.source === 'string' ? flags.source : '';
const target = typeof flags.target === 'string' ? flags.target : '';
return (!source || !target) ? (() => {
        writeOut(context.stderr, '用法：zterm sync publish --source <localDir> --target <dirOrUrl>');
        return 2;
      })() : (async () => {
const channel = typeof flags.name === 'string' && flags.name.trim()
        ? flags.name.trim()
        : basename(resolvePath(source)) || 'folder';
const result = await publishFolderSync({
        sourceDir: source,
        target,
        channel,
        excludes: parseCsv(typeof flags.exclude === 'string' ? flags.exclude : undefined),
        concurrency: typeof flags.concurrency === 'string' ? Number(flags.concurrency) : 4,
        auth: typeof flags.auth === 'string' ? flags.auth : context.env?.ZTERM_SYNC_AUTH,
        force: flags.force === true,
        fetchImpl: context.fetchImpl,
        ztermResolver: context.ztermResolver,
        signal: context.signal,
      });
const pushSummary = flags.json === true
        ? JSON.stringify(result, null, 2)
        : !result.changed
          ? `未检测到变化（${result.channel} · ${result.version} · ${result.totalFiles} 文件），跳过发布。`
          : `增量发布成功：${result.channel} v${result.version}（更新 ${result.uploadedFiles}/${result.totalFiles} 文件，删除 ${result.deletedFiles}，传输 ${result.uploadedBytes} bytes）→ ${result.target}`;
writeOut(context.stdout, pushSummary);
return 0;
})();
},
  },
  {
    name: 'pull',
    run: async (rest, context) => {
const flags = parseFlags(rest);
const source = typeof flags.source === 'string' ? flags.source : '';
const dest = typeof flags.dest === 'string'
        ? flags.dest
        : (typeof flags.target === 'string' ? flags.target : '');
return (!source || !dest) ? (() => {
        writeOut(context.stderr, '用法：zterm sync pull --source <dirOrUrl> --dest <localDir>');
        return 2;
      })() : (async () => {
const result = await pullFolderSync({
        source,
        destDir: dest,
        channel: typeof flags.name === 'string' ? flags.name : undefined,
        preserve: parseCsv(typeof flags.preserve === 'string' ? flags.preserve : undefined),
        concurrency: typeof flags.concurrency === 'string' ? Number(flags.concurrency) : 4,
        chunkKb: typeof flags['chunk-kb'] === 'string' ? Number(flags['chunk-kb']) : 1024,
        bandwidthKbps: typeof flags['bandwidth-kbps'] === 'string' ? Number(flags['bandwidth-kbps']) : undefined,
        maxRetries: typeof flags.retries === 'string' ? Number(flags.retries) : 5,
        auth: typeof flags.auth === 'string' ? flags.auth : context.env?.ZTERM_SYNC_AUTH,
        force: flags.force === true,
        fetchImpl: context.fetchImpl,
        ztermResolver: context.ztermResolver,
        signal: context.signal,
      });
const resumeNote = result.resumedBytes > 0 ? `，断点续传 ${result.resumedBytes} bytes` : '';
const pullSummary = flags.json === true
        ? JSON.stringify(result, null, 2)
        : !result.updated
          ? `已是最新（${result.channel} v${result.version}，跳过 ${result.skippedFiles} 文件）→ ${result.destDir}`
          : `增量同步完成：${result.channel} v${result.version}（拉取 ${result.downloadedFiles}、跳过 ${result.skippedFiles}、删除 ${result.deletedFiles}，传输 ${result.transferredBytes} bytes${resumeNote}，${(result as { throughputKBps: number }).throughputKBps} KB/s）→ ${result.destDir}`;
writeOut(context.stdout, pullSummary);
return 0;
})();
},
  },
  {
    name: 'schedule',
    run: async (rest, context) => {
      const jobs = await readScheduleJobs(context.env);
      const effectiveArgs = rest.length === 0 || rest[0]!.startsWith('--') ? ['list', ...rest] : rest;
      return evaluateCliSubcommandTable(SYNC_SCHEDULE_ACTION_TABLE, effectiveArgs, { context, jobs }, {
        onUnknown: (action) => {
          writeOut(context.stderr, `未知 schedule 子命令：${action}`);
          return 2;
        },
      });
    },
  },
  {
    name: 'status',
    run: async (rest, context) => {
      const flags = parseFlags(rest);
      const jobs = await readScheduleJobs(context.env);
      let destState: SyncLocalState | null = null;
      for (let __policyOnce27 = (typeof flags.dest === 'string' && flags.dest.trim()) ? 1 : 0; __policyOnce27-- > 0;) {
        try {
          destState = JSON.parse(await readFile(join(resolvePath(flags.dest as string), '.zterm-sync-state.json'), 'utf8')) as SyncLocalState;
        } catch {
          destState = null;
        }
      }
      ((flags.json === true) ? (() => {
        writeOut(context.stdout, JSON.stringify({ ok: true, jobs, destState }, null, 2));
      })() : (() => {
        writeOut(context.stdout, `已配置同步任务：${jobs.length} 个`);
        ((destState) ? (() => {
          writeOut(context.stdout, `目标目录状态：${destState.channel} v${destState.version}（同步于 ${destState.syncedAt}）`);
        })() : undefined);
      })());
      return 0;
    },
  },
];

export async function runSyncCommand(
  args: readonly string[],
  context: SyncCommandContext,
): Promise<number> {
  const openedConnections = new Map<string, Promise<Awaited<ReturnType<MainContext['connectionFactory']>>>>();
  const ztermResolver: ZtermTransferResolver | undefined = context.ztermResolver
    ?? (context.store && context.accountClient && context.connectionFactory
      ? async (ztermUri: string) => {
const parsed = parseZtermUri(ztermUri);
return (!parsed) ? (() => { throw new Error(`无效的 zterm:// 同步路径：${ztermUri}`); })() : (async () => {
let connPromise = openedConnections.get(parsed.target);
((!connPromise) ? (() => {
            connPromise = (async () => {
const slotNum = parseSlot(parsed.target);
const resolved = await resolveRemoteTarget(
                slotNum !== undefined ? { slot: slotNum } : { device: parsed.target },
                context as MainContext,
              );
return ('errorExitCode' in resolved) ? (() => {
                throw new Error(`无法解析目标设备：${parsed.target}`);
              })() : (async () => {
return context.connectionFactory!(
                resolved.account,
                {
                  deviceId: resolved.server.deviceId,
                  daemonHostId: resolved.server.daemonHostId,
                },
                context.signal,
              );
})();
})();
            openedConnections.set(parsed.target, connPromise);
          })() : undefined);
const connection = await connPromise;
return { connection, remotePath: parsed.remotePath };
})();
}
      : undefined);

  const effectiveContext: SyncCommandContext = ztermResolver
    ? { ...context, ztermResolver }
    : context;

  try {
    return await evaluateCliSubcommandTable(SYNC_SUBCOMMAND_TABLE, args, effectiveContext, {
      helpFlags: ['--help', '-h', 'help'],
      onHelp: () => {
        writeOut(context.stdout, SYNC_HELP);
        return 0;
      },
      onUnknown: (sub) => {
        writeOut(context.stderr, `未知 sync 子命令：${sub}`);
        return 2;
      },
    });
  } catch (err) {
    writeOut(context.stderr, err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    for (const connPromise of openedConnections.values()) {
      const conn = await connPromise.catch(() => null);
      conn?.close('sync-complete');
    }
  }
}
