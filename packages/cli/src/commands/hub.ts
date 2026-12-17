import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_BEST_ROUTE_CHIP,
  FILE_HUB_BEST_ROUTE_TABLE,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_T2S_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  upsertFileHubManifestItem,
  type FileHubDirectPath,
  type FileHubItem,
  type FileHubManifest,
  type FileHubRoutePreference,
  type FileHubRoutePlan,
} from '../../../shared/src/operators/file-hub-chips.js';
import {
  DEFAULT_REMOTE_INBOX_DIR,
  downloadRemoteFile,
  uploadRemoteFile,
} from '../remote-transfer.js';
import { appendTransferLog } from '../transfer-log.js';
import { readStoredCliAuth } from './auth.js';
import {
  commandExitCode,
  hasHelp,
  printCommandFailure,
  refreshAuthenticatedAccount,
  usage,
  usageFailure,
  writeLine,
  type MainContext,
} from './cli-context.js';
import { resolveRemoteTarget } from './remote-ops.js';
import { serverChoices, type SlotServerChoice } from './slots.js';

const execFileAsync = promisify(execFile);

export const HUB_HELP = `用法：
  zterm hub put <file> [--to <device1,device2|all>] [--route auto|direct|t2s] [--message <text>] [--agent <@agent>] [--ttl <48h|7d|0>] [--json]
  zterm hub list [--json]
  zterm hub get <itemId|fileName> [--out <dir>] [--no-resume] [--json]
  zterm hub rm <itemId> [--json]

跨端文件中转站（基于 T2S NAS 根目录 zterm-hub/ 与最佳链路自动选择）：
  - 单台在线设备优先走 LAN / Tailscale 点对点直传；多设备投递或离线设备自动落盘 T2S 中转站。
  - 本机已挂载 ~/Mounts/t2s-nvme11 时直接高速读写，未挂载时自动通过 zterm t2s 通道传输。
`;

import type { AuthenticatedAccount } from '../account-client.js';

type HubStorageBackend =
  | { kind: 'local-mount'; rootDir: string }
  | { kind: 'remote-t2s'; rootDir: string; server: SlotServerChoice; account: AuthenticatedAccount };

function nextFlagValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith('--')) {
    throw usageFailure(`${flag} 需要一个值。`);
  }
  return value;
}

function parseTargets(values: string[]): string[] {
  const out: string[] = [];
  for (const val of values) {
    for (const part of val.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed.toLowerCase() === 'all' || trimmed === '*') return ['*'];
      if (!out.includes(trimmed)) out.push(trimmed);
    }
  }
  return out.length > 0 ? out : ['*'];
}

function parseTtlMs(raw?: string): number | undefined {
  if (!raw) return DEFAULT_FILE_HUB_TTL_MS;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '0' || trimmed === 'none' || trimmed === 'never') return undefined;
  const match = /^(\d+)(s|m|h|d)$/.exec(trimmed);
  if (!match) {
    throw usageFailure(`无效的 --ttl 值 "${raw}"（示例：48h、7d、30m、0）`);
  }
  const value = Number(match[1]);
  const unit = match[2] as 's' | 'm' | 'h' | 'd';
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  return value * mult;
}

async function computeSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolvePromise());
  });
  return hash.digest('hex');
}

function resolveDefaultMountHubDir(): string {
  const override = process.env.ZTERM_HUB_MOUNT_DIR?.trim();
  if (override) return override;
  return join(homedir(), 'Mounts', 't2s-nvme11', FILE_HUB_T2S_DIR_NAME);
}

