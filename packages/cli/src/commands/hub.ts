// @policy-table
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_BEST_ROUTE_CHIP,
  FILE_HUB_BEST_ROUTE_TABLE,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_STORAGE_SELECTION_CHIP,
  FILE_HUB_STORAGE_SELECTION_TABLE,
  FILE_HUB_T2S_DIR_NAME,
  buildFileHubShareRelPath,
  createDefaultAccountFileHubConfig,
  mergeFileHubManifestWithShareEntries,
  mergeFileHubStorageDeviceOptions,
  parseAccountFileHubConfig,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  resolveFileHubShareDir,
  upsertFileHubManifestItem,
  type AccountFileHubConfig,
  type FileHubDirectPath,
  type FileHubDirectoryEntry,
  type FileHubItem,
  type FileHubManifest,
  type FileHubRoutePreference,
  type FileHubRoutePlan,
  type FileHubStorageDeviceOption,
  type FileHubStorageKind,
} from '../../../shared/src/operators/file-hub-chips.js';
import {
  CLI_HUB_BACKEND_ADMISSION_CHIPS,
  CLI_HUB_BACKEND_ADMISSION_TABLE,
  CLI_HUB_COMMAND_DISPATCH_CHIPS,
  CLI_HUB_COMMAND_DISPATCH_TABLE,
  CLI_HUB_TTL_PARSE_CHIPS,
  CLI_HUB_TTL_POLICY_TABLE,
  classifyCliHubDirectPath,
  isCliHubRoutePreference,
  isCliHubStorageKind,
} from '../operators/cli-hub-chips.js';
import type { TerminalMuxTargetClientMessage } from '../../../shared/src/connection/protocol.js';
import {
  DEFAULT_REMOTE_INBOX_DIR,
  downloadRemoteFile,
  uploadRemoteFile,
  type TransferConnection,
} from '../remote-transfer.js';
import { appendTransferLog } from '../transfer-log.js';
import { ensureStoredCliAuth } from './auth.js';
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
  zterm hub put <file> [--to <device1,device2|all>] [--route auto|direct|hub|t2s] [--device <storageId>] [--message <text>] [--agent <@agent>] [--ttl <48h|7d|0>] [--json]
  zterm hub list [--json]
  zterm hub get <itemId|fileName> [--out <dir>] [--no-resume] [--json]
  zterm hub rm <itemId> [--json]
  zterm hub storage list [--json]
  zterm hub storage register <device> --root <path> [--kind nas|server|custom] [--share-dir share] [--mount <localPath>] [--label <name>] [--default] [--json]
  zterm hub storage rm <deviceId> [--json]
  zterm hub config show [--json]
  zterm hub config set [--device <deviceId>] [--root <path>] [--share-dir <name>] [--mount <localPath>] [--json]

跨端文件中转站（支持标记 NAS/存储设备、默认共享路径与 share/ 目录自动落盘）：
  - 注册存储设备并设定默认路径后，文件默认落盘到 <defaultRootPath>/<shareDirName>/（默认 share/）并写入清单。
  - 若指定单个在线目标设备且 --route auto/direct，优先点对点直传；投向 hub/all/多设备或离线目标时存入共享存储 share/ 目录。
