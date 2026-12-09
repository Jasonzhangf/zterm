import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  buildBasicAuthHeader,
  downloadFileResumable,
  isHttpUrl,
  readRemoteText,
  sha256File,
  writeTargetFileAtomic,
} from './sync-transfer.js';

const execFileAsync = promisify(execFile);

export interface SyncCommandContext {
  stdout: { write: (chunk: string) => unknown };
  stderr: { write: (chunk: string) => unknown };
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface SyncManifest {
  schemaVersion: 'zterm-folder-sync/v1';
  channel: string;
  version: string;
  contentHash: string;
  publishedAt: string;
  publisherHost: string;
  totalFiles: number;
  totalBytes: number;
  archiveFile: string;
  archiveSize: number;
  archiveSha256: string;
  excludes: string[];
}

export interface SyncLocalState {
  channel: string;
  version: string;
  contentHash: string;
  archiveSha256: string;
  syncedAt: string;
  source: string;
  totalBytes: number;
  resumedBytes: number;
  transferredBytes: number;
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
  keep?: number;
  chunkKb?: number;
  bandwidthKbps?: number;
  retries?: number;
  auth?: string;
  createdAt: string;
}

const SYNC_HELP = `用法：
  zterm sync publish --source <localDir> --target <dirOrUrl> [--name <channel>] [--exclude <csv>] [--keep <n>] [--auth <user:pass>] [--force] [--json]
  zterm sync pull --source <dirOrUrl> --dest <localDir> [--name <channel>] [--preserve <csv>] [--chunk-kb <kb>] [--bandwidth-kbps <kbps>] [--retries <n>] [--auth <user:pass>] [--force] [--json]
  zterm sync schedule add --id <jobId> --mode publish|pull --source <src> --target <dst> [--interval <min>] [--name <channel>] [--exclude <csv>] [--preserve <csv>] [--bandwidth-kbps <kbps>] [--chunk-kb <kb>] [--auth <user:pass>] [--json]
  zterm sync schedule list [--json]
  zterm sync schedule remove --id <jobId> [--json]
  zterm sync schedule run [--id <jobId>] [--json]
  zterm sync status [--dest <dir>] [--json]

通用文件夹发布与断点续传同步工具：
  - 支持任意本地/挂载目录（如 T2S SMB）或 HTTP/WebDAV 作为同步中心。
  - 拉取端自动支持 HTTP Range 分片断点续传、SHA-256 校验、令牌桶限速与原子切换。
  - schedule 命令自动注册 macOS LaunchAgent 或 Linux crontab，实现开机/后台定期自动同步。
`;

function writeOut(stream: { write: (chunk: string) => unknown }, text: string) {
  stream.write(text.endsWith('\n') ? text : `${text}\n`);
}

function joinTarget(base: string, ...parts: string[]): string {
  if (isHttpUrl(base)) {
    const cleanBase = base.replace(/\/+$/, '');
    return `${cleanBase}/${parts.map((p) => p.replace(/^\/+|\/+$/g, '')).join('/')}`;
  }
  return join(resolvePath(base), ...parts);
}

function resolvePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/')) return join(homedir(), trimmed.slice(2));
  return resolve(trimmed);
}

function ztermHome(env?: NodeJS.ProcessEnv): string {
  return env?.ZTERM_HOME ? resolvePath(env.ZTERM_HOME) : join(homedir(), '.zterm');
}

function parseCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function shouldExclude(relPath: string, excludes: string[]): boolean {
  const parts = relPath.split('/');
  for (const pat of excludes) {
    const clean = pat.replace(/^\/+|\/+$/g, '');
    if (!clean) continue;
    if (relPath === clean || relPath.startsWith(`${clean}/`) || parts.includes(clean)) {
      return true;
    }
  }
  return false;
}

async function scanDirectoryContentHash(
  rootDir: string,
  excludes: string[],
): Promise<{ contentHash: string; totalFiles: number; totalBytes: number }> {
  const entries: Array<{ rel: string; size: number; mtimeMs: number }> = [];

  async function walk(current: string) {
    const items = await readdir(current, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      const full = join(current, item.name);
      const rel = relative(rootDir, full).split('\\').join('/');
      if (shouldExclude(rel, excludes)) continue;
      if (item.isDirectory()) {
        await walk(full);
      } else if (item.isFile() || item.isSymbolicLink()) {
        const st = await stat(full).catch(() => null);
        if (st && st.isFile()) {
          entries.push({ rel, size: st.size, mtimeMs: Math.trunc(st.mtimeMs) });
        }
      }
    }
  }

  await walk(rootDir);
  const hash = createHash('sha256');
  let totalBytes = 0;
  for (const e of entries) {
    totalBytes += e.size;
    hash.update(`${e.rel}\0${e.size}\0${e.mtimeMs}\n`);
  }
  return {
    contentHash: hash.digest('hex'),
    totalFiles: entries.length,
    totalBytes,
  };
}

function formatVersionStamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

async function createTarGz(sourceDir: string, outArchive: string, excludes: string[]): Promise<void> {
  const tarArgs = ['-czf', outArchive];
  for (const pat of excludes) {
    tarArgs.push('--exclude', pat);
  }
  tarArgs.push('-C', sourceDir, '.');
  await execFileAsync('tar', tarArgs, { maxBuffer: 16 * 1024 * 1024 });
}

async function extractTarGz(archivePath: string, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true });
  await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir], { maxBuffer: 16 * 1024 * 1024 });
}

export async function publishFolderSync(options: {
  sourceDir: string;
  target: string;
  channel: string;
  excludes?: string[];
  keepArchives?: number;
  auth?: string;
  force?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}) {
  const srcRoot = resolvePath(options.sourceDir);
  const st = await stat(srcRoot).catch(() => null);
  if (!st || !st.isDirectory()) {
    throw new Error(`源目录不存在：${srcRoot}`);
  }
  const excludes = [...new Set([
    '.DS_Store',
    '.git',
    '.zterm-sync-state.json',
    '.zterm-sync-part',
    ...(options.excludes ?? []),
  ])];
  const authHeader = buildBasicAuthHeader(options.auth);
  const scan = await scanDirectoryContentHash(srcRoot, excludes);
  const manifestUrlOrPath = joinTarget(options.target, 'latest', 'manifest.json');

  if (!options.force) {
    const existingRaw = await readRemoteText(manifestUrlOrPath, {
      authHeader,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    }).catch(() => null);
    if (existingRaw) {
      try {
        const existing = JSON.parse(existingRaw) as Partial<SyncManifest>;
        if (existing.contentHash && existing.contentHash === scan.contentHash) {
          return {
            ok: true,
            changed: false,
            channel: options.channel,
            version: existing.version ?? 'unchanged',
            totalFiles: scan.totalFiles,
            totalBytes: scan.totalBytes,
            target: options.target,
          };
        }
      } catch {
        // ignore invalid old manifest
      }
    }
  }

  const version = formatVersionStamp();
  const archiveFile = `${options.channel}-latest.tar.gz`;
  const tempDir = join(ztermHome(), 'sync-tmp');
  await mkdir(tempDir, { recursive: true });
  const tempArchive = join(tempDir, `${options.channel}-${version}-${process.pid}.tar.gz`);

  try {
    await createTarGz(srcRoot, tempArchive, excludes);
    const archiveStat = await stat(tempArchive);
    const archiveSha256 = await sha256File(tempArchive);

    const manifest: SyncManifest = {
      schemaVersion: 'zterm-folder-sync/v1',
      channel: options.channel,
      version,
      contentHash: scan.contentHash,
      publishedAt: new Date().toISOString(),
      publisherHost: hostname(),
      totalFiles: scan.totalFiles,
      totalBytes: scan.totalBytes,
      archiveFile,
      archiveSize: archiveStat.size,
      archiveSha256,
      excludes,
    };

    const latestArchiveDest = joinTarget(options.target, 'latest', archiveFile);
    await writeTargetFileAtomic({
      localSourcePath: tempArchive,
      target: latestArchiveDest,
      authHeader,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    });

    const keep = Math.max(0, options.keepArchives ?? 10);
    if (keep > 0) {
      const archiveHistName = `${options.channel}-${version}.tar.gz`;
      const archiveHistDest = joinTarget(options.target, 'archives', archiveHistName);
      await writeTargetFileAtomic({
        localSourcePath: tempArchive,
        target: archiveHistDest,
        authHeader,
        fetchImpl: options.fetchImpl,
        signal: options.signal,
      }).catch(() => {});

      if (!isHttpUrl(options.target)) {
        const archivesDir = joinTarget(options.target, 'archives');
        const files = (await readdir(archivesDir).catch(() => []))
          .filter((f) => f.startsWith(`${options.channel}-`) && f.endsWith('.tar.gz'))
          .sort();
        while (files.length > keep) {
          const oldest = files.shift();
          if (oldest) await rm(join(archivesDir, oldest), { force: true }).catch(() => {});
        }
      }
    }

    await writeTargetFileAtomic({
      textContent: `${JSON.stringify(manifest, null, 2)}\n`,
      target: manifestUrlOrPath,
      authHeader,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    });

    return {
      ok: true,
      changed: true,
      channel: options.channel,
      version,
      totalFiles: scan.totalFiles,
      totalBytes: scan.totalBytes,
      archiveSize: archiveStat.size,
      archiveSha256,
      target: options.target,
    };
  } finally {
    await rm(tempArchive, { force: true }).catch(() => {});
  }
}