async function isMountHubAccessible(hubDir: string): Promise<boolean> {
  if (process.env.ZTERM_HUB_MOUNT_DIR?.trim()) {
    return true;
  }
  const mountParent = dirname(hubDir);
  try {
    const info = await stat(mountParent);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function resolveHubStorageBackend(
  context: MainContext,
): Promise<HubStorageBackend | { errorExitCode: number }> {
  const localMountHub = resolveDefaultMountHubDir();
  if (await isMountHubAccessible(localMountHub)) {
    await mkdir(localMountHub, { recursive: true });
    return { kind: 'local-mount', rootDir: localMountHub };
  }

  const stored = await readStoredCliAuth(context.store, context.signal);
  if (!stored) {
    writeLine(context.stderr, 'T2S 共享目录未挂载且当前未登录，请先挂载 ~/Mounts/t2s-nvme11 或运行 zterm login。');
    return { errorExitCode: 1 };
  }
  const account = await refreshAuthenticatedAccount(
    stored,
    context.accountClient,
    context.signal,
    { store: context.store },
  );
  if (!account) {
    return { errorExitCode: 1 };
  }
  const choices = serverChoices(account.directory);
  const t2s = choices.find((s) => s.deviceId === 't2s' || s.displayName.toLowerCase().includes('t2s'));
  if (!t2s || !t2s.presence.connected) {
    writeLine(context.stderr, 'T2S 设备当前不在线且本地未挂载 ~/Mounts/t2s-nvme11。');
    return { errorExitCode: 1 };
  }
  return {
    kind: 'remote-t2s',
    rootDir: FILE_HUB_T2S_PHYSICAL_ROOT,
    server: t2s,
    account,
  };
}

async function readManifestFromBackend(
  backend: HubStorageBackend,
  context: MainContext,
): Promise<FileHubManifest | null> {
  if (backend.kind === 'local-mount') {
    const manifestPath = join(backend.rootDir, FILE_HUB_MANIFEST_NAME);
    try {
      const raw = await readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as FileHubManifest;
      if (parsed && parsed.schemaVersion === 'zterm-file-hub/v1' && Array.isArray(parsed.items)) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  const conn = await context.connectionFactory(
    backend.account,
    {
      deviceId: backend.server.deviceId,
      daemonHostId: backend.server.daemonHostId,
    },
    context.signal,
  );
  const tmpDir = join(homedir(), '.zterm', 'tmp-hub');
  await mkdir(tmpDir, { recursive: true });
  const tmpManifest = join(tmpDir, `manifest-${randomUUID()}.json`);
  try {
    await downloadRemoteFile({
      connection: conn,
      remotePath: `${backend.rootDir}/${FILE_HUB_MANIFEST_NAME}`,
      localPath: tmpManifest,
      resume: false,
      signal: context.signal,
    });
    const raw = await readFile(tmpManifest, 'utf8');
    const parsed = JSON.parse(raw) as FileHubManifest;
    if (parsed && parsed.schemaVersion === 'zterm-file-hub/v1' && Array.isArray(parsed.items)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  } finally {
    await rm(tmpManifest, { force: true }).catch(() => undefined);
    await conn.close();
  }
}

async function writeManifestToBackend(
  backend: HubStorageBackend,
  manifest: FileHubManifest,
  context: MainContext,
): Promise<void> {
  const payload = `${JSON.stringify(manifest, null, 2)}\n`;
  if (backend.kind === 'local-mount') {
    await mkdir(backend.rootDir, { recursive: true });
    await writeFile(join(backend.rootDir, FILE_HUB_MANIFEST_NAME), payload, 'utf8');
    return;
  }

  const conn = await context.connectionFactory(
    backend.account,
    {
      deviceId: backend.server.deviceId,
      daemonHostId: backend.server.daemonHostId,
    },
    context.signal,
  );
  const tmpDir = join(homedir(), '.zterm', 'tmp-hub');
  await mkdir(tmpDir, { recursive: true });
  const tmpManifest = join(tmpDir, `manifest-${randomUUID()}.json`);
  try {
    await writeFile(tmpManifest, payload, 'utf8');
    await uploadRemoteFile({
      connection: conn,
      localPath: tmpManifest,
      remoteDir: backend.rootDir,
      fileName: FILE_HUB_MANIFEST_NAME,
      resume: false,
      signal: context.signal,
    });
  } finally {
    await rm(tmpManifest, { force: true }).catch(() => undefined);
    await conn.close();
  }
}

function inferDirectPath(server?: SlotServerChoice): FileHubDirectPath {
  const endpoints = server?.endpoints ?? [];
  const hosts = endpoints.map((e) => e.host);
  if (hosts.some((h) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h))) return 'lan';
  if (hosts.some((h) => /^100\./.test(h))) return 'tailscale';
  return 'none';
}

async function notifyAgentIfRequested(
  agent: string | undefined,
  summary: string,
): Promise<{ notified: boolean; error?: string }> {
  if (!agent) return { notified: false };
  try {
    await execFileAsync('acomm', ['send', '--to', agent, '--message', summary], { timeout: 10_000 });
    return { notified: true };
  } catch (err) {
    return {
      notified: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function runHubPut(args: string[], context: MainContext): Promise<number> {
  if (hasHelp(args)) {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  }

  let fileArg = '';
  const targetValues: string[] = [];
  let routePref: FileHubRoutePreference = 'auto';
  let message: string | undefined;
  let agent: string | undefined;
  let ttlRaw: string | undefined;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--json') {
      jsonOutput = true;
    } else if (arg === '--to') {
      const val = nextFlagValue(args, i, '--to');
      targetValues.push(val);
      i += 1;
    } else if (arg === '--route') {
      const val = nextFlagValue(args, i, '--route');
      if (val !== 'auto' && val !== 'direct' && val !== 't2s') {
        return usage(context.stderr, `--route 仅支持 auto|direct|t2s，收到 "${val}"`);
      }
      routePref = val;
      i += 1;
    } else if (arg === '--message') {
      message = nextFlagValue(args, i, '--message');
      i += 1;
    } else if (arg === '--agent') {
      agent = nextFlagValue(args, i, '--agent');
      i += 1;
    } else if (arg === '--ttl') {
      ttlRaw = nextFlagValue(args, i, '--ttl');
      i += 1;
    } else if (arg.startsWith('-')) {
      return usage(context.stderr, `未知选项：${arg}`);
    } else if (!fileArg) {
      fileArg = arg;
    } else {
      return usage(context.stderr, `多余参数：${arg}`);
    }
  }

  if (!fileArg) {
    return usage(context.stderr, 'zterm hub put <file> 必须指定本地文件路径。');
  }

  const localPath = resolve(fileArg);
  const fileStat = await stat(localPath);
  if (!fileStat.isFile()) {
    writeLine(context.stderr, `不是有效文件：${localPath}`);
    return 1;
  }

  const targets = parseTargets(targetValues);
  const ttlMs = parseTtlMs(ttlRaw);
  const fileName = basename(localPath);
  const sha256 = await computeSha256(localPath);

  // Probe local T2S availability & optional single target online/path status
  const localMountAccessible = await isMountHubAccessible(resolveDefaultMountHubDir());
  let singlePeerChoice: SlotServerChoice | undefined;
  const storedAuth = await readStoredCliAuth(context.store, context.signal);
  const account = storedAuth
    ? await refreshAuthenticatedAccount(
      storedAuth,
      context.accountClient,
      context.signal,
      { store: context.store },
    ).catch(() => undefined)
    : undefined;
  let choices: SlotServerChoice[] = [];
  if (account) {
    choices = serverChoices(account.directory);
  }
  const t2sOnline = choices.some((s) => (s.deviceId === 't2s' || s.displayName.toLowerCase().includes('t2s')) && s.presence.connected);
  const t2sAvailable = localMountAccessible || t2sOnline;

  const isSingleTarget = targets.length === 1 && targets[0] !== '*';
  if (isSingleTarget) {
    const q = targets[0]!.toLowerCase();
    singlePeerChoice = choices.find(
      (s) => s.deviceId.toLowerCase() === q || s.displayName.toLowerCase().includes(q),
    );
  }

  const targetScope = isSingleTarget && singlePeerChoice?.presence.connected ? 'single-online' : 'multi-or-offline';
  const directPath: FileHubDirectPath = isSingleTarget && singlePeerChoice?.presence.connected
    ? inferDirectPath(singlePeerChoice)
    : 'none';

  const routePlan: FileHubRoutePlan = FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
    preference: routePref,
    targetScope,
    t2sAvailable,
    directPath,
  });

  const nowMs = Date.now();
  const itemId = `hub-${nowMs.toString(36)}-${randomUUID().slice(0, 8)}`;
  const sourceDevice = hostname();

  if (routePlan.usesT2sHub) {
    const backend = await resolveHubStorageBackend(context);
    if ('errorExitCode' in backend) return backend.errorExitCode;

    const hubRelPath = `items/${itemId}/${fileName}`;
    if (backend.kind === 'local-mount') {
      const destFile = join(backend.rootDir, hubRelPath);
      await mkdir(dirname(destFile), { recursive: true });
      await copyFile(localPath, destFile);
    } else {
      const conn = await context.connectionFactory(
        backend.account,
        {
          deviceId: backend.server.deviceId,
          daemonHostId: backend.server.daemonHostId,
        },
        context.signal,
      );
      try {
        await uploadRemoteFile({
          connection: conn,
          localPath,
          remoteDir: `${backend.rootDir}/items/${itemId}`,
          fileName,
          resume: true,
          logContext: {
            op: 'upload',
            target: backend.server.deviceId,
          },
          signal: context.signal,
        });
      } finally {
        await conn.close();
      }
    }

    const item: FileHubItem = {
      itemId,
      fileName,
      bytes: fileStat.size,
      sha256,
      sourceDevice,
      targetDevices: targets,
      route: routePlan.route,
      storageKind: 't2s-hub',
      hubRelPath,
      ...(message ? { message } : {}),
      ...(agent ? { agent } : {}),
      createdAt: new Date(nowMs).toISOString(),
      ...(ttlMs !== undefined ? { expiresAt: new Date(nowMs + ttlMs).toISOString() } : {}),
    };

    const existing = await readManifestFromBackend(backend, context);
    const updated = upsertFileHubManifestItem(existing, item, nowMs);
    await writeManifestToBackend(backend, updated, context);

    await appendTransferLog({
      op: 'upload',
      status: 'completed',
      localPath,
      remotePath: `${backend.rootDir}/${hubRelPath}`,
      target: 't2s',
      bytes: fileStat.size,
      sha256,
    });

    const agentNotice = await notifyAgentIfRequested(
      agent,
      `[zterm hub] ${sourceDevice} 已投放文件 ${fileName} (${fileStat.size} bytes, id=${itemId}) 至 T2S 中转站${message ? `：${message}` : ''}。取件命令：zterm hub get ${itemId}`,
    );

    if (jsonOutput) {
      writeLine(context.stdout, JSON.stringify({ ok: true, routePlan, item, agentNotice }, null, 2));
    } else {
      writeLine(context.stdout, `已投放至文件中转站 (${routePlan.label})：${itemId} (${fileName}, ${fileStat.size} bytes)`);
    }
    return 0;
  }

  // Direct peer route
  if (!isSingleTarget) {
    writeLine(context.stderr, '直传模式必须通过 --to <device> 指定单个在线目标设备。');
    return 1;
  }

  const resolved = await resolveRemoteTarget({ device: targets[0] }, context);
  if ('errorExitCode' in resolved) return resolved.errorExitCode;

  const conn = await context.connectionFactory(
    resolved.account,
    {
      deviceId: resolved.server.deviceId,
      daemonHostId: resolved.server.daemonHostId,
    },
    context.signal,
  );

  try {
    const res = await uploadRemoteFile({
      connection: conn,
      localPath,
      remoteDir: DEFAULT_REMOTE_INBOX_DIR,
      fileName,
      resume: true,
      logContext: {
        op: 'upload',
        target: resolved.server.deviceId,
      },
      signal: context.signal,
    });

    const item: FileHubItem = {
      itemId,
      fileName,
      bytes: fileStat.size,
      sha256,
      sourceDevice,
      targetDevices: targets,
      route: routePlan.route,
      storageKind: 'direct-peer',
      remotePath: res.remotePath,
      ...(message ? { message } : {}),
      ...(agent ? { agent } : {}),
      createdAt: new Date(nowMs).toISOString(),
    };

    const agentNotice = await notifyAgentIfRequested(
      agent,
      `[zterm hub] ${sourceDevice} 已直传文件 ${fileName} 至 ${resolved.server.displayName}:${res.remotePath}${message ? `：${message}` : ''}`,
    );

    if (jsonOutput) {
      writeLine(context.stdout, JSON.stringify({ ok: true, routePlan, item, agentNotice }, null, 2));
    } else {
      writeLine(context.stdout, `已通过 ${routePlan.label} 直传至 ${resolved.server.displayName}:${res.remotePath}`);
    }
    return 0;
  } finally {
    await conn.close();
  }
}

async function runHubList(args: string[], context: MainContext): Promise<number> {
  if (hasHelp(args)) {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  }
  const jsonOutput = args.includes('--json');
  const backend = await resolveHubStorageBackend(context);
  if ('errorExitCode' in backend) return backend.errorExitCode;

  const rawManifest = await readManifestFromBackend(backend, context);
  const manifest = rawManifest
    ? pruneExpiredFileHubManifest(rawManifest)
    : { schemaVersion: 'zterm-file-hub/v1' as const, updatedAt: new Date().toISOString(), items: [] };

  if (jsonOutput) {
    writeLine(context.stdout, JSON.stringify({ ok: true, backend: backend.kind, rootDir: backend.rootDir, manifest }, null, 2));
    return 0;
  }

  if (manifest.items.length === 0) {
    writeLine(context.stdout, '文件中转站暂无活跃文件。');
    return 0;
  }

  for (const item of manifest.items) {
    const targets = item.targetDevices.join(',');
    writeLine(
      context.stdout,
      `${item.itemId}\t${item.fileName}\t${item.bytes}B\tfrom=${item.sourceDevice}\tto=${targets}\t${item.createdAt}${item.message ? `\t"${item.message}"` : ''}`,
    );
  }
  return 0;
}

async function runHubGet(args: string[], context: MainContext): Promise<number> {
  if (hasHelp(args)) {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  }

  let query = '';
  let outDir = join(homedir(), 'Downloads', 'zterm');
  let resume = true;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--json') {
      jsonOutput = true;
    } else if (arg === '--no-resume') {
      resume = false;
    } else if (arg === '--out') {
      outDir = resolve(nextFlagValue(args, i, '--out'));
      i += 1;
    } else if (arg.startsWith('-')) {
      return usage(context.stderr, `未知选项：${arg}`);
    } else if (!query) {
      query = arg;
    } else {
      return usage(context.stderr, `多余参数：${arg}`);
    }
  }

  if (!query) {
    return usage(context.stderr, 'zterm hub get <itemId|fileName> 必须指定条目 ID 或文件名。');
  }

  const backend = await resolveHubStorageBackend(context);
  if ('errorExitCode' in backend) return backend.errorExitCode;

  const rawManifest = await readManifestFromBackend(backend, context);
  const manifest = rawManifest ? pruneExpiredFileHubManifest(rawManifest) : null;
  const item = manifest?.items.find(
    (entry) =>
      entry.itemId === query ||
      entry.itemId.startsWith(query) ||
      entry.fileName === query,
  );
  if (!item || !item.hubRelPath) {
    writeLine(context.stderr, `中转站未找到可拉取条目：${query}`);
    return 1;
  }

  await mkdir(outDir, { recursive: true });
  const localPath = join(outDir, item.fileName);

  if (backend.kind === 'local-mount') {
    await copyFile(join(backend.rootDir, item.hubRelPath), localPath);
  } else {
    const conn = await context.connectionFactory(
      backend.account,
      {
        deviceId: backend.server.deviceId,
        daemonHostId: backend.server.daemonHostId,
      },
      context.signal,
    );
    try {
      await downloadRemoteFile({
        connection: conn,
        remotePath: `${backend.rootDir}/${item.hubRelPath}`,
        localPath,
        resume,
        logContext: {
          op: 'download',
          target: backend.server.deviceId,
        },
        signal: context.signal,
      });
    } finally {
      await conn.close();
    }
  }

  const actualSha = await computeSha256(localPath);
  if (item.sha256 && actualSha !== item.sha256) {
    writeLine(context.stderr, `校验失败：SHA256 不匹配 (expected=${item.sha256}, actual=${actualSha})`);
    return 1;
  }

  await appendTransferLog({
    op: 'download',
    status: 'completed',
    localPath,
    remotePath: `${backend.rootDir}/${item.hubRelPath}`,
    target: 't2s',
    bytes: item.bytes,
    sha256: actualSha,
  });

  if (jsonOutput) {
    writeLine(context.stdout, JSON.stringify({ ok: true, localPath, item }, null, 2));
  } else {
    writeLine(context.stdout, `已拉取至：${localPath} (${item.bytes} bytes)`);
  }
  return 0;
}

async function runHubRm(args: string[], context: MainContext): Promise<number> {
  if (hasHelp(args)) {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  }

  const jsonOutput = args.includes('--json');
  const itemId = args.find((a) => !a.startsWith('-'));
  if (!itemId) {
    return usage(context.stderr, 'zterm hub rm <itemId> 必须指定条目 ID。');
  }

  const backend = await resolveHubStorageBackend(context);
  if ('errorExitCode' in backend) return backend.errorExitCode;

  const rawManifest = await readManifestFromBackend(backend, context);
  if (!rawManifest) {
    writeLine(context.stderr, `中转站清单为空，未找到：${itemId}`);
    return 1;
  }

  const target = rawManifest.items.find((entry) => entry.itemId === itemId || entry.itemId.startsWith(itemId));
  if (!target) {
    writeLine(context.stderr, `未找到条目：${itemId}`);
    return 1;
  }

  if (backend.kind === 'local-mount' && target.hubRelPath) {
    await rm(join(backend.rootDir, 'items', target.itemId), { recursive: true, force: true }).catch(() => undefined);
  }

  const updated = removeFileHubManifestItem(rawManifest, target.itemId);
  await writeManifestToBackend(backend, updated, context);

  if (jsonOutput) {
    writeLine(context.stdout, JSON.stringify({ ok: true, removedId: target.itemId }, null, 2));
  } else {
    writeLine(context.stdout, `已从中转站移除：${target.itemId} (${target.fileName})`);
  }
  return 0;
}

export async function runHubCommand(args: string[], context: MainContext): Promise<number> {
  const [subcommand, ...rest] = args;
  if (!subcommand || subcommand === '--help' || subcommand === '-h' || subcommand === 'help') {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  }

  try {
    switch (subcommand) {
      case 'put':
        return await runHubPut(rest, context);
      case 'list':
      case 'ls':
        return await runHubList(rest, context);
      case 'get':
      case 'pull':
        return await runHubGet(rest, context);
      case 'rm':
      case 'delete':
        return await runHubRm(rest, context);
      default:
        return usage(context.stderr, `未知 hub 子命令：${subcommand}`);
    }
  } catch (err) {
    if (err instanceof Error && 'usageMessage' in err) {
      return usage(context.stderr, (err as { usageMessage: string }).usageMessage);
    }
    printCommandFailure({ kind: 'error', error: err instanceof Error ? err : new Error(String(err)) }, context.stderr);
    return commandExitCode({ kind: 'error', error: err instanceof Error ? err : new Error(String(err)) });
  }
}