`;

import {
  readRemoteFileHubConfig,
  writeRemoteFileHubConfig,
  type AuthenticatedAccount,
} from '../account-client.js';

type HubStorageBackend =
  | {
      kind: 'local-mount';
      rootDir: string;
      shareDirName: string;
      storageDeviceId: string;
      storageDisplayName: string;
    }
  | {
      kind: 'remote-t2s';
      rootDir: string;
      shareDirName: string;
      storageDeviceId: string;
      storageDisplayName: string;
      server: SlotServerChoice;
      account: AuthenticatedAccount;
    };

function nextFlagValue(args: readonly string[], index: number, flag: string): string {
const value = args[index + 1];
return (!value || value.startsWith('--')) ? (() => {
    throw usageFailure(`${flag} 需要一个值。`);
  })() : (() => {
return value;
})();
}

function parseTargets(values: string[]): string[] {
  const out: string[] = [];
  for (const val of values) {
    __policyT1: for (const part of val.split(',')) {
      const trimmed = part.trim();
      for (let __policyOnce1 = (!trimmed) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
      for (let __policyOnce2 = (trimmed.toLowerCase() === 'all' || trimmed === '*') ? 1 : 0; __policyOnce2-- > 0;) { return ['*']; }
      ((!out.includes(trimmed)) ? (() => { out.push(trimmed); })() : undefined);
    }
  }
  return out.length > 0 ? out : ['*'];
}

function parseTtlMs(raw?: string): number | undefined {
const parsed = CLI_HUB_TTL_PARSE_CHIPS.run(CLI_HUB_TTL_POLICY_TABLE, { raw });
return (parsed.mode === 'invalid') ? (() => {
    throw usageFailure(`无效的 --ttl 值 "${raw}"（示例：48h、7d、30m、0）`);
  })() : (() => {
return parsed.mode === 'default'
    ? (parsed.ttlMs ?? DEFAULT_FILE_HUB_TTL_MS)
    : parsed.ttlMs;
})();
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

function expandHomePath(rawPath: string): string {
const trimmed = rawPath.trim();
return (trimmed === '~') ? (() => { return homedir(); })() : (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) ? (() => {
    return join(homedir(), trimmed.slice(2));
  })() : (() => {
return trimmed;
})();
}

function resolveDefaultMountHubDir(): string {
const override = process.env.ZTERM_HUB_MOUNT_DIR?.trim();
return (override) ? (() => { return override; })() : (() => {
return join(homedir(), 'Mounts', 't2s-nvme11', FILE_HUB_T2S_DIR_NAME);
})();
}

async function isMountHubAccessible(hubDir: string): Promise<boolean> {
return (process.env.ZTERM_HUB_MOUNT_DIR?.trim()) ? (() => {
    return true;
  })() : (async () => {
const expanded = expandHomePath(hubDir);
const mountParent = dirname(expanded);
try {
    const info = await stat(mountParent);
    return info.isDirectory();
  } catch {
    return false;
  }
})();
}

function resolveLocalFileHubConfigPath(context: MainContext): string {
  const storePath = context.store?.path;
  const baseDir = storePath ? dirname(storePath) : join(homedir(), '.zterm');
  return join(baseDir, 'file-hub-config.json');
}

async function readLocalFileHubConfig(context: MainContext): Promise<AccountFileHubConfig> {
  const configPath = resolveLocalFileHubConfigPath(context);
  try {
    const raw = await readFile(configPath, 'utf8');
    return parseAccountFileHubConfig(JSON.parse(raw));
  } catch {
    return createDefaultAccountFileHubConfig();
  }
}

async function writeLocalFileHubConfig(
  context: MainContext,
  config: AccountFileHubConfig,
): Promise<AccountFileHubConfig> {
  const normalized = parseAccountFileHubConfig({
    ...config,
    updatedAt: new Date().toISOString(),
  });
  const configPath = resolveLocalFileHubConfigPath(context);
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  return normalized;
}

async function refreshHubAccountBestEffort(
  context: MainContext,
  existing?: AuthenticatedAccount,
): Promise<AuthenticatedAccount | undefined> {
return (existing) ? (() => { return existing; })() : (async () => {
const stored = await ensureStoredCliAuth({
    store: context.store,
    accountClient: context.accountClient,
    signal: context.signal,
  });
return (!stored) ? (() => { return undefined; })() : (async () => {
return refreshAuthenticatedAccount(
    stored,
    context.accountClient,
    context.signal,
    { store: context.store },
  ).catch(() => undefined);
})();
})();
}

function isValidFileHubManifest(value: unknown): value is FileHubManifest {
  return Boolean(
    value
    && typeof value === 'object'
    && (value as FileHubManifest).schemaVersion === 'zterm-file-hub/v1'
    && Array.isArray((value as FileHubManifest).items),
  );
}

async function withRemoteHubConnection<T>(
  backend: Extract<HubStorageBackend, { kind: 'remote-t2s' }>,
  context: MainContext,
  fn: (conn: TransferConnection) => Promise<T>,
): Promise<T> {
  const conn = await context.connectionFactory(
    backend.account,
    {
      deviceId: backend.server.deviceId,
      daemonHostId: backend.server.daemonHostId,
    },
    context.signal,
  );
  try {
    return await fn(conn);
  } finally {
    await conn.close();
  }
}

async function loadHubRuntimeState(context: MainContext): Promise<{
  config: AccountFileHubConfig;
  storageDevices: FileHubStorageDeviceOption[];
  account?: AuthenticatedAccount;
  choices: SlotServerChoice[];
}> {
  let config = await readLocalFileHubConfig(context);
  const account = await refreshHubAccountBestEffort(context);

  for (let __policyOnce1 = (account) ? 1 : 0; __policyOnce1-- > 0;) {
    const remoteConfig = await readRemoteFileHubConfig(
      { relayBaseUrl: account!.relayBaseUrl, accessToken: account!.accessToken },
      context.signal,
    );
    for (let __policyOnce1 = (remoteConfig
      && (remoteConfig.defaultStorageDeviceId
        || remoteConfig.defaultStorageRoot
        || remoteConfig.registeredStorageDevices.length > 0)) ? 1 : 0; __policyOnce1-- > 0;) {
      const localHasData = Boolean(
        config.defaultStorageDeviceId
        || config.defaultStorageRoot
        || config.registeredStorageDevices.length > 0,
      );
      for (let __policyOnce4 = (!localHasData || Date.parse(remoteConfig!.updatedAt) > Date.parse(config!.updatedAt)) ? 1 : 0; __policyOnce4-- > 0;) {
        config = await writeLocalFileHubConfig(context, remoteConfig!);
      }
    }
  }

  const directoryDevices = account?.directory.devices ?? [];
  const choices = account ? serverChoices(account.directory) : [];
  const storageDevices = mergeFileHubStorageDeviceOptions(directoryDevices, config);
  return { config, storageDevices, account, choices };
}

async function persistMergedFileHubConfig(
  context: MainContext,
  nextConfig: AccountFileHubConfig,
  account?: AuthenticatedAccount,
): Promise<{ config: AccountFileHubConfig; syncedToRelay: boolean }> {
  let saved = await writeLocalFileHubConfig(context, nextConfig);
  let syncedToRelay = false;
  const activeAccount = await refreshHubAccountBestEffort(context, account);
  for (let __policyOnce5 = (activeAccount) ? 1 : 0; __policyOnce5-- > 0;) {
    const remoteResult = await writeRemoteFileHubConfig(
      { relayBaseUrl: activeAccount!.relayBaseUrl, accessToken: activeAccount!.accessToken },
      saved,
      context.signal,
    );
    syncedToRelay = remoteResult.synced;
    saved = await writeLocalFileHubConfig(context, remoteResult.config);
  }
  return { config: saved, syncedToRelay };
}

function matchHubDeviceByQuery<
  T extends { readonly deviceId: string; readonly daemonHostId?: string; readonly displayName: string },
>(query: string, items: readonly T[]): T | undefined {
  const q = query.trim().toLowerCase();
  return items.find(
    (item) =>
      item.deviceId.toLowerCase() === q
      || item.daemonHostId?.toLowerCase() === q
      || item.displayName.toLowerCase().includes(q),
  );
}

const matchStorageDevice = matchHubDeviceByQuery<FileHubStorageDeviceOption>;
const matchServerChoice = matchHubDeviceByQuery<SlotServerChoice>;

async function resolveHubStorageBackend(
  context: MainContext,
  options: { requestedDeviceId?: string } = {},
): Promise<HubStorageBackend | { errorExitCode: number }> {
const explicitOverride = process.env.ZTERM_HUB_MOUNT_DIR?.trim();
const state = await loadHubRuntimeState(context);
const shareDirName = state.config.shareDirName || FILE_HUB_SHARE_DIR_NAME;
const requestedDevice = options.requestedDeviceId
    ? matchStorageDevice(options.requestedDeviceId, state.storageDevices)
    : undefined;
const configuredDefaultDevice = state.config.defaultStorageDeviceId
    ? matchStorageDevice(state.config.defaultStorageDeviceId, state.storageDevices)
    : undefined;
const firstRegistered = state.storageDevices[0];
const candidateDevice = requestedDevice ?? configuredDefaultDevice ?? firstRegistered;
const mountCandidates = [
    candidateDevice?.localMountPath,
    state.config.localMountRoot,
    resolveDefaultMountHubDir(),
  ].filter((v): v is string => Boolean(v && v.trim()));
let accessibleLocalMount: string | null = null;
for (let __policyOnce2 = (!explicitOverride) ? 1 : 0; __policyOnce2-- > 0;) {
    __policyT2: for (const candidateMount of mountCandidates) {
      for (let __policyOnce6 = (await isMountHubAccessible(candidateMount)) ? 1 : 0; __policyOnce6-- > 0;) {
        accessibleLocalMount = expandHomePath(candidateMount);
        break __policyT2;
      }
    }
  }
const selection = FILE_HUB_STORAGE_SELECTION_CHIP.run(FILE_HUB_STORAGE_SELECTION_TABLE, {
    hasExplicitMountOverride: Boolean(explicitOverride),
    hasAccountDefaultDevice: Boolean(
      !options.requestedDeviceId
        ? (state.config.defaultStorageDeviceId || state.config.defaultStorageRoot)
        : (requestedDevice || state.config.defaultStorageRoot),
    ),
    hasRegisteredStorageDevice: Boolean(candidateDevice),
    hasLocalMountHint: Boolean(accessibleLocalMount),
  });
const targetDeviceId = options.requestedDeviceId ?? candidateDevice?.deviceId ?? state.config.defaultStorageDeviceId;
const effectiveRoot = candidateDevice?.defaultRootPath ?? state.config.defaultStorageRoot;
const effectiveShareDir = shareDirName || candidateDevice?.shareDirName || FILE_HUB_SHARE_DIR_NAME;
const server = targetDeviceId ? matchServerChoice(targetDeviceId, state.choices) : undefined;
const { decision } = CLI_HUB_BACKEND_ADMISSION_CHIPS.run(CLI_HUB_BACKEND_ADMISSION_TABLE, {
    selection,
    hasExplicitOverride: Boolean(explicitOverride),
    hasAccessibleLocalMount: Boolean(accessibleLocalMount),
    hasRequestedDeviceId: Boolean(options.requestedDeviceId),
    candidateHasLocalMountPath: Boolean(candidateDevice?.localMountPath),
    hasTargetDeviceId: Boolean(targetDeviceId),
    hasAccount: Boolean(state.account),
    serverConnected: Boolean(server?.presence.connected),
    hasEffectiveRoot: Boolean(effectiveRoot),
  });
return (decision === 'local-mount-override' && explicitOverride) ? (async () => {
    await mkdir(explicitOverride, { recursive: true });
    return {
      kind: 'local-mount',
      rootDir: explicitOverride,
      shareDirName,
      storageDeviceId: candidateDevice?.deviceId ?? state.config.defaultStorageDeviceId ?? 'local-mount',
      storageDisplayName: candidateDevice?.displayName ?? '本地挂载共享目录',
    };
  })() : (decision === 'local-mount' && accessibleLocalMount) ? (async () => {
    await mkdir(accessibleLocalMount, { recursive: true });
    return {
      kind: 'local-mount',
      rootDir: accessibleLocalMount,
      shareDirName: shareDirName || candidateDevice?.shareDirName || FILE_HUB_SHARE_DIR_NAME,
      storageDeviceId: candidateDevice?.deviceId ?? state.config.defaultStorageDeviceId ?? 'local-mount',
      storageDisplayName: candidateDevice?.displayName ?? '本地挂载存储',
    };
  })() : (decision === 'reject-unconfigured') ? (() => {
    writeLine(
      context.stderr,
      '尚未配置共享存储设备，请先运行 `zterm hub storage register <device> --root <path> --default` 或 `zterm hub config set --device <id> --root <path>`。',
    );
    return { errorExitCode: 1 };
  })() : (decision === 'reject-unauthenticated' || !state.account) ? (() => {
    writeLine(
      context.stderr,
      '本地共享目录未挂载且当前未登录，请先运行 `zterm login` 或挂载存储目录（zterm hub config set --mount <path>）。',
    );
    return { errorExitCode: 1 };
  })() : (decision === 'reject-offline' || !server) ? (() => {
    writeLine(
      context.stderr,
      `存储设备 ${targetDeviceId ?? '(未指定)'} 当前不在线且本地挂载不可达；请检查存储设备或运行 zterm hub storage list --json。`,
    );
    return { errorExitCode: 1 };
  })() : (decision === 'reject-missing-root' || !effectiveRoot) ? (() => {
    writeLine(
      context.stderr,
      `存储设备 ${server.displayName} 尚未配置默认共享路径，请先运行：zterm hub config set --device ${server.deviceId} --root <共享根路径>`,
    );
    return { errorExitCode: 1 };
  })() : (async () => {
return {
    kind: 'remote-t2s',
    rootDir: effectiveRoot.replace(/\/+$/, ''),
    shareDirName: effectiveShareDir,
    storageDeviceId: server.deviceId,
    storageDisplayName: candidateDevice?.displayName ?? server.displayName,
    server,
    account: state.account!,
  };
})();
}

async function readManifestFromBackend(
  backend: HubStorageBackend,
  context: MainContext,
): Promise<FileHubManifest | null> {
  for (let __policyOnce7 = (backend.kind === 'local-mount') ? 1 : 0; __policyOnce7-- > 0;) {
    const manifestPath = join(backend.rootDir, FILE_HUB_MANIFEST_NAME);
    try {
      const parsed: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
      return isValidFileHubManifest(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  const tmpDir = join(homedir(), '.zterm', 'tmp-hub');
  await mkdir(tmpDir, { recursive: true });
  const tmpManifest = join(tmpDir, `manifest-${randomUUID()}.json`);
  try {
    return await withRemoteHubConnection(backend as Extract<HubStorageBackend, { kind: 'remote-t2s' }>, context, async (conn) => {
      await downloadRemoteFile({
        connection: conn,
        remotePath: `${backend.rootDir}/${FILE_HUB_MANIFEST_NAME}`,
        localPath: tmpManifest,
        resume: false,
        signal: context.signal,
      });
      const parsed: unknown = JSON.parse(await readFile(tmpManifest, 'utf8'));
      return isValidFileHubManifest(parsed) ? parsed : null;
    });
  } catch {
    return null;
  } finally {
    await rm(tmpManifest, { force: true }).catch(() => undefined);
  }
}

async function writeManifestToBackend(
  backend: HubStorageBackend,
  manifest: FileHubManifest,
  context: MainContext,
): Promise<void> {
const payload = `${JSON.stringify(manifest, null, 2)}\n`;
return (backend.kind === 'local-mount') ? (async () => {
    await mkdir(backend.rootDir, { recursive: true });
    await writeFile(join(backend.rootDir, FILE_HUB_MANIFEST_NAME), payload, 'utf8');
    return;
  })() : (async () => {
const tmpDir = join(homedir(), '.zterm', 'tmp-hub');
await mkdir(tmpDir, { recursive: true });
const tmpManifest = join(tmpDir, `manifest-${randomUUID()}.json`);
try {
    await writeFile(tmpManifest, payload, 'utf8');
    await withRemoteHubConnection(backend as Extract<HubStorageBackend, { kind: 'remote-t2s' }>, context, async (conn) => {
      await uploadRemoteFile({
        connection: conn,
        localPath: tmpManifest,
        remoteDir: backend.rootDir,
        fileName: FILE_HUB_MANIFEST_NAME,
        resume: false,
        signal: context.signal,
      });
    });
  } finally {
    await rm(tmpManifest, { force: true }).catch(() => undefined);
  }
})();
}

function inferDirectPath(server?: SlotServerChoice): FileHubDirectPath {
  const hosts = (server?.endpoints ?? [])
    .map((e) => e.host)
    .filter((h): h is string => typeof h === 'string' && h.length > 0);
  return classifyCliHubDirectPath(hosts);
}

async function listRemoteShareDir(
  conn: TransferConnection,
  remotePath: string,
  signal?: AbortSignal,
): Promise<FileHubDirectoryEntry[]> {
  const requestId = `zterm-hub-ls-${randomUUID().slice(0, 8)}`;
  return new Promise<FileHubDirectoryEntry[]>((resolvePromise) => {
let settled = false;
const finish = (entries: FileHubDirectoryEntry[]) => {
return (settled) ? (() => { return; })() : (() => {
settled = true;
clearTimeout(timer);
unsubscribe();
resolvePromise(entries);
})();
};
const timer = setTimeout(() => finish([]), 10_000);
const unsubscribe = conn.onEvent((event) => {
return (event.type !== 'target-message') ? (() => { return; })() : (() => {
const msg = event.message as unknown as {
        type?: string;
        payload?: {
          requestId?: unknown;
          entries?: Array<{ name?: unknown; type?: unknown; size?: unknown; modified?: unknown }>;
        };
      };
return (!msg?.payload || msg.payload.requestId !== requestId) ? (() => { return; })() : (msg.type === 'file-list-error') ? (() => {
        finish([]);
        return;
      })() : (msg.type !== 'file-list-response') ? (() => { return; })() : (() => {
const rawEntries = Array.isArray(msg.payload.entries) ? msg.payload.entries : [];
const mapped: FileHubDirectoryEntry[] = rawEntries
        .filter((e): e is { name: string; type?: unknown; size?: unknown; modified?: unknown } => typeof e?.name === 'string')
        .map((e) => ({
          name: e.name,
          isDir: e.type === 'directory',
          size: typeof e.size === 'number' ? e.size : 0,
          mtimeMs: typeof e.modified === 'number' ? e.modified : undefined,
        }));
finish(mapped);
})();
})();
});
return (signal?.aborted) ? (() => {
      finish([]);
      return;
    })() : (() => {
try {
      conn.sendTargetMessage({
        type: 'file-list-request',
        payload: { requestId, path: remotePath },
      } as unknown as TerminalMuxTargetClientMessage);
    } catch {
      finish([]);
    }
})();
});
}

async function listShareDirEntriesFromBackend(
  backend: HubStorageBackend,
  context: MainContext,
): Promise<FileHubDirectoryEntry[]> {
  const shareDir = resolveFileHubShareDir(backend.rootDir, backend.shareDirName);
  for (let __policyOnce3 = (backend.kind === 'local-mount') ? 1 : 0; __policyOnce3-- > 0;) {
    try {
      const dirents = await readdir(shareDir, { withFileTypes: true });
      const entries: FileHubDirectoryEntry[] = [];
      __policyT3: for (const dirent of dirents) {
        for (let __policyOnce8 = (!dirent.name || dirent.name.startsWith('.')) ? 1 : 0; __policyOnce8-- > 0;) { continue __policyT3; }
        for (let __policyOnce9 = (dirent.isDirectory()) ? 1 : 0; __policyOnce9-- > 0;) {
          entries.push({ name: dirent.name, isDir: true });
          continue __policyT3;
        }
        try {
          const st = await stat(join(shareDir, dirent.name));
          entries.push({
            name: dirent.name,
            isDir: st.isDirectory(),
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {
          entries.push({ name: dirent.name, isDir: false, size: 0 });
        }
      }
      return entries;
    } catch {
      return [];
    }
  }

  try {
    return await withRemoteHubConnection(backend as Extract<HubStorageBackend, { kind: 'remote-t2s' }>, context, (conn) =>
      listRemoteShareDir(conn, shareDir, context.signal),
    );
  } catch {
    return [];
  }
}

async function notifyLocalDaemonPushIfConfigured(
  context: MainContext,
  options: {
    localPath: string;
    fileName: string;
    targets: readonly string[];
    message?: string;
    storageDisplayName: string;
    hubRelPath: string;
  },
): Promise<{ pushed: boolean; onlineClients?: number }> {
const storeDir = dirname(context.store.path);
return (storeDir !== join(homedir(), '.zterm') || typeof fetch !== 'function') ? (() => {
    return { pushed: false };
  })() : (async () => {
try {
    const rawCfg = await readFile(join(storeDir, 'config.json'), 'utf8');
    const cfg = JSON.parse(rawCfg) as { port?: number; authToken?: string };
    const port = typeof cfg.port === 'number' && cfg.port > 0 ? cfg.port : 3333;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    ((typeof cfg.authToken === 'string' && cfg.authToken.trim()) ? (() => {
      headers.authorization = `Bearer ${cfg.authToken.trim()}`;
    })() : undefined);
    const resp = await fetch(`http://127.0.0.1:${port}/api/v1/deliveries`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        filePath: options.localPath,
        fileName: options.fileName,
        targetDeviceIds: [...options.targets],
        senderAgentId: 'zterm-hub',
        senderName: 'zterm File Hub',
        message: options.message
          ? `${options.message} (${options.storageDisplayName}: ${options.hubRelPath})`
          : `File Hub (${options.storageDisplayName}): ${options.hubRelPath}`,
      }),
      signal: AbortSignal.timeout(1500),
    });
    for (let __policyOnce11 = (!resp.ok) ? 1 : 0; __policyOnce11-- > 0;) { return { pushed: false }; }
    const body = (await resp.json().catch(() => null)) as { ok?: boolean; onlineClients?: number } | null;
    return body?.ok ? { pushed: true, onlineClients: body.onlineClients } : { pushed: false };
  } catch {
    return { pushed: false };
  }
})();
}