export async function pullFolderSync(options: {
  source: string;
  destDir: string;
  channel?: string;
  preserve?: string[];
  chunkKb?: number;
  bandwidthKbps?: number;
  maxRetries?: number;
  auth?: string;
  force?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}) {
  const destRoot = resolvePath(options.destDir);
  const authHeader = buildBasicAuthHeader(options.auth);
  const manifestSource = joinTarget(options.source, 'latest', 'manifest.json');
  const rawManifest = await readRemoteText(manifestSource, {
    authHeader,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  });
  if (!rawManifest) {
    throw new Error(`未找到同步清单：${manifestSource}`);
  }
  const manifest = JSON.parse(rawManifest) as SyncManifest;
  if (!manifest.archiveFile || !manifest.archiveSha256) {
    throw new Error(`同步清单格式无效：${manifestSource}`);
  }

  const stateFile = join(destRoot, '.zterm-sync-state.json');
  if (!options.force) {
    try {
      const prev = JSON.parse(await readFile(stateFile, 'utf8')) as Partial<SyncLocalState>;
      if (prev.archiveSha256 === manifest.archiveSha256 && prev.version === manifest.version) {
        return {
          ok: true,
          updated: false,
          channel: manifest.channel,
          version: manifest.version,
          destDir: destRoot,
          resumedBytes: 0,
          transferredBytes: 0,
        };
      }
    } catch {
      // first sync or missing state
    }
  }

  const partDir = join(destRoot, '.zterm-sync-part');
  const partPath = join(partDir, `${manifest.archiveFile}.${manifest.archiveSha256.slice(0, 12)}.part`);
  const archiveSource = joinTarget(options.source, 'latest', manifest.archiveFile);

  const dl = await downloadFileResumable({
    source: archiveSource,
    partPath,
    expectedSize: manifest.archiveSize,
    expectedSha256: manifest.archiveSha256,
    chunkBytes: (options.chunkKb ?? 1024) * 1024,
    bandwidthKbps: options.bandwidthKbps,
    maxRetries: options.maxRetries ?? 5,
    authHeader,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
  });

  const stagingDir = `${destRoot}.zterm-staging-${process.pid}-${Date.now()}`;
  const backupDir = `${destRoot}.zterm-prev-${process.pid}-${Date.now()}`;
  const preserveList = [...new Set(options.preserve ?? [])];

  try {
    await extractTarGz(partPath, stagingDir);

    // Carry over preserved local subpaths (e.g. .system) from existing destRoot
    for (const rel of preserveList) {
      const cleanRel = rel.replace(/^\/+|\/+$/g, '');
      if (!cleanRel) continue;
      const existingItem = join(destRoot, cleanRel);
      const targetItem = join(stagingDir, cleanRel);
      const existingStat = await stat(existingItem).catch(() => null);
      if (existingStat) {
        await rm(targetItem, { recursive: true, force: true }).catch(() => {});
        await mkdir(dirname(targetItem), { recursive: true });
        await rename(existingItem, targetItem);
      }
    }

    const nextState: SyncLocalState = {
      channel: manifest.channel,
      version: manifest.version,
      contentHash: manifest.contentHash,
      archiveSha256: manifest.archiveSha256,
      syncedAt: new Date().toISOString(),
      source: options.source,
      totalBytes: dl.totalBytes,
      resumedBytes: dl.resumedBytes,
      transferredBytes: dl.transferredBytes,
    };
    await writeFile(join(stagingDir, '.zterm-sync-state.json'), `${JSON.stringify(nextState, null, 2)}\n`, 'utf8');

    const destExists = await stat(destRoot).then(() => true).catch(() => false);
    if (destExists) {
      await rename(destRoot, backupDir);
    }
    try {
      await rename(stagingDir, destRoot);
    } catch (swapErr) {
      if (destExists) {
        await rename(backupDir, destRoot).catch(() => {});
      }
      throw swapErr;
    }
    if (destExists) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
    await rm(partDir, { recursive: true, force: true }).catch(() => {});

    return {
      ok: true,
      updated: true,
      channel: manifest.channel,
      version: manifest.version,
      destDir: destRoot,
      totalFiles: manifest.totalFiles,
      totalBytes: dl.totalBytes,
      resumedBytes: dl.resumedBytes,
      transferredBytes: dl.transferredBytes,
      throughputKBps: dl.throughputKBps,
    };
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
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
  if (job.exclude?.length) argv.push('--exclude', job.exclude.join(','));
  if (job.preserve?.length) argv.push('--preserve', job.preserve.join(','));
  if (job.keep !== undefined) argv.push('--keep', String(job.keep));
  if (job.chunkKb !== undefined) argv.push('--chunk-kb', String(job.chunkKb));
  if (job.bandwidthKbps !== undefined) argv.push('--bandwidth-kbps', String(job.bandwidthKbps));
  if (job.retries !== undefined) argv.push('--retries', String(job.retries));
  if (job.auth) argv.push('--auth', job.auth);
  return argv;
}

async function installOsSchedule(job: SyncScheduleJob, env?: NodeJS.ProcessEnv): Promise<string> {
  if (env?.ZTERM_SYNC_SKIP_OS_SCHEDULE === '1') {
    return 'skipped-by-env';
  }
  const safeId = job.id.replace(/[^a-zA-Z0-9._-]/g, '_');
  const ztermBin = process.argv[1] && process.argv[1].endsWith('.mjs')
    ? process.execPath
    : 'zterm';
  const programArgs = ztermBin === process.execPath
    ? [process.execPath, process.argv[1], ...buildJobArgv(job)]
    : ['zterm', ...buildJobArgv(job)];

  if (process.platform === 'darwin') {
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
  <integer>${Math.max(60, Math.round(job.intervalMinutes * 60))}</integer>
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
  }

  // Linux crontab
  const marker = `# zterm-sync:${safeId}`;
  const mins = Math.max(1, Math.min(59, Math.round(job.intervalMinutes)));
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
}

async function uninstallOsSchedule(jobId: string, env?: NodeJS.ProcessEnv): Promise<void> {
  if (env?.ZTERM_SYNC_SKIP_OS_SCHEDULE === '1') return;
  const safeId = jobId.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (process.platform === 'darwin') {
    const plistPath = join(homedir(), 'Library', 'LaunchAgents', `com.zterm.sync.${safeId}.plist`);
    await execFileAsync('launchctl', ['unload', plistPath]).catch(() => {});
    await rm(plistPath, { force: true }).catch(() => {});
    return;
  }
  const marker = `# zterm-sync:${safeId}`;
  const existing = await execFileAsync('crontab', ['-l']).then((r) => r.stdout).catch(() => '');
  if (!existing.includes(marker)) return;
  const filtered = existing.split('\n').filter((line) => line.trim() && !line.includes(marker));
  const { spawn } = await import('node:child_process');
  await new Promise<void>((resolvePromise) => {
    const child = spawn('crontab', ['-'], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin.write(filtered.length > 0 ? `${filtered.join('\n')}\n` : '');
    child.stdin.end();
    child.on('exit', () => resolvePromise());
    child.on('error', () => resolvePromise());
  });
}

function parseFlags(args: readonly string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

export async function runSyncCommand(
  args: readonly string[],
  context: SyncCommandContext,
): Promise<number> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    writeOut(context.stdout, SYNC_HELP);
    return 0;
  }

  const sub = args[0];
  const rest = args.slice(1);
  const flags = parseFlags(rest);
  const jsonOutput = flags.json === true;

  try {
    if (sub === 'publish') {
      const source = typeof flags.source === 'string' ? flags.source : '';
      const target = typeof flags.target === 'string' ? flags.target : '';
      if (!source || !target) {
        writeOut(context.stderr, '用法：zterm sync publish --source <localDir> --target <dirOrUrl>');
        return 2;
      }
      const channel = typeof flags.name === 'string' && flags.name.trim()
        ? flags.name.trim()
        : basename(resolvePath(source)) || 'folder';
      const result = await publishFolderSync({
        sourceDir: source,
        target,
        channel,
        excludes: parseCsv(typeof flags.exclude === 'string' ? flags.exclude : undefined),
        keepArchives: typeof flags.keep === 'string' ? Number(flags.keep) : 10,
        auth: typeof flags.auth === 'string' ? flags.auth : context.env?.ZTERM_SYNC_AUTH,
        force: flags.force === true,
        fetchImpl: context.fetchImpl,
        signal: context.signal,
      });
      if (jsonOutput) {
        writeOut(context.stdout, JSON.stringify(result, null, 2));
      } else if (!result.changed) {
        writeOut(context.stdout, `未检测到变化（${result.channel} · ${result.version} · ${result.totalFiles} 个文件），跳过发布。`);
      } else {
        writeOut(
          context.stdout,
          `发布成功：${result.channel} v${result.version}（${result.totalFiles} 文件，压缩后 ${result.archiveSize} bytes）→ ${result.target}`,
        );
      }
      return 0;
    }

    if (sub === 'pull') {
      const source = typeof flags.source === 'string' ? flags.source : '';
      const dest = typeof flags.dest === 'string'
        ? flags.dest
        : (typeof flags.target === 'string' ? flags.target : '');
      if (!source || !dest) {
        writeOut(context.stderr, '用法：zterm sync pull --source <dirOrUrl> --dest <localDir>');
        return 2;
      }
      const result = await pullFolderSync({
        source,
        destDir: dest,
        channel: typeof flags.name === 'string' ? flags.name : undefined,
        preserve: parseCsv(typeof flags.preserve === 'string' ? flags.preserve : undefined),
        chunkKb: typeof flags['chunk-kb'] === 'string' ? Number(flags['chunk-kb']) : 1024,
        bandwidthKbps: typeof flags['bandwidth-kbps'] === 'string' ? Number(flags['bandwidth-kbps']) : undefined,
        maxRetries: typeof flags.retries === 'string' ? Number(flags.retries) : 5,
        auth: typeof flags.auth === 'string' ? flags.auth : context.env?.ZTERM_SYNC_AUTH,
        force: flags.force === true,
        fetchImpl: context.fetchImpl,
        signal: context.signal,
      });
      if (jsonOutput) {
        writeOut(context.stdout, JSON.stringify(result, null, 2));
      } else if (!result.updated) {
        writeOut(context.stdout, `已是最新（${result.channel} v${result.version}）→ ${result.destDir}`);
      } else {
        const resumeNote = result.resumedBytes > 0 ? `，断点续传 ${result.resumedBytes} bytes` : '';
        writeOut(
          context.stdout,
          `同步完成：${result.channel} v${result.version}（${result.totalFiles} 文件，传输 ${result.transferredBytes} bytes${resumeNote}，${result.throughputKBps} KB/s）→ ${result.destDir}`,
        );
      }
      return 0;
    }

    if (sub === 'schedule') {
      const action = rest[0] || 'list';
      const subFlags = parseFlags(rest.slice(1));
      const subJson = subFlags.json === true;
      const jobs = await readScheduleJobs(context.env);

      if (action === 'list' || action === 'ls') {
        if (subJson) {
          writeOut(context.stdout, JSON.stringify({ ok: true, jobs }, null, 2));
        } else if (jobs.length === 0) {
          writeOut(context.stdout, '当前没有配置定时同步任务。');
        } else {
          for (const j of jobs) {
            writeOut(
              context.stdout,
              `${j.id}\t${j.mode}\t每 ${j.intervalMinutes} 分钟\t${j.source} → ${j.target}`,
            );
          }
        }
        return 0;
      }

      if (action === 'add') {
        const id = typeof subFlags.id === 'string' ? subFlags.id.trim() : '';
        const mode = subFlags.mode === 'publish' || subFlags.mode === 'pull' ? subFlags.mode : null;
        const source = typeof subFlags.source === 'string' ? subFlags.source.trim() : '';
        const target = typeof subFlags.target === 'string'
          ? subFlags.target.trim()
          : (typeof subFlags.dest === 'string' ? subFlags.dest.trim() : '');
        if (!id || !mode || !source || !target) {
          writeOut(context.stderr, '用法：zterm sync schedule add --id <jobId> --mode publish|pull --source <src> --target <dst> [--interval <min>]');
          return 2;
        }
        const job: SyncScheduleJob = {
          id,
          mode,
          source,
          target,
          name: typeof subFlags.name === 'string' && subFlags.name.trim() ? subFlags.name.trim() : id,
          intervalMinutes: typeof subFlags.interval === 'string' ? Math.max(1, Number(subFlags.interval) || 30) : 30,
          exclude: parseCsv(typeof subFlags.exclude === 'string' ? subFlags.exclude : undefined),
          preserve: parseCsv(typeof subFlags.preserve === 'string' ? subFlags.preserve : undefined),
          keep: typeof subFlags.keep === 'string' ? Number(subFlags.keep) : undefined,
          chunkKb: typeof subFlags['chunk-kb'] === 'string' ? Number(subFlags['chunk-kb']) : undefined,
          bandwidthKbps: typeof subFlags['bandwidth-kbps'] === 'string' ? Number(subFlags['bandwidth-kbps']) : undefined,
          retries: typeof subFlags.retries === 'string' ? Number(subFlags.retries) : undefined,
          auth: typeof subFlags.auth === 'string' ? subFlags.auth : undefined,
          createdAt: new Date().toISOString(),
        };
        const nextJobs = [...jobs.filter((j) => j.id !== id), job];
        await writeScheduleJobs(nextJobs, context.env);
        const backend = await installOsSchedule(job, context.env);
        if (subJson) {
          writeOut(context.stdout, JSON.stringify({ ok: true, job, scheduler: backend }, null, 2));
        } else {
          writeOut(context.stdout, `已登记定时同步任务 ${id}（${mode}，每 ${job.intervalMinutes} 分钟，调度器：${backend}）`);
        }
        return 0;
      }

      if (action === 'remove' || action === 'rm' || action === 'delete') {
        const id = typeof subFlags.id === 'string' ? subFlags.id.trim() : '';
        if (!id) {
          writeOut(context.stderr, '用法：zterm sync schedule remove --id <jobId>');
          return 2;
        }
        await uninstallOsSchedule(id, context.env);
        const nextJobs = jobs.filter((j) => j.id !== id);
        await writeScheduleJobs(nextJobs, context.env);
        if (subJson) {
          writeOut(context.stdout, JSON.stringify({ ok: true, removedId: id }, null, 2));
        } else {
          writeOut(context.stdout, `已移除定时同步任务：${id}`);
        }
        return 0;
      }

      if (action === 'run') {
        const filterId = typeof subFlags.id === 'string' ? subFlags.id.trim() : '';
        const selected = filterId ? jobs.filter((j) => j.id === filterId) : jobs;
        const results: unknown[] = [];
        for (const job of selected) {
          if (job.mode === 'publish') {
            results.push(await publishFolderSync({
              sourceDir: job.source,
              target: job.target,
              channel: job.name,
              excludes: job.exclude,
              keepArchives: job.keep,
              auth: job.auth,
              fetchImpl: context.fetchImpl,
              signal: context.signal,
            }));
          } else {
            results.push(await pullFolderSync({
              source: job.source,
              destDir: job.target,
              channel: job.name,
              preserve: job.preserve,
              chunkKb: job.chunkKb,
              bandwidthKbps: job.bandwidthKbps,
              maxRetries: job.retries,
              auth: job.auth,
              fetchImpl: context.fetchImpl,
              signal: context.signal,
            }));
          }
        }
        if (subJson) {
          writeOut(context.stdout, JSON.stringify({ ok: true, results }, null, 2));
        } else {
          writeOut(context.stdout, `已执行 ${results.length} 个同步任务。`);
        }
        return 0;
      }

      writeOut(context.stderr, `未知 schedule 子命令：${action}`);
      return 2;
    }

    if (sub === 'status') {
      const jobs = await readScheduleJobs(context.env);
      let destState: SyncLocalState | null = null;
      if (typeof flags.dest === 'string' && flags.dest.trim()) {
        try {
          destState = JSON.parse(await readFile(join(resolvePath(flags.dest), '.zterm-sync-state.json'), 'utf8')) as SyncLocalState;
        } catch {
          destState = null;
        }
      }
      if (jsonOutput) {
        writeOut(context.stdout, JSON.stringify({ ok: true, jobs, destState }, null, 2));
      } else {
        writeOut(context.stdout, `已配置同步任务：${jobs.length} 个`);
        if (destState) {
          writeOut(context.stdout, `目标目录状态：${destState.channel} v${destState.version}（同步于 ${destState.syncedAt}）`);
        }
      }
      return 0;
    }

    writeOut(context.stderr, `未知 sync 子命令：${sub}`);
    return 2;
  } catch (err) {
    writeOut(context.stderr, err instanceof Error ? err.message : String(err));
    return 1;
  }
}