async function notifyAgentIfRequested(
  agent: string | undefined,
  summary: string,
): Promise<{ notified: boolean; error?: string }> {
return (!agent) ? (() => { return { notified: false }; })() : (async () => {
try {
    await execFileAsync('acomm', ['send', '--to', agent, '--message', summary], { timeout: 10_000 });
    return { notified: true };
  } catch (err) {
    return {
      notified: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
})();
}

async function runHubPut(args: string[], context: MainContext): Promise<number> {
return (hasHelp(args)) ? (() => {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  })() : (async () => {
let fileArg = '';
const targetValues: string[] = [];
let routePref: FileHubRoutePreference = 'auto';
let requestedStorageDevice: string | undefined;
let message: string | undefined;
let agent: string | undefined;
let ttlRaw: string | undefined;
let jsonOutput = false;
for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    for (const __policyCond1 of [(arg === '--json')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      jsonOutput = true;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond1 of [(arg === '--to')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      const val = nextFlagValue(args, i, '--to');
      targetValues.push(val);
      i += 1;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond1 of [(arg === '--device')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      requestedStorageDevice = nextFlagValue(args, i, '--device');
      i += 1;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond1 of [(arg === '--route')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      const val = nextFlagValue(args, i, '--route');
      for (let __policyOnce12 = (!isCliHubRoutePreference(val)) ? 1 : 0; __policyOnce12-- > 0;) {
        return usage(context.stderr, `--route 仅支持 auto|direct|hub|t2s，收到 "${val}"`);
      }
      routePref = val as FileHubRoutePreference;
      i += 1;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond1 of [(arg === '--message')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      message = nextFlagValue(args, i, '--message');
      i += 1;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond1 of [(arg === '--agent')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      agent = nextFlagValue(args, i, '--agent');
      i += 1;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond2 of [(arg === '--ttl')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      ttlRaw = nextFlagValue(args, i, '--ttl');
      i += 1;
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond4 of [(arg.startsWith('-'))]) { for (let __policyOnce4 = __policyCond4 ? 1 : 0; __policyOnce4-- > 0;) {
      return usage(context.stderr, `未知选项：${arg}`);
    } for (let __policyElse4 = __policyCond4 ? 0 : 1; __policyElse4-- > 0;) { for (const __policyCond13 of [(!fileArg)]) { for (let __policyOnce13 = __policyCond13 ? 1 : 0; __policyOnce13-- > 0;) {
      fileArg = arg;
    } for (let __policyElse13 = __policyCond13 ? 0 : 1; __policyElse13-- > 0;) {
      return usage(context.stderr, `多余参数：${arg}`);
    } } } } } } } } } } } } } } } } } }
  }
return (!fileArg) ? (() => {
    return usage(context.stderr, 'zterm hub put <file> 必须指定本地文件路径。');
  })() : (async () => {
const localPath = resolve(fileArg);
const fileStat = await stat(localPath);
return (!fileStat.isFile()) ? (() => {
    writeLine(context.stderr, `不是有效文件：${localPath}`);
    return 1;
  })() : (async () => {
const targets = parseTargets(targetValues);
const ttlMs = parseTtlMs(ttlRaw);
const fileName = basename(localPath);
const sha256 = await computeSha256(localPath);
const runtimeState = await loadHubRuntimeState(context);
const localMountAccessible = Boolean(process.env.ZTERM_HUB_MOUNT_DIR?.trim())
    || (await Promise.all([
      runtimeState.config.localMountRoot,
      runtimeState.storageDevices.find((d) => d.deviceId === (requestedStorageDevice ?? runtimeState.config.defaultStorageDeviceId))?.localMountPath,
      resolveDefaultMountHubDir(),
    ].filter((v): v is string => Boolean(v)).map((p) => isMountHubAccessible(p)))).some(Boolean);
const account = runtimeState.account;
const choices = runtimeState.choices;
let singlePeerChoice: SlotServerChoice | undefined;
const storageCandidateId = requestedStorageDevice
    ?? runtimeState.config.defaultStorageDeviceId
    ?? runtimeState.storageDevices[0]?.deviceId;
const storageOnline = Boolean(
    storageCandidateId && matchServerChoice(storageCandidateId, choices)?.presence.connected,
  ) || (Boolean(runtimeState.config.defaultStorageRoot) && choices.some((c) => c.presence.connected));
const t2sAvailable = localMountAccessible || storageOnline;
const isSingleTarget = targets.length === 1 && targets[0] !== '*';
((isSingleTarget) ? (() => {
    const q = targets[0]!.toLowerCase();
    singlePeerChoice = choices.find(
      (s) => s.deviceId.toLowerCase() === q || s.displayName.toLowerCase().includes(q),
    );
  })() : undefined);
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
return (routePlan.usesT2sHub) ? (async () => {
const backend = await resolveHubStorageBackend(context, {
      requestedDeviceId: requestedStorageDevice,
    });
return ('errorExitCode' in backend) ? (() => { return backend.errorExitCode; })() : (async () => {
const existing = await readManifestFromBackend(backend, context);
const activeExistingItems = existing ? pruneExpiredFileHubManifest(existing, nowMs).items : [];
const hubRelPath = buildFileHubShareRelPath(
      fileName,
      activeExistingItems,
      itemId,
      backend.shareDirName,
    );
const shareTargetDir = resolveFileHubShareDir(backend.rootDir, backend.shareDirName);
for (const __policyCond15 of [(backend.kind === 'local-mount')]) { for (let __policyOnce15 = __policyCond15 ? 1 : 0; __policyOnce15-- > 0;) {
      const destFile = join(backend.rootDir, hubRelPath);
      await mkdir(dirname(destFile), { recursive: true });
      await copyFile(localPath, destFile);
    } for (let __policyElse15 = __policyCond15 ? 0 : 1; __policyElse15-- > 0;) {
      await withRemoteHubConnection(backend as Extract<HubStorageBackend, { kind: 'remote-t2s' }>, context, (conn) =>
        uploadRemoteFile({
          connection: conn,
          localPath,
          remoteDir: shareTargetDir,
          fileName: basename(hubRelPath),
          resume: true,
          logContext: {
            op: 'upload',
            target: (backend as Extract<HubStorageBackend, { kind: 'remote-t2s' }>).server.deviceId,
          },
          signal: context.signal,
        }),
      );
    } }
const item: FileHubItem = {
      itemId,
      fileName,
      bytes: fileStat.size,
      sha256,
      sourceDevice,
      targetDevices: targets,
      route: routePlan.route,
      storageKind: 't2s-hub',
      storageDeviceId: backend.storageDeviceId,
      storageRoot: backend.rootDir,
      hubRelPath,
      ...(message ? { message } : {}),
      ...(agent ? { agent } : {}),
      createdAt: new Date(nowMs).toISOString(),
      ...(ttlMs !== undefined ? { expiresAt: new Date(nowMs + ttlMs).toISOString() } : {}),
    };
const updated = upsertFileHubManifestItem(existing, item, nowMs);
await writeManifestToBackend(backend, updated, context);
await appendTransferLog({
      op: 'upload',
      status: 'completed',
      localPath,
      remotePath: `${backend.rootDir}/${hubRelPath}`,
      target: backend.storageDeviceId,
      bytes: fileStat.size,
      sha256,
    });
const agentNotice = await notifyAgentIfRequested(
      agent,
      `[zterm hub] ${sourceDevice} 已投放文件 ${fileName} (${fileStat.size} bytes, id=${itemId}) 至 ${backend.storageDisplayName} (${hubRelPath})${message ? `：${message}` : ''}。取件命令：zterm hub get ${itemId}`,
    );
const pushNotice = await notifyLocalDaemonPushIfConfigured(context, {
      localPath,
      fileName,
      targets,
      message,
      storageDisplayName: backend.storageDisplayName,
      hubRelPath,
    });
((jsonOutput) ? (() => {
      writeLine(
        context.stdout,
        JSON.stringify(
          {
            ok: true,
            routePlan,
            storage: {
              deviceId: backend.storageDeviceId,
              displayName: backend.storageDisplayName,
              rootDir: backend.rootDir,
              shareDir: shareTargetDir,
            },
            item,
            agentNotice,
            pushNotice,
          },
          null,
          2,
        ),
      );
    })() : (() => {
      const pushSuffix = pushNotice.pushed ? '（已同步触发设备推送通知）' : '';
      writeLine(
        context.stdout,
        `已投放至共享存储中转站 (${backend.storageDisplayName} -> ${hubRelPath})：${itemId} (${fileName}, ${fileStat.size} bytes)${pushSuffix}`,
      );
    })());
return 0;
})();
})() : (!isSingleTarget) ? (() => {
    writeLine(context.stderr, '直传模式必须通过 --to <device> 指定单个在线目标设备。');
    return 1;
  })() : (async () => {
const resolved = await resolveRemoteTarget({ device: targets[0] }, context);
return ('errorExitCode' in resolved) ? (() => { return resolved.errorExitCode; })() : (async () => {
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

    ((jsonOutput) ? (() => {
      writeLine(context.stdout, JSON.stringify({ ok: true, routePlan, item, agentNotice }, null, 2));
    })() : (() => {
      writeLine(context.stdout, `已通过 ${routePlan.label} 直传至 ${resolved.server.displayName}:${res.remotePath}`);
    })());
    return 0;
  } finally {
    await conn.close();
  }
})();
})();
})();
})();
})();
}

async function runHubList(args: string[], context: MainContext): Promise<number> {
return (hasHelp(args)) ? (() => {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  })() : (async () => {
const jsonOutput = args.includes('--json');
const backend = await resolveHubStorageBackend(context);
return ('errorExitCode' in backend) ? (() => { return backend.errorExitCode; })() : (async () => {
const rawManifest = await readManifestFromBackend(backend, context);
const shareEntries = await listShareDirEntriesFromBackend(backend, context);
const activeItems = rawManifest ? pruneExpiredFileHubManifest(rawManifest).items : [];
const mergedItems = mergeFileHubManifestWithShareEntries(activeItems, shareEntries, {
    shareDirName: backend.shareDirName,
    storageDeviceId: backend.storageDeviceId,
    storageRoot: backend.rootDir,
  });
const manifest: FileHubManifest = {
    schemaVersion: 'zterm-file-hub/v1',
    updatedAt: rawManifest?.updatedAt ?? new Date().toISOString(),
    items: mergedItems,
  };
return (jsonOutput) ? (() => {
    writeLine(context.stdout, JSON.stringify({ ok: true, backend: backend.kind, rootDir: backend.rootDir, manifest }, null, 2));
    return 0;
  })() : (manifest.items.length === 0) ? (() => {
    writeLine(context.stdout, '文件中转站暂无活跃文件。');
    return 0;
  })() : (async () => {
for (const item of manifest.items) {
    const targets = item.targetDevices.join(',');
    writeLine(
      context.stdout,
      `${item.itemId}\t${item.fileName}\t${item.bytes}B\tfrom=${item.sourceDevice}\tto=${targets}\t${item.createdAt}${item.message ? `\t"${item.message}"` : ''}`,
    );
  }
return 0;
})();
})();
})();
}

async function runHubGet(args: string[], context: MainContext): Promise<number> {
return (hasHelp(args)) ? (() => {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  })() : (async () => {
let query = '';
let outDir = join(homedir(), 'Downloads', 'zterm');
let resume = true;
let jsonOutput = false;
for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    for (const __policyCond2 of [(arg === '--json')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      jsonOutput = true;
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond2 of [(arg === '--no-resume')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      resume = false;
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond3 of [(arg === '--out')]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) {
      outDir = resolve(nextFlagValue(args, i, '--out'));
      i += 1;
    } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) { for (const __policyCond5 of [(arg.startsWith('-'))]) { for (let __policyOnce5 = __policyCond5 ? 1 : 0; __policyOnce5-- > 0;) {
      return usage(context.stderr, `未知选项：${arg}`);
    } for (let __policyElse5 = __policyCond5 ? 0 : 1; __policyElse5-- > 0;) { for (const __policyCond18 of [(!query)]) { for (let __policyOnce18 = __policyCond18 ? 1 : 0; __policyOnce18-- > 0;) {
      query = arg;
    } for (let __policyElse18 = __policyCond18 ? 0 : 1; __policyElse18-- > 0;) {
      return usage(context.stderr, `多余参数：${arg}`);
    } } } } } } } } } }
  }
return (!query) ? (() => {
    return usage(context.stderr, 'zterm hub get <itemId|fileName> 必须指定条目 ID 或文件名。');
  })() : (async () => {
const backend = await resolveHubStorageBackend(context);
return ('errorExitCode' in backend) ? (() => { return backend.errorExitCode; })() : (async () => {
const rawManifest = await readManifestFromBackend(backend, context);
const shareEntries = await listShareDirEntriesFromBackend(backend, context);
const activeItems = rawManifest ? pruneExpiredFileHubManifest(rawManifest).items : [];
const mergedItems = mergeFileHubManifestWithShareEntries(activeItems, shareEntries, {
    shareDirName: backend.shareDirName,
    storageDeviceId: backend.storageDeviceId,
    storageRoot: backend.rootDir,
  });
const item = mergedItems.find(
    (entry) =>
      entry.itemId === query ||
      entry.itemId.startsWith(query) ||
      entry.fileName === query,
  );
return (!item || !item.hubRelPath) ? (() => {
    writeLine(context.stderr, `中转站未找到可拉取条目：${query}`);
    return 1;
  })() : (async () => {
await mkdir(outDir, { recursive: true });
const localPath = join(outDir, item.fileName);
for (const __policyCond19 of [(backend.kind === 'local-mount')]) { for (let __policyOnce19 = __policyCond19 ? 1 : 0; __policyOnce19-- > 0;) {
    await copyFile(join(backend.rootDir, item.hubRelPath!), localPath);
  } for (let __policyElse19 = __policyCond19 ? 0 : 1; __policyElse19-- > 0;) {
    await withRemoteHubConnection(backend as Extract<HubStorageBackend, { kind: 'remote-t2s' }>, context, (conn) =>
      downloadRemoteFile({
        connection: conn,
        remotePath: `${backend.rootDir}/${item.hubRelPath!}`,
        localPath,
        resume,
        logContext: {
          op: 'download',
          target: (backend as Extract<HubStorageBackend, { kind: 'remote-t2s' }>).server.deviceId,
        },
        signal: context.signal,
      }),
    );
  } }
const actualSha = await computeSha256(localPath);
return (item.sha256 && actualSha !== item.sha256) ? (() => {
    writeLine(context.stderr, `校验失败：SHA256 不匹配 (expected=${item.sha256}, actual=${actualSha})`);
    return 1;
  })() : (async () => {
await appendTransferLog({
    op: 'download',
    status: 'completed',
    localPath,
    remotePath: `${backend.rootDir}/${item.hubRelPath!}`,
    target: 't2s',
    bytes: item.bytes,
    sha256: actualSha,
  });
((jsonOutput) ? (() => {
    writeLine(context.stdout, JSON.stringify({ ok: true, localPath, item }, null, 2));
  })() : (() => {
    writeLine(context.stdout, `已拉取至：${localPath} (${item.bytes} bytes)`);
  })());
return 0;
})();
})();
})();
})();
})();
}

async function runHubRm(args: string[], context: MainContext): Promise<number> {
return (hasHelp(args)) ? (() => {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  })() : (async () => {
const jsonOutput = args.includes('--json');
const itemId = args.find((a) => !a.startsWith('-'));
return (!itemId) ? (() => {
    return usage(context.stderr, 'zterm hub rm <itemId> 必须指定条目 ID。');
  })() : (async () => {
const backend = await resolveHubStorageBackend(context);
return ('errorExitCode' in backend) ? (() => { return backend.errorExitCode; })() : (async () => {
const rawManifest = await readManifestFromBackend(backend, context);
return (!rawManifest) ? (() => {
    writeLine(context.stderr, `中转站清单为空，未找到：${itemId}`);
    return 1;
  })() : (async () => {
const target = rawManifest.items.find((entry) => entry.itemId === itemId || entry.itemId.startsWith(itemId));
return (!target) ? (() => {
    writeLine(context.stderr, `未找到条目：${itemId}`);
    return 1;
  })() : (async () => {
for (let __policyOnce6 = (backend.kind === 'local-mount' && target.hubRelPath) ? 1 : 0; __policyOnce6-- > 0;) {
    for (const __policyCond21 of [(target.hubRelPath!.startsWith('items/'))]) { for (let __policyOnce21 = __policyCond21 ? 1 : 0; __policyOnce21-- > 0;) {
      await rm(join(backend.rootDir, 'items', target.itemId), { recursive: true, force: true }).catch(() => undefined);
    } for (let __policyElse21 = __policyCond21 ? 0 : 1; __policyElse21-- > 0;) {
      await rm(join(backend.rootDir, target.hubRelPath!), { force: true }).catch(() => undefined);
    } }
  }
const updated = removeFileHubManifestItem(rawManifest, target.itemId);
await writeManifestToBackend(backend, updated, context);
((jsonOutput) ? (() => {
    writeLine(context.stdout, JSON.stringify({ ok: true, removedId: target.itemId }, null, 2));
  })() : (() => {
    writeLine(context.stdout, `已从中转站移除：${target.itemId} (${target.fileName})`);
  })());
return 0;
})();
})();
})();
})();
})();
}

async function runHubStorage(args: string[], context: MainContext): Promise<number> {
const [sub, ...rest] = args;
const { action } = CLI_HUB_COMMAND_DISPATCH_CHIPS.run(CLI_HUB_COMMAND_DISPATCH_TABLE, {
    scope: 'storage',
    subcommand: sub,
  });
return (action === 'help') ? (() => {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  })() : (action === 'storage-list') ? (async () => {
const jsonOutput = rest.includes('--json');
const state = await loadHubRuntimeState(context);
return (jsonOutput) ? (() => {
      writeLine(
        context.stdout,
        JSON.stringify(
          {
            ok: true,
            defaultStorageDeviceId: state.config.defaultStorageDeviceId ?? null,
            defaultStorageRoot: state.config.defaultStorageRoot ?? null,
            shareDirName: state.config.shareDirName,
            devices: state.storageDevices,
          },
          null,
          2,
        ),
      );
      return 0;
    })() : (state.storageDevices.length === 0) ? (() => {
      writeLine(context.stdout, '暂无已注册存储设备，可通过 `zterm hub storage register <device> --root <path> --default` 登记。');
      return 0;
    })() : (async () => {
for (const dev of state.storageDevices) {
      const isDefault = state.config.defaultStorageDeviceId === dev.deviceId ? '*' : ' ';
      const online = dev.connected === undefined ? 'configured' : dev.connected ? 'online' : 'offline';
      writeLine(
        context.stdout,
        `${isDefault} ${dev.deviceId}\t${dev.displayName}\tkind=${dev.storageKind}\t${online}\tshare=${resolveFileHubShareDir(dev.defaultRootPath, dev.shareDirName)}`,
      );
    }
return 0;
})();
})() : (action === 'storage-register') ? (async () => {
let deviceArg = '';
let rootPath = '';
let storageKind: FileHubStorageKind = 'nas';
let shareDir = FILE_HUB_SHARE_DIR_NAME;
let mountPath: string | undefined;
let label: string | undefined;
let setDefault = false;
let jsonOutput = false;
for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      for (const __policyCond2 of [(arg === '--json')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) { jsonOutput = true; } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond2 of [(arg === '--default')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) { setDefault = true; } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond2 of [(arg === '--root')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) { rootPath = nextFlagValue(rest, i, '--root'); i += 1; } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond2 of [(arg === '--kind')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
        const k = nextFlagValue(rest, i, '--kind');
        for (let __policyOnce23 = (!isCliHubStorageKind(k)) ? 1 : 0; __policyOnce23-- > 0;) {
          return usage(context.stderr, '--kind 仅支持 nas|server|custom');
        }
        storageKind = k as FileHubStorageKind;
        i += 1;
      } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond3 of [(arg === '--share-dir')]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) { shareDir = nextFlagValue(rest, i, '--share-dir'); i += 1; } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) { for (const __policyCond3 of [(arg === '--mount')]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) { mountPath = nextFlagValue(rest, i, '--mount'); i += 1; } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) { for (const __policyCond4 of [(arg === '--label')]) { for (let __policyOnce4 = __policyCond4 ? 1 : 0; __policyOnce4-- > 0;) { label = nextFlagValue(rest, i, '--label'); i += 1; } for (let __policyElse4 = __policyCond4 ? 0 : 1; __policyElse4-- > 0;) { for (const __policyCond7 of [(arg.startsWith('-'))]) { for (let __policyOnce7 = __policyCond7 ? 1 : 0; __policyOnce7-- > 0;) { return usage(context.stderr, `未知选项：${arg}`); } for (let __policyElse7 = __policyCond7 ? 0 : 1; __policyElse7-- > 0;) { for (const __policyCond24 of [(!deviceArg)]) { for (let __policyOnce24 = __policyCond24 ? 1 : 0; __policyOnce24-- > 0;) { deviceArg = arg; } for (let __policyElse24 = __policyCond24 ? 0 : 1; __policyElse24-- > 0;) { return usage(context.stderr, `多余参数：${arg}`); } } } } } } } } } } } } } } } } } }
    }
return (!deviceArg || !rootPath.trim()) ? (() => {
      return usage(context.stderr, 'zterm hub storage register <device> --root <path> [--kind nas|server|custom] [--share-dir share] [--mount <path>] [--label <name>] [--default]');
    })() : (async () => {
const state = await loadHubRuntimeState(context);
const matchedServer = matchServerChoice(deviceArg, state.choices);
const deviceId = matchedServer?.deviceId ?? deviceArg.trim();
const displayName = label?.trim() || matchedServer?.displayName || deviceId;
const entry: FileHubStorageDeviceOption = {
      deviceId,
      ...(matchedServer?.daemonHostId ? { daemonHostId: matchedServer.daemonHostId } : {}),
      displayName,
      storageKind,
      defaultRootPath: rootPath.trim().replace(/\/+$/, ''),
      shareDirName: shareDir.trim().replace(/^\/+|\/+$/g, '') || FILE_HUB_SHARE_DIR_NAME,
      ...(mountPath?.trim() ? { localMountPath: mountPath.trim() } : {}),
      ...(matchedServer ? { connected: matchedServer.presence.connected } : {}),
      source: 'account-configured',
    };
const existingRest = state.config.registeredStorageDevices.filter((d) => d.deviceId !== deviceId);
const makeDefault = setDefault || !state.config.defaultStorageDeviceId;
const nextConfig = parseAccountFileHubConfig({
      ...state.config,
      registeredStorageDevices: [entry, ...existingRest],
      ...(makeDefault
        ? {
            defaultStorageDeviceId: entry.deviceId,
            defaultStorageRoot: entry.defaultRootPath,
            shareDirName: entry.shareDirName,
            ...(entry.localMountPath ? { localMountRoot: entry.localMountPath } : {}),
          }
        : {}),
    });
const saved = await persistMergedFileHubConfig(context, nextConfig, state.account);
((jsonOutput) ? (() => {
      writeLine(context.stdout, JSON.stringify({ ok: true, syncedToRelay: saved.syncedToRelay, device: entry, config: saved.config }, null, 2));
    })() : (() => {
      writeLine(
        context.stdout,
        `已注册存储设备 ${entry.displayName} (${entry.deviceId}) -> ${resolveFileHubShareDir(entry.defaultRootPath, entry.shareDirName)}${saved.syncedToRelay ? '（已同步至账号）' : '（已写入本地配置）'}`,
      );
    })());
return 0;
})();
})() : (action === 'storage-rm') ? (async () => {
const jsonOutput = rest.includes('--json');
const targetId = rest.find((a) => !a.startsWith('-'));
return (!targetId) ? (() => {
      return usage(context.stderr, 'zterm hub storage rm <deviceId>');
    })() : (async () => {
const state = await loadHubRuntimeState(context);
const remaining = state.config.registeredStorageDevices.filter((d) => d.deviceId !== targetId);
const clearedDefault = state.config.defaultStorageDeviceId === targetId;
const fallback = clearedDefault ? remaining[0] : undefined;
const nextConfig = parseAccountFileHubConfig({
      ...state.config,
      registeredStorageDevices: remaining,
      defaultStorageDeviceId: clearedDefault ? fallback?.deviceId : state.config.defaultStorageDeviceId,
      defaultStorageRoot: clearedDefault ? fallback?.defaultRootPath : state.config.defaultStorageRoot,
    });
const saved = await persistMergedFileHubConfig(context, nextConfig, state.account);
((jsonOutput) ? (() => {
      writeLine(context.stdout, JSON.stringify({ ok: true, syncedToRelay: saved.syncedToRelay, config: saved.config }, null, 2));
    })() : (() => {
      writeLine(context.stdout, `已移除存储设备登记：${targetId}`);
    })());
return 0;
})();
})() : (async () => {
return usage(context.stderr, 'zterm hub storage list|register|rm');
})();
}

async function runHubConfig(args: string[], context: MainContext): Promise<number> {
const [sub, ...rest] = args;
const { action } = CLI_HUB_COMMAND_DISPATCH_CHIPS.run(CLI_HUB_COMMAND_DISPATCH_TABLE, {
    scope: 'config',
    subcommand: sub,
  });
return (action === 'config-show') ? (async () => {
    const jsonOutput = args.includes('--json');
    const state = await loadHubRuntimeState(context);
    ((jsonOutput) ? (() => {
      writeLine(context.stdout, JSON.stringify({ ok: true, config: state.config, storageDevices: state.storageDevices }, null, 2));
    })() : (() => {
      const root = state.config.defaultStorageRoot || '(未设置)';
      writeLine(
        context.stdout,
        `默认存储设备：${state.config.defaultStorageDeviceId ?? '(未设置)'}\n默认共享路径：${resolveFileHubShareDir(root, state.config.shareDirName)}\n本地挂载根：${state.config.localMountRoot ?? '(未设置)'}`,
      );
    })());
    return 0;
  })() : (action === 'config-set') ? (async () => {
let deviceId: string | undefined;
let rootPath: string | undefined;
let shareDir: string | undefined;
let mountPath: string | undefined;
let jsonOutput = false;
for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      for (const __policyCond4 of [(arg === '--json')]) { for (let __policyOnce4 = __policyCond4 ? 1 : 0; __policyOnce4-- > 0;) { jsonOutput = true; } for (let __policyElse4 = __policyCond4 ? 0 : 1; __policyElse4-- > 0;) { for (const __policyCond4 of [(arg === '--device')]) { for (let __policyOnce4 = __policyCond4 ? 1 : 0; __policyOnce4-- > 0;) { deviceId = nextFlagValue(rest, i, '--device'); i += 1; } for (let __policyElse4 = __policyCond4 ? 0 : 1; __policyElse4-- > 0;) { for (const __policyCond5 of [(arg === '--root')]) { for (let __policyOnce5 = __policyCond5 ? 1 : 0; __policyOnce5-- > 0;) { rootPath = nextFlagValue(rest, i, '--root'); i += 1; } for (let __policyElse5 = __policyCond5 ? 0 : 1; __policyElse5-- > 0;) { for (const __policyCond8 of [(arg === '--share-dir')]) { for (let __policyOnce8 = __policyCond8 ? 1 : 0; __policyOnce8-- > 0;) { shareDir = nextFlagValue(rest, i, '--share-dir'); i += 1; } for (let __policyElse8 = __policyCond8 ? 0 : 1; __policyElse8-- > 0;) { for (const __policyCond28 of [(arg === '--mount')]) { for (let __policyOnce28 = __policyCond28 ? 1 : 0; __policyOnce28-- > 0;) { mountPath = nextFlagValue(rest, i, '--mount'); i += 1; } for (let __policyElse28 = __policyCond28 ? 0 : 1; __policyElse28-- > 0;) { return usage(context.stderr, `未知选项：${arg}`); } } } } } } } } } }
    }
return (!deviceId && !rootPath && !shareDir && !mountPath) ? (() => {
      return usage(context.stderr, 'zterm hub config set [--device <deviceId>] [--root <path>] [--share-dir <name>] [--mount <localPath>] [--json]');
    })() : (async () => {
const state = await loadHubRuntimeState(context);
const chosen = deviceId ? matchStorageDevice(deviceId, state.storageDevices) : undefined;
const resolvedDeviceId = chosen?.deviceId ?? deviceId ?? state.config.defaultStorageDeviceId;
const resolvedRoot = rootPath?.trim().replace(/\/+$/, '') || chosen?.defaultRootPath || state.config.defaultStorageRoot;
const nextShareDir = shareDir?.trim().replace(/^\/+|\/+$/g, '') || state.config.shareDirName || FILE_HUB_SHARE_DIR_NAME;
const nextMount = mountPath?.trim();
const updatedRegisteredDevices = state.config.registeredStorageDevices.map((entry) => {
return (!resolvedDeviceId || entry.deviceId !== resolvedDeviceId) ? (() => { return entry; })() : (() => {
return {
        ...entry,
        ...(resolvedRoot ? { defaultRootPath: resolvedRoot } : {}),
        shareDirName: nextShareDir,
        ...(nextMount ? { localMountPath: nextMount } : {}),
      };
})();
});
const nextConfig = parseAccountFileHubConfig({
      ...state.config,
      registeredStorageDevices: updatedRegisteredDevices,
      ...(resolvedDeviceId ? { defaultStorageDeviceId: resolvedDeviceId } : {}),
      ...(resolvedRoot ? { defaultStorageRoot: resolvedRoot } : {}),
      shareDirName: nextShareDir,
      ...(nextMount ? { localMountRoot: nextMount } : {}),
    });
const saved = await persistMergedFileHubConfig(context, nextConfig, state.account);
((jsonOutput) ? (() => {
      writeLine(context.stdout, JSON.stringify({ ok: true, syncedToRelay: saved.syncedToRelay, config: saved.config }, null, 2));
    })() : (() => {
      writeLine(
        context.stdout,
        `已保存 File Hub 默认配置：${saved.config.defaultStorageDeviceId ?? '-'} -> ${resolveFileHubShareDir(saved.config.defaultStorageRoot ?? '', saved.config.shareDirName)}`,
      );
    })());
return 0;
})();
})() : (async () => {
return usage(context.stderr, 'zterm hub config show|set');
})();
}

export async function runHubCommand(args: string[], context: MainContext): Promise<number> {
const [subcommand, ...rest] = args;
const { action } = CLI_HUB_COMMAND_DISPATCH_CHIPS.run(CLI_HUB_COMMAND_DISPATCH_TABLE, {
    scope: 'root',
    subcommand,
  });
return (action === 'help') ? (() => {
    writeLine(context.stdout, HUB_HELP);
    return 0;
  })() : (async () => {
try {
    const handlers: Partial<Record<typeof action, () => Promise<number>>> = {
      put: () => runHubPut(rest, context),
      list: () => runHubList(rest, context),
      get: () => runHubGet(rest, context),
      rm: () => runHubRm(rest, context),
      storage: () => runHubStorage(rest, context),
      config: () => runHubConfig(rest, context),
    };
    const handler = handlers[action];
    for (let __policyOnce30 = (!handler) ? 1 : 0; __policyOnce30-- > 0;) {
      return usage(context.stderr, `未知 hub 子命令：${subcommand}`);
    }
    return await handler!();
  } catch (err) {
    for (let __policyOnce31 = (err instanceof Error && 'usageMessage' in err) ? 1 : 0; __policyOnce31-- > 0;) {
      return usage(context.stderr, (err as { usageMessage: string }).usageMessage);
    }
    const cmdErr = {
      code: 'hub_failed',
      message: err instanceof Error ? err.message : String(err),
      action: '请检查参数或存储设备配置后重试。',
    };
    printCommandFailure({ stage: 'hub', error: cmdErr }, context.stderr);
    return commandExitCode({ kind: 'failed', error: cmdErr });
  }
})();
}
