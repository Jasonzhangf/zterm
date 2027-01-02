import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_DIRECT_INBOX_DIR,
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_SHARE_DIR_NAME,
  buildBearerAuthHeader,
  decideHubTargetSendMode,
  isLoopbackHost,
  isPrivateLanIpv4EndpointHost,
  isTailscaleEndpointHost,
  buildFileHubShareRelPath,
  filterFileHubItemsByAudience,
  formatDirectDaemonHttpOrigin,
  formatFileHubShortTime,
  mergeFileHubManifestWithShareEntries,
  mergeFileHubStorageDeviceOptions,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  resolveFileHubShareDir,
  sessionSemanticOwnersMatch,
  sortFileHubItems,
  upsertFileHubManifestItem,
  type AccountFileHubConfig,
  type FileHubDirectoryEntry,
  type FileHubItem,
  type FileHubManifest,
  type FileHubSortDirection,
  type FileHubSortField,
  type FileHubStorageDeviceOption,
} from '@zterm/shared';
import { FILE_TRANSFER_WIRE_CHUNK_BYTES } from '@zterm/shared/protocol';
import {
  decideFileHubPreferredHost,
  decideFileHubRootPath,
  decideFileHubSourceDeviceLabel,
} from './file-hub-drawer-policy';
import { AmbientButton, MinimalIcon } from '../components/ambient';
import { HubTargetCapsuleBar } from '../components/hub/HubTargetCapsuleBar';
import {
  loadAccountFileHubConfig,
  readLocalFileHubConfig,
} from '../lib/file-hub-config-client';
import { readTraversalRelayAccountState } from '../lib/traversal-relay-client';
import {
  dropItemToUploadFile,
  type ResolvedSuperHubDropItem,
} from '../lib/harmony-drop-bridge';
import {
  base64ToUint8,
  buildHubTargetOptions,
  formatHubBytes,
  getCurrentDeviceKeys,
  getHarmonyFileBridge,
  inferMimeTypeFromFileName,
  normalizeHubTargetIds,
  readLastHubTarget,
  saveLocalFileAndInvoke,
  uint8ToBase64,
  writeLastHubTarget,
} from '../lib/quick-hub-client';
import type { Host } from '../lib/types';
import {
  isAndroidShareIntentSupported,
  ShareIntent,
  type SharedInboxItem,
  type SharedIntentPayload,
} from '../plugins/ShareIntentPlugin';
import {
  isAndroidNativeDownloadSupported,
  StoragePermissionPlugin,
} from '../plugins/StoragePermissionPlugin';

export interface FileHubTransportPort {
  prepareHostSession: (host: Host) => Promise<string>;
  sendMessage: (sessionId: string, msg: Record<string, unknown>) => boolean;
  subscribeFileTransferMessages: (handler: (msg: Record<string, unknown>) => void) => () => void;
}

export interface CreateFileHubTransportPortDeps {
  findConnectedSessionId: (host: Host) => string | null;
  prepareHost: (host: Host) => string | null;
  getSessionState: (sessionId: string) => { state?: string; lastError?: string } | null | undefined;
  subscribeSessionStatus: (handler: (payload: { sessionId: string }) => void) => () => void;
  sendMessage: (sessionId: string, msg: Record<string, unknown>) => boolean | void | undefined;
  subscribeFileTransferMessages: (handler: (msg: Record<string, unknown>) => void) => () => void;
}

export function createFileHubTransportPort(deps: CreateFileHubTransportPortDeps): FileHubTransportPort {
  return {
    prepareHostSession: async (host: Host): Promise<string> => {
      const existingId = deps.findConnectedSessionId(host);
      if (existingId) return existingId;
      const sid = deps.prepareHost(host);
      if (!sid) {
        throw new Error(`无法创建 ${host.name} 会话`);
      }
      if (deps.getSessionState(sid)?.state === 'connected') {
        return sid;
      }
      return new Promise<string>((resolvePromise, rejectPromise) => {
        let settled = false;
        const done = (ok: boolean, msg?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearInterval(poller);
          unsub();
          if (ok) resolvePromise(sid);
          else rejectPromise(new Error(msg || `连接 ${host.name} 超时`));
        };
        const check = () => {
          const s = deps.getSessionState(sid);
          if (s?.state === 'connected') done(true);
          else if (s?.state === 'error' || s?.state === 'closed') done(false, s.lastError || `连接 ${host.name} 失败`);
        };
        const unsub = deps.subscribeSessionStatus((payload) => {
          if (payload.sessionId === sid) check();
        });
        const poller = setInterval(check, 150);
        const timer = setTimeout(() => done(false, `连接 ${host.name} 超时`), 12_000);
        check();
      });
    },
    sendMessage: (sessionId, msg) => {
      try {
        return deps.sendMessage(sessionId, msg) !== false;
      } catch {
        return false;
      }
    },
    subscribeFileTransferMessages: deps.subscribeFileTransferMessages,
  };
}

import { REMOTE_DROP_INBOX_DIR } from '../lib/quick-drop-executor';
import { DeviceClipboardPlugin, isNativeClipboardSupported } from '../plugins/DeviceClipboardPlugin';

export interface FileHubActiveTargetContext {
  readonly label: string;
  readonly targetHost: Host | null;
  readonly pastePathText?: (path: string) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
}

async function copyTextToLocalClipboard(text: string): Promise<boolean> {
  try {
    if (isNativeClipboardSupported()) {
      await DeviceClipboardPlugin.writeText({ value: text });
      return true;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface FileHubDrawerProps {
  open: boolean;
  hosts: readonly Host[];
  transport?: FileHubTransportPort;
  activeTarget?: FileHubActiveTargetContext | null;
  initialSharedPayload?: SharedIntentPayload | null;
  onConsumeInitialShared?: () => void;
  initialDroppedItems?: readonly ResolvedSuperHubDropItem[] | null;
  onConsumeInitialDropped?: () => void;
  relayDevices?: readonly { readonly deviceId: string; readonly deviceName: string; readonly connected?: boolean }[];
  onOpenSettings?: () => void;
  onOpenClipboard?: () => void;
  onClose: () => void;
}

interface PendingHubFile {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  cachePath?: string;
  browserFile?: File;
}

function isT2sHost(host: Host): boolean {
  return [host.name, host.id, host.daemonHostId, host.relayDeviceId, host.bridgeHost]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .some((v) => v.toLowerCase().includes('t2s') || v.trim() === '100.77.11.8');
}

function matchesHostToStorageDevice(host: Host, dev: FileHubStorageDeviceOption): boolean {
  const candidates = [host.relayDeviceId, host.daemonHostId, host.id, host.name]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  const keys = [dev.deviceId, dev.daemonHostId, dev.displayName]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim().toLowerCase());
  return candidates.some((c) => keys.includes(c));
}

function resolveHubRootForHost(
  host: Host,
  storageOption?: FileHubStorageDeviceOption | null,
  config?: AccountFileHubConfig | null,
): string {
  const configMatchesHost = Boolean(
    config?.defaultStorageRoot?.trim()
    && (!config.defaultStorageDeviceId || matchesHostToStorageDevice(host, {
      deviceId: config.defaultStorageDeviceId,
      displayName: config.defaultStorageDeviceId,
      storageKind: 'nas',
      defaultRootPath: config.defaultStorageRoot,
      shareDirName: config.shareDirName || FILE_HUB_SHARE_DIR_NAME,
      source: 'account-configured',
    })),
  );
  return decideFileHubRootPath({
    storageOptionRoot: storageOption?.defaultRootPath,
    hostProfileRoot: host.storageProfile?.defaultRootPath,
    matchingConfigRoot: configMatchesHost ? config?.defaultStorageRoot : null,
    isT2s: isT2sHost(host),
  });
}

function detectSourceDeviceLabel(): string {
  const hasHarmonyBridge =
    typeof window !== 'undefined'
    && Boolean((window as Window & { ZTermHarmonyDropBridge?: unknown; ZTermHarmonyFileBridge?: unknown }).ZTermHarmonyDropBridge
      || (window as Window & { ZTermHarmonyFileBridge?: unknown }).ZTermHarmonyFileBridge);
  const hasHarmonyUserAgent =
    typeof navigator !== 'undefined' && /OpenHarmony|HarmonyOS/i.test(navigator.userAgent);
  return decideFileHubSourceDeviceLabel({
    hasHarmonyBridge,
    hasHarmonyUserAgent,
    androidShareSupported: isAndroidShareIntentSupported(),
  });
}

function isDirectDownloadHost(host: string): boolean {
  const raw = host.trim();
  return isLoopbackHost(raw)
    || isPrivateLanIpv4EndpointHost(raw)
    || isTailscaleEndpointHost(raw);
}

function resolveDirectHttpDownloadTarget(
  host: Host,
  remotePath: string,
): { url: string; token?: string } | null {
  const port = Number(host.bridgePort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const candidateHost = [host.bridgeHost, host.tailscaleHost, host.ipv4Host]
    .find((candidate): candidate is string => typeof candidate === 'string' && isDirectDownloadHost(candidate));
  if (!candidateHost) return null;
  const cleanHost = candidateHost.trim();
  const formattedHost = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost;
  const url = new URL('/api/v1/files/download', `http://${formattedHost}:${port}`);
  url.searchParams.set('path', remotePath);
  const token = host.authToken?.trim() || undefined;
  if (token) {
    url.searchParams.set('token', token);
  }
  return { url: url.toString(), token };
}

export async function downloadHubBytesViaTransport(
  transport: FileHubTransportPort,
  sessionId: string,
  remotePath: string,
  fileName: string,
): Promise<Uint8Array> {
  const requestId = `hub-dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<Uint8Array>((resolvePromise, rejectPromise) => {
    const chunks = new Map<number, Uint8Array>();
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      unsub?.();
      rejectPromise(new Error(`拉取文件超时 (${fileName})`));
    }, 45_000);

    const finishOk = (bytes: Uint8Array) => {
      clearTimeout(timer);
      unsub?.();
      resolvePromise(bytes);
    };
    const finishErr = (message: string) => {
      clearTimeout(timer);
      unsub?.();
      rejectPromise(new Error(message));
    };

    unsub = transport.subscribeFileTransferMessages((msg) => {
      const msgType = typeof msg.type === 'string' ? msg.type : '';
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (payload.requestId !== requestId) return;
      if (msgType === 'file-download-chunk') {
        const chunkIndex = typeof payload.chunkIndex === 'number' ? payload.chunkIndex : chunks.size;
        const dataBase64 = typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
        chunks.set(chunkIndex, dataBase64 ? base64ToUint8(dataBase64) : new Uint8Array(0));
      } else if (msgType === 'file-download-complete') {
        const orderedKeys = [...chunks.keys()].sort((a, b) => a - b);
        const total = orderedKeys.reduce((sum, idx) => sum + (chunks.get(idx)?.length ?? 0), 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const idx of orderedKeys) {
          const part = chunks.get(idx)!;
          merged.set(part, offset);
          offset += part.length;
        }
        finishOk(merged);
      } else if (msgType === 'file-download-error') {
        finishErr(String(payload.error ?? payload.message ?? '拉取文件失败'));
      }
    });

    const sent = transport.sendMessage(sessionId, {
      type: 'file-download-request',
      payload: {
        requestId,
        remotePath,
        fileName,
        totalBytes: 0,
      },
    });
    if (!sent) {
      finishErr('文件传输连接未就绪');
    }
  });
}

async function listRemoteDirViaTransport(
  transport: FileHubTransportPort,
  sessionId: string,
  remotePath: string,
): Promise<FileHubDirectoryEntry[]> {
  const requestId = `hub-ls-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<FileHubDirectoryEntry[]>((resolvePromise, rejectPromise) => {
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      unsub?.();
      rejectPromise(new Error(`读取共享目录超时 (${remotePath})`));
    }, 15_000);

    const finishOk = (entries: FileHubDirectoryEntry[]) => {
      clearTimeout(timer);
      unsub?.();
      resolvePromise(entries);
    };
    const finishErr = (message: string) => {
      clearTimeout(timer);
      unsub?.();
      rejectPromise(new Error(message));
    };

    unsub = transport.subscribeFileTransferMessages((msg) => {
      const msgType = typeof msg.type === 'string' ? msg.type : '';
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (payload.requestId !== requestId) return;
      if (msgType === 'file-list-response') {
        const rawEntries = Array.isArray(payload.entries) ? payload.entries : [];
        const entries: FileHubDirectoryEntry[] = rawEntries
          .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
          .map((entry) => ({
            name: typeof entry.name === 'string' ? entry.name : '',
            isDir: entry.type === 'directory',
            size: Number(entry.size ?? 0),
            mtimeMs: Number(entry.modified ?? 0),
          }))
          .filter((entry) => entry.name.length > 0);
        finishOk(entries);
      } else if (msgType === 'file-list-error' || msgType === 'file-download-error' || msgType === 'file-transfer-error') {
        finishErr(String(payload.error ?? payload.message ?? '读取共享目录失败'));
      }
    });

    const sent = transport.sendMessage(sessionId, {
      type: 'file-list-request',
      payload: { requestId, path: remotePath },
    });
    if (!sent) {
      finishErr('文件传输连接未就绪');
    }
  });
}

export async function uploadHubChunksViaTransport(
  transport: FileHubTransportPort,
  sessionId: string,
  remoteDir: string,
  fileName: string,
  totalBytes: number,
  readSlice: (offset: number, length: number) => Promise<string>,
  options?: { avoidOverwrite?: boolean },
): Promise<{ filePath: string; fileName: string }> {
  const requestId = `hub-ul-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / FILE_TRANSFER_WIRE_CHUNK_BYTES));

  return new Promise<{ filePath: string; fileName: string }>((resolvePromise, rejectPromise) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsub?.();
      rejectPromise(new Error(`上传文件超时 (${fileName})`));
    }, 60_000);

    const finishOk = (remotePath: string, finalName: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      resolvePromise({ filePath: remotePath, fileName: finalName });
    };
    const finishErr = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      rejectPromise(new Error(message));
    };

    unsub = transport.subscribeFileTransferMessages((msg) => {
      const msgType = typeof msg.type === 'string' ? msg.type : '';
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (payload.requestId !== requestId) return;
      if (msgType === 'file-upload-complete') {
        const finalPath = typeof payload.filePath === 'string' && payload.filePath.trim()
          ? payload.filePath
          : (typeof payload.path === 'string' && payload.path.trim() ? payload.path : `${remoteDir}/${fileName}`);
        const finalName = typeof payload.fileName === 'string' && payload.fileName.trim()
          ? payload.fileName
          : (finalPath.split('/').pop() || fileName);
        finishOk(finalPath, finalName);
      } else if (msgType === 'file-upload-error') {
        finishErr(String(payload.error ?? payload.message ?? '上传文件失败'));
      }
    });

    void (async () => {
      try {
        const started = transport.sendMessage(sessionId, {
          type: 'file-upload-start',
          payload: {
            requestId,
            targetDir: remoteDir,
            fileName,
            fileSize: totalBytes,
            chunkCount,
            resume: false,
            ...(options?.avoidOverwrite ? { avoidOverwrite: true } : {}),
          },
        });
        if (!started) {
          finishErr('文件传输连接未就绪');
          return;
        }

        for (let chunkIndex = 0; chunkIndex < chunkCount && !settled; chunkIndex += 1) {
          const offset = chunkIndex * FILE_TRANSFER_WIRE_CHUNK_BYTES;
          const length = Math.min(FILE_TRANSFER_WIRE_CHUNK_BYTES, Math.max(0, totalBytes - offset));
          const dataBase64 = totalBytes === 0 ? '' : await readSlice(offset, length);
          const sentChunk = transport.sendMessage(sessionId, {
            type: 'file-upload-chunk',
            payload: { requestId, chunkIndex, dataBase64 },
          });
          if (!sentChunk) {
            finishErr('传输分片失败：连接已断开');
            return;
          }
          if ((chunkIndex + 1) % 8 === 0) {
            await new Promise<void>((r) => setTimeout(r, 0));
          }
        }

        if (!settled) {
          const ended = transport.sendMessage(sessionId, {
            type: 'file-upload-end',
            payload: { requestId },
          });
          if (!ended) {
            finishErr('结束上传失败：连接已断开');
          }
        }
      } catch (err) {
        finishErr(err instanceof Error ? err.message : String(err));
      }
    })();
  });
}

export function FileHubDrawer({
  open,
  hosts,
  transport,
  activeTarget,
  relayDevices,
  initialSharedPayload,
  onConsumeInitialShared,
  initialDroppedItems,
  onConsumeInitialDropped,
  onOpenSettings,
  onOpenClipboard,
  onClose,
}: FileHubDrawerProps) {
  const [hubConfig, setHubConfig] = useState<AccountFileHubConfig>(() => readLocalFileHubConfig());
  const hostsIdentityKey = useMemo(
    () => hosts.map((h) => `${h.id}:${h.relayDeviceId ?? ''}:${h.isStorageDevice ? '1' : '0'}`).join('|'),
    [hosts],
  );
  const directoryDevices = useMemo(
    () => (open ? (readTraversalRelayAccountState()?.directory?.devices ?? []) : []),
    [open, hostsIdentityKey],
  );
  const storageOptions = useMemo(
    () => mergeFileHubStorageDeviceOptions(directoryDevices, hubConfig),
    [directoryDevices, hubConfig],
  );
  const storageHosts = useMemo(
    () => hosts.filter((h) =>
      Boolean(h.isStorageDevice || storageOptions.some((d) => matchesHostToStorageDevice(h, d)) || isT2sHost(h)),
    ),
    [hosts, storageOptions],
  );
  const activeHost = useMemo(() => {
    const configuredOption = hubConfig.defaultStorageDeviceId
      ? storageOptions.find((d) => d.deviceId === hubConfig.defaultStorageDeviceId)
      : undefined;
    const configuredMatch = configuredOption
      ? (storageHosts.find((h) => matchesHostToStorageDevice(h, configuredOption)) ?? null)
      : null;
    const optionMatch =
      storageOptions
        .map((option) => storageHosts.find((h) => matchesHostToStorageDevice(h, option)) ?? null)
        .find((host): host is Host => host !== null) ?? null;
    return decideFileHubPreferredHost({
      configuredMatch,
      optionMatch,
      storageFlagged: storageHosts.find((h) => h.isStorageDevice) ?? null,
      t2s: storageHosts.find(isT2sHost) ?? null,
      firstHost: storageHosts[0] ?? null,
    });
  }, [storageHosts, storageOptions, hubConfig.defaultStorageDeviceId]);
  const activeStorageOption = useMemo(
    () => (activeHost ? storageOptions.find((d) => matchesHostToStorageDevice(activeHost, d)) ?? null : null),
    [activeHost, storageOptions],
  );
  const activeHubRoot = useMemo(
    () => (activeHost ? resolveHubRootForHost(activeHost, activeStorageOption, hubConfig) : hubConfig.defaultStorageRoot ?? ''),
    [activeHost, activeStorageOption, hubConfig],
  );
  const activeShareDirName = activeStorageOption?.shareDirName || hubConfig.shareDirName || FILE_HUB_SHARE_DIR_NAME;
  const targetOptions = useMemo(
    () => buildHubTargetOptions(
      hosts,
      relayDevices ?? directoryDevices.map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        connected: Boolean(d.client?.connected || d.daemon?.presence?.connected),
      })),
    ),
    [hosts, relayDevices, directoryDevices],
  );
  const currentDeviceKeys = useMemo(() => getCurrentDeviceKeys(), []);

  const [items, setItems] = useState<FileHubItem[]>([]);
  const [showAllItems, setShowAllItems] = useState(true);
  const [sortField, setSortField] = useState<FileHubSortField>('time');
  const [sortDirection, setSortDirection] = useState<FileHubSortDirection>('desc');
  const [editMode, setEditMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingSendFiles, setPendingSendFiles] = useState<PendingHubFile[]>([]);
  const [lastTargetId, setLastTargetId] = useState<string>(() => readLastHubTarget());
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pulledPathsByKey, setPulledPathsByKey] = useState<Record<string, string>>({});
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const webFileInputRef = useRef<HTMLInputElement | null>(null);
  const lastConsumedShareRef = useRef<SharedIntentPayload | null>(null);
  const lastConsumedDroppedRef = useRef<readonly ResolvedSuperHubDropItem[] | null>(null);
  const inFlightRef = useRef(false);
  const lastAutoRefreshKeyRef = useRef('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadAccountFileHubConfig().then((loaded) => {
      if (!cancelled) setHubConfig(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!initialSharedPayload || lastConsumedShareRef.current === initialSharedPayload) return;
    lastConsumedShareRef.current = initialSharedPayload;
    const incoming: PendingHubFile[] = (initialSharedPayload.items ?? []).map((item: SharedInboxItem, idx) => ({
      id: `share-${Date.now()}-${idx}`,
      fileName: item.fileName,
      mimeType: item.mimeType,
      bytes: item.bytes,
      cachePath: item.cachePath,
    }));
    if (incoming.length === 0 && initialSharedPayload.text) {
      const textFile = new File([initialSharedPayload.text], `share-${Date.now()}.txt`, {
        type: 'text/plain;charset=utf-8',
      });
      incoming.push({
        id: `share-txt-${Date.now()}`,
        fileName: textFile.name,
        mimeType: textFile.type,
        bytes: textFile.size,
        browserFile: textFile,
      });
    }
    if (incoming.length > 0) setPendingSendFiles(incoming);
    onConsumeInitialShared?.();
  }, [initialSharedPayload, onConsumeInitialShared]);

  useEffect(() => {
    if (!initialDroppedItems || initialDroppedItems.length === 0 || lastConsumedDroppedRef.current === initialDroppedItems) return;
    lastConsumedDroppedRef.current = initialDroppedItems;
    const incoming: PendingHubFile[] = initialDroppedItems.map((entry, idx) => {
      const file = dropItemToUploadFile(entry);
      return {
        id: `drop-${Date.now()}-${idx}`,
        fileName: file.name,
        mimeType: file.type || entry.mimeType,
        bytes: file.size,
        browserFile: file,
      };
    });
    setPendingSendFiles(incoming);
    onConsumeInitialDropped?.();
  }, [initialDroppedItems, onConsumeInitialDropped]);

  const latestRefreshDepsRef = useRef({
    activeHost,
    activeHubRoot,
    activeShareDirName,
    activeStorageOption,
    hubConfig,
    transport,
  });
  latestRefreshDepsRef.current = {
    activeHost,
    activeHubRoot,
    activeShareDirName,
    activeStorageOption,
    hubConfig,
    transport,
  };

  const refreshList = useCallback(async () => {
    if (inFlightRef.current) return;
    const {
      activeHost: host,
      activeHubRoot: hubRootSnapshot,
      activeShareDirName: shareDirNameSnapshot,
      activeStorageOption: storageOption,
      hubConfig: configSnapshot,
      transport: currentTransport,
    } = latestRefreshDepsRef.current;
    if (!host) {
      setErrorText('尚未配置存储设备，请点右上角齿轮设置。');
      return;
    }
    if (!currentTransport) {
      setErrorText('文件传输通道尚未就绪。');
      return;
    }
    inFlightRef.current = true;
    setLoading(true);
    setErrorText(null);
    try {
      const hubRoot = hubRootSnapshot || resolveHubRootForHost(host, storageOption, configSnapshot);
      const shareDir = resolveFileHubShareDir(hubRoot, shareDirNameSnapshot);
      const sessionId = await currentTransport.prepareHostSession(host);
      const [manifestRes, dirRes] = await Promise.allSettled([
        downloadHubBytesViaTransport(
          currentTransport,
          sessionId,
          `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
          FILE_HUB_MANIFEST_NAME,
        ),
        listRemoteDirViaTransport(currentTransport, sessionId, shareDir),
      ]);
      let manifest: FileHubManifest | null = null;
      if (manifestRes.status === 'fulfilled') {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(manifestRes.value)) as FileHubManifest;
          manifest = pruneExpiredFileHubManifest(parsed);
        } catch {
          manifest = null;
        }
      }
      const shareEntries = dirRes.status === 'fulfilled' ? dirRes.value : [];
      if (manifestRes.status === 'rejected' && dirRes.status === 'rejected') {
        const formatErr = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
        const dirMsg = formatErr(dirRes.reason);
        const manifestMsg = formatErr(manifestRes.reason);
        setItems([]);
        setErrorText(dirMsg || manifestMsg || '拉取中转站列表失败');
        return;
      }
      const mergedItems = mergeFileHubManifestWithShareEntries(manifest?.items ?? [], shareEntries, {
        storageDeviceId: storageOption?.deviceId || host.relayDeviceId || host.id,
        storageRoot: hubRoot,
        shareDirName: shareDirNameSnapshot,
      });
      setItems([...mergedItems]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  const autoRefreshKey = open && activeHost && transport
    ? `${activeHost.id}|${activeHubRoot}|${activeShareDirName}`
    : '';
  useEffect(() => {
    if (!open) {
      lastAutoRefreshKeyRef.current = '';
      return;
    }
    if (!autoRefreshKey || autoRefreshKey === lastAutoRefreshKeyRef.current) return;
    lastAutoRefreshKeyRef.current = autoRefreshKey;
    void refreshList();
  }, [open, autoRefreshKey, refreshList]);

  const handlePickFiles = async () => {
    if (isAndroidShareIntentSupported()) {
      try {
        const res = await ShareIntent.pickAnyFiles();
        if (!res.canceled && res.items.length > 0) {
          setPendingSendFiles(
            res.items.map((item, idx) => ({
              id: `pick-${Date.now()}-${idx}`,
              fileName: item.fileName,
              mimeType: item.mimeType,
              bytes: item.bytes,
              cachePath: item.cachePath,
            })),
          );
        }
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    webFileInputRef.current?.click();
  };

  const handleSendToTarget = async (targetId: string) => {
    const filesToSend = pendingSendFiles;
    if (!activeHost || filesToSend.length === 0) return;
    if (!transport) {
      setErrorText('文件传输通道尚未就绪。');
      return;
    }
    writeLastHubTarget(targetId);
    setLastTargetId(targetId);
    setUploading(true);
    setErrorText(null);
    const targetOption = targetOptions.find((t) => t.id === targetId) ?? null;
    const targetLabel = targetOption?.label ?? targetId;
    const isHubTarget = Boolean(targetOption?.isHub) || targetId === 'all' || targetId === '*';
    const directHost = isHubTarget ? null : (
      (targetOption?.hostId ? hosts.find((h) => h.id === targetOption.hostId) : undefined)
      ?? hosts.find((h) =>
        [h.relayDeviceId, h.daemonHostId, h.id, h.name]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .some((v) => v.trim().toLowerCase() === targetId.trim().toLowerCase()),
      )
      ?? null
    );
    const sendDecision = decideHubTargetSendMode({
      isHubTarget,
      targetOnline: isHubTarget ? true : targetOption?.online !== false,
      hasDirectHost: Boolean(directHost),
    });
    if (sendDecision.mode === 'direct-peer-host' && directHost) {
      setStatusText(`正在直传 ${filesToSend.length} 个文件至 ${targetLabel}...`);
      try {
        const directSessionId = await transport.prepareHostSession(directHost);
        for (const pending of filesToSend) {
          const readSlice = async (offset: number, length: number): Promise<string> => {
            if (pending.cachePath) {
              const chunk = await ShareIntent.readSharedFileChunk({
                cachePath: pending.cachePath,
                offset,
                length,
              });
              return chunk.dataBase64;
            }
            if (pending.browserFile) {
              const buf = await pending.browserFile.slice(offset, offset + length).arrayBuffer();
              return uint8ToBase64(new Uint8Array(buf));
            }
            return '';
          };
          await uploadHubChunksViaTransport(
            transport,
            directSessionId,
            DEFAULT_DIRECT_INBOX_DIR,
            pending.fileName,
            pending.bytes,
            readSlice,
            { avoidOverwrite: true },
          );
          if (pending.cachePath) {
            await ShareIntent.clearSharedFile({ cachePath: pending.cachePath }).catch(() => undefined);
          }
        }
        setPendingSendFiles([]);
        setStatusText(`已直传 ${filesToSend.length} 个文件至 ${targetLabel}（${DEFAULT_DIRECT_INBOX_DIR}）`);
        return;
      } catch {
        setStatusText(`直传未通，改存中转站（${targetLabel}）...`);
      }
    }
    setStatusText(`正在发送 ${filesToSend.length} 个文件至 ${targetLabel}...`);
    const normalizedTargets = normalizeHubTargetIds(targetId);
    try {
      const hubRoot = activeHubRoot || resolveHubRootForHost(activeHost, activeStorageOption, hubConfig);
      const shareDir = resolveFileHubShareDir(hubRoot, activeShareDirName);
      const sessionId = await transport.prepareHostSession(activeHost);
      let manifest: FileHubManifest | null = null;
      try {
        const bytes = await downloadHubBytesViaTransport(
          transport,
          sessionId,
          `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
          FILE_HUB_MANIFEST_NAME,
        );
        manifest = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
      } catch {
        manifest = null;
      }
      const sourceDevice = detectSourceDeviceLabel();
      let completed = 0;
      for (const pending of filesToSend) {
        const nowMs = Date.now();
        const itemId = `hub-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        const activeExisting = manifest ? pruneExpiredFileHubManifest(manifest, nowMs).items : [];
        const hubRelPath = buildFileHubShareRelPath(pending.fileName, activeExisting, itemId, activeShareDirName);
        const uploadFileName = hubRelPath.split('/').pop() || pending.fileName;
        const readSlice = async (offset: number, length: number): Promise<string> => {
          if (pending.cachePath) {
            const chunk = await ShareIntent.readSharedFileChunk({
              cachePath: pending.cachePath,
              offset,
              length,
            });
            return chunk.dataBase64;
          }
          if (pending.browserFile) {
            const buf = await pending.browserFile.slice(offset, offset + length).arrayBuffer();
            return uint8ToBase64(new Uint8Array(buf));
          }
          return '';
        };
        await uploadHubChunksViaTransport(
          transport,
          sessionId,
          shareDir,
          uploadFileName,
          pending.bytes,
          readSlice,
        );
        const newItem: FileHubItem = {
          itemId,
          fileName: pending.fileName,
          bytes: pending.bytes,
          sha256: '',
          sourceDevice,
          targetDevices: normalizedTargets,
          route: 't2s-shared-hub',
          storageKind: 't2s-hub',
          storageDeviceId: activeStorageOption?.deviceId || activeHost.relayDeviceId || activeHost.id,
          storageRoot: hubRoot,
          hubRelPath,
          createdAt: new Date(nowMs).toISOString(),
          expiresAt: new Date(nowMs + DEFAULT_FILE_HUB_TTL_MS).toISOString(),
        };
        manifest = upsertFileHubManifestItem(manifest, newItem, nowMs);
        completed += 1;
        setStatusText(`正在发送至 ${targetLabel} (${completed}/${filesToSend.length})...`);
        if (pending.cachePath) {
          await ShareIntent.clearSharedFile({ cachePath: pending.cachePath }).catch(() => undefined);
        }
      }
      if (manifest) {
        const encoded = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
        await uploadHubChunksViaTransport(
          transport,
          sessionId,
          hubRoot,
          FILE_HUB_MANIFEST_NAME,
          encoded.length,
          async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
        );
        const uploadedManifest = manifest;
        setItems((prev) => [
          ...uploadedManifest.items,
          ...prev.filter(
            (item) =>
              item.itemId.startsWith('share:')
              && !uploadedManifest.items.some((m) => m.hubRelPath && m.hubRelPath === item.hubRelPath),
          ),
        ]);
      }
      setPendingSendFiles([]);
      setStatusText(`已发送 ${filesToSend.length} 个文件至 ${targetLabel}`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const resolveItemRemotePath = (host: Host, item: FileHubItem): string | null => {
    const hubRoot = item.storageRoot || activeHubRoot || resolveHubRootForHost(host, activeStorageOption, hubConfig);
    return item.hubRelPath ? `${hubRoot}/${item.hubRelPath}` : (item.remotePath ?? null);
  };

  const targetCacheScope = activeTarget?.targetHost?.id ?? 'local';
  const getPulledPathCacheKey = (itemId: string) => `${itemId}::${targetCacheScope}`;
  const rememberPulledPath = (itemId: string, path: string) => {
    const key = getPulledPathCacheKey(itemId);
    setPulledPathsByKey((prev) => (prev[key] === path ? prev : { ...prev, [key]: path }));
  };

  const hostsReferToSameMachine = (a: Host, b: Host): boolean => {
    if (a.id === b.id) return true;
    if (a.daemonHostId && b.daemonHostId && a.daemonHostId === b.daemonHostId) return true;
    if (a.relayDeviceId && b.relayDeviceId && a.relayDeviceId === b.relayDeviceId) return true;
    return sessionSemanticOwnersMatch(a, b);
  };

  const materializeItemPathForTarget = async (item: FileHubItem): Promise<string> => {
    const cacheKey = getPulledPathCacheKey(item.itemId);
    const cached = pulledPathsByKey[cacheKey];
    if (cached) return cached;
    if (!activeHost || !transport) {
      throw new Error('文件中转站尚未就绪');
    }
    const hubRemotePath = resolveItemRemotePath(activeHost, item);
    if (!hubRemotePath) {
      throw new Error(`找不到 ${item.fileName} 的中转站路径`);
    }
    const targetHost = activeTarget?.targetHost ?? null;
    if (targetHost) {
      if (hostsReferToSameMachine(targetHost, activeHost)) {
        rememberPulledPath(item.itemId, hubRemotePath);
        return hubRemotePath;
      }
      const hubSessionId = await transport.prepareHostSession(activeHost);
      const bytes = await downloadHubBytesViaTransport(
        transport,
        hubSessionId,
        hubRemotePath,
        item.fileName,
      );
      const targetSessionId = await transport.prepareHostSession(targetHost);
      const uploaded = await uploadHubChunksViaTransport(
        transport,
        targetSessionId,
        REMOTE_DROP_INBOX_DIR,
        item.fileName,
        bytes.length,
        async (offset, length) => uint8ToBase64(bytes.subarray(offset, offset + length)),
        { avoidOverwrite: true },
      );
      rememberPulledPath(item.itemId, uploaded.filePath);
      return uploaded.filePath;
    }

    if (
      isAndroidNativeDownloadSupported()
      && typeof StoragePermissionPlugin.downloadUrlToFile === 'function'
    ) {
      const directTarget = resolveDirectHttpDownloadTarget(activeHost, hubRemotePath);
      if (directTarget) {
        try {
          const saved = await StoragePermissionPlugin.downloadUrlToFile({
            requestId: `hub-path-${item.itemId}-${Date.now().toString(36)}`,
            url: directTarget.url,
            token: directTarget.token,
            fileName: item.fileName,
            destination: 'downloads',
            totalBytes: Number.isInteger(item.bytes) && item.bytes > 0 ? item.bytes : undefined,
          });
          const localPath = saved.path?.trim() || hubRemotePath;
          rememberPulledPath(item.itemId, localPath);
          return localPath;
        } catch {
          // Fall back to WS transport download when direct HTTP endpoint is unreachable.
        }
      }
    }
    const hubSessionId = await transport.prepareHostSession(activeHost);
    const bytes = await downloadHubBytesViaTransport(
      transport,
      hubSessionId,
      hubRemotePath,
      item.fileName,
    );
    const saved = await saveLocalFileAndInvoke({
      fileName: item.fileName,
      bytes,
      mode: 'open',
      invokeImmediately: false,
    });
    const resolvedPath = saved.path?.trim() || hubRemotePath;
    rememberPulledPath(item.itemId, resolvedPath);
    return resolvedPath;
  };

  const handlePullAndCopyPath = async (item: FileHubItem) => {
    setBusyId(item.itemId);
    setErrorText(null);
    setStatusText(`正在拉取 ${item.fileName} 路径...`);
    try {
      const resolvedPath = await materializeItemPathForTarget(item);
      const copied = await copyTextToLocalClipboard(resolvedPath);
      setStatusText(
        copied
          ? `已复制路径：${resolvedPath}`
          : `已拉取到本地路径：${resolvedPath}（可手动复制）`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handlePullAndPastePath = async (item: FileHubItem) => {
    if (!activeTarget?.pastePathText) {
      await handlePullAndCopyPath(item);
      return;
    }
    setBusyId(item.itemId);
    setErrorText(null);
    setStatusText(`正在拉取 ${item.fileName} 并准备贴入...`);
    let resolvedPath: string | null = null;
    try {
      resolvedPath = await materializeItemPathForTarget(item);
      await copyTextToLocalClipboard(resolvedPath);
      const pasteResult = await activeTarget.pastePathText(resolvedPath);
      if (pasteResult.ok) {
        setStatusText(`已拉取并贴入：${resolvedPath}`);
        onClose();
        return;
      }
      const errMsg = pasteResult.error?.trim() || '目标窗口未接受输入';
      setErrorText(`自动粘贴失败（${errMsg}），文件已拉取到 ${resolvedPath} 且路径已复制，可点击「复制路径」手动粘贴。`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (resolvedPath) {
        setErrorText(`自动粘贴失败（${errMsg}），文件已拉取到 ${resolvedPath} 且路径已复制，可点击「复制路径」手动粘贴。`);
      } else {
        setErrorText(errMsg);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handlePullAndInvoke = async (item: FileHubItem, mode: 'open' | 'share') => {
    if (!activeHost || !transport) return;
    const remotePath = resolveItemRemotePath(activeHost, item);
    if (!remotePath) return;
    const mimeType = inferMimeTypeFromFileName(item.fileName);
    setBusyId(item.itemId);
    setErrorText(null);
    setStatusText(`正在接收 ${item.fileName}...`);
    try {
      if (
        isAndroidNativeDownloadSupported()
        && typeof StoragePermissionPlugin.downloadUrlToFile === 'function'
      ) {
        const directTarget = resolveDirectHttpDownloadTarget(activeHost, remotePath);
        if (directTarget) {
          let directSaved: { path: string; fileName?: string } | null = null;
          try {
            directSaved = await StoragePermissionPlugin.downloadUrlToFile({
              requestId: `hub-dl-${item.itemId}-${Date.now().toString(36)}`,
              url: directTarget.url,
              token: directTarget.token,
              fileName: item.fileName,
              destination: 'downloads',
              mimeType,
              totalBytes: Number.isInteger(item.bytes) && item.bytes > 0 ? item.bytes : undefined,
            });
          } catch {
            directSaved = null;
          }
          if (directSaved) {
            const savedPath = directSaved.path?.trim() || '';
            if (savedPath && !savedPath.startsWith('content://')) {
              rememberPulledPath(item.itemId, savedPath);
            }
            await StoragePermissionPlugin.openFile({ path: directSaved.path, mimeType, mode });
            setStatusText(`已保存到下载目录并${mode === 'share' ? '拉起分享' : '打开'}：${directSaved.fileName || item.fileName}`);
            return;
          }
        }
      }
      const sessionId = await transport.prepareHostSession(activeHost);
      const bytes = await downloadHubBytesViaTransport(
        transport,
        sessionId,
        remotePath,
        item.fileName,
      );
      const result = await saveLocalFileAndInvoke({
        fileName: item.fileName,
        bytes,
        mimeType,
        mode,
        invokeImmediately: true,
      });
      if (!result.ok) {
        setErrorText(result.error || `保存 ${item.fileName} 失败`);
      } else {
        const savedPath = result.path?.trim() || '';
        if (savedPath && !savedPath.startsWith('content://')) {
          rememberPulledPath(item.itemId, savedPath);
        }
        setStatusText(`已保存到下载目录并${mode === 'share' ? '拉起分享' : '打开'}：${result.fileName}`);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const sendWsFileHubDelete = useCallback((
    sessionId: string,
    itemId: string,
    hubRoot: string,
    shareDirName: string,
  ): Promise<{ ok: boolean; error?: string }> => new Promise((resolve) => {
    if (!transport) {
      resolve({ ok: false, error: '文件传输通道尚未就绪' });
      return;
    }
    const requestId = `fhdel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const timer = window.setTimeout(() => {
      unsub();
      resolve({ ok: false, error: '删除请求超时' });
    }, 10_000);
    const unsub = transport.subscribeFileTransferMessages((msg) => {
      if (String(msg.type) !== 'file-hub-delete-response') return;
      const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
      if (String(payload.requestId ?? '') !== requestId) return;
      window.clearTimeout(timer);
      unsub();
      resolve({
        ok: payload.ok === true,
        error: typeof payload.error === 'string' ? payload.error : undefined,
      });
    });
    const sent = transport.sendMessage(sessionId, {
      type: 'file-hub-delete-request',
      payload: { requestId, itemId, rootDir: hubRoot, shareDirName },
    });
    if (!sent) {
      window.clearTimeout(timer);
      unsub();
      resolve({ ok: false, error: '发送删除请求失败' });
    }
  }), [transport]);

  const handleRemoveItems = async (targets: readonly FileHubItem[]) => {
    if (!activeHost || targets.length === 0) return;
    setBusyId(targets.length === 1 ? targets[0].itemId : '__batch__');
    setErrorText(null);
    setStatusText(null);
    let deletedCount = 0;
    const errors: string[] = [];
    let sessionId: string | null = null;
    try {
      const origin = formatDirectDaemonHttpOrigin(activeHost.bridgeHost, activeHost.bridgePort);
      for (const item of targets) {
        let deleted = false;
        let lastErr = '';
        if (origin && typeof fetch === 'function') {
          try {
            const headers = buildBearerAuthHeader('daemon_auth', activeHost.authToken);
            const resp = await fetch(
              `${origin}/v1/file-hub/items/${encodeURIComponent(item.itemId)}`,
              {
                method: 'DELETE',
                headers,
                signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                  ? AbortSignal.timeout(4000)
                  : undefined,
              },
            );
            if (resp.ok) {
              deleted = true;
            } else {
              lastErr = `HTTP ${resp.status}`;
            }
          } catch (err) {
            lastErr = err instanceof Error ? err.message : String(err);
          }
        }
        if (!deleted && transport) {
          if (!sessionId) {
            sessionId = await transport.prepareHostSession(activeHost);
          }
          const hubRoot = item.storageRoot || activeHubRoot || resolveHubRootForHost(activeHost, activeStorageOption, hubConfig);
          const wsRes = await sendWsFileHubDelete(sessionId, item.itemId, hubRoot, activeShareDirName);
          if (wsRes.ok) {
            deleted = true;
          } else {
            lastErr = wsRes.error ?? lastErr;
          }
          if (!deleted && !item.itemId.startsWith('share:')) {
            try {
              const bytes = await downloadHubBytesViaTransport(
                transport,
                sessionId,
                `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
                FILE_HUB_MANIFEST_NAME,
              );
              const manifest = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
              const updated = removeFileHubManifestItem(manifest, item.itemId);
              const encoded = new TextEncoder().encode(`${JSON.stringify(updated, null, 2)}\n`);
              await uploadHubChunksViaTransport(
                transport,
                sessionId,
                hubRoot,
                FILE_HUB_MANIFEST_NAME,
                encoded.length,
                async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
              );
              deleted = true;
            } catch (err) {
              lastErr = err instanceof Error ? err.message : String(err);
            }
          }
        }
        if (deleted) {
          deletedCount += 1;
        } else {
          errors.push(`${item.fileName}: ${lastErr || '删除失败'}`);
        }
      }
      if (deletedCount > 0) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const target of targets) next.delete(target.itemId);
          return next;
        });
        const removedSet = new Set(targets.map((t) => t.itemId));
        setItems((prev) => prev.filter((item) => !removedSet.has(item.itemId)));
        setStatusText(`已删除 ${deletedCount} 个文件`);
        void refreshList();
      }
      if (errors.length > 0) {
        setErrorText(`部分删除失败：${errors.join('；')}`);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveItem = async (item: FileHubItem) => {
    await handleRemoveItems([item]);
  };

  const handleSortFieldClick = (nextField: FileHubSortField) => {
    if (sortField === nextField) {
      setSortDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortField(nextField);
      setSortDirection(nextField === 'time' ? 'desc' : 'asc');
    }
  };

  const visibleItems = useMemo(() => {
    const filtered = filterFileHubItemsByAudience(
      items.map((item) => ({ ...item, targets: item.targetDevices })),
      currentDeviceKeys,
      showAllItems,
    );
    return sortFileHubItems(filtered, sortField, sortDirection);
  }, [items, currentDeviceKeys, showAllItems, sortField, sortDirection]);

  const toggleSelectItem = (itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  };

  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every((item) => selectedIds.has(item.itemId));
  const selectedVisibleItems = useMemo(
    () => visibleItems.filter((item) => selectedIds.has(item.itemId)),
    [visibleItems, selectedIds],
  );

  if (!open) return null;
  const headerBtnStyle = {
    minHeight: '32px',
    padding: '0 8px',
    borderRadius: '8px',
    fontSize: '12px',
    fontWeight: 600,
    whiteSpace: 'nowrap' as const,
    flexShrink: 0,
  };
  const selectedChipStyle = {
    backgroundColor: 'var(--design-selected-strong, var(--zterm-panel-active))',
    color: 'var(--design-text, var(--zterm-panel-text))',
    border: '1px solid var(--design-outline-strong, var(--zterm-panel-border))',
  };
  const neutralActionBtnStyle = {
    backgroundColor: 'var(--design-selected-strong, var(--zterm-panel-active))',
    color: 'var(--design-text, var(--zterm-panel-text))',
    border: '1px solid var(--design-outline-strong, var(--zterm-panel-border))',
  };
  return (
    <div
      data-testid="android-file-hub-drawer"
      data-no-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      aria-label="文件中转站"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(6, 10, 18, 0.72)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        boxSizing: 'border-box',
        overflow: 'hidden',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          boxSizing: 'border-box',
          width: '100%',
          maxWidth: '100%',
          overflow: 'hidden',
          background: 'var(--design-background, var(--zterm-panel-bg))',
          color: 'var(--design-text, var(--zterm-panel-text))',
          borderTopLeftRadius: 14,
          borderTopRightRadius: 14,
          borderTop: '1px solid var(--design-outline, var(--zterm-panel-border))',
          padding: 14,
          maxHeight: '84vh',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, minWidth: 0 }}>
          <div style={{ minWidth: 0, flex: '1 1 140px' }}>
            <div style={{ fontSize: 16, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              文件中转站
            </div>
            <div style={{ fontSize: 11, color: 'var(--design-text-muted, var(--zterm-panel-muted))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activeHost
                ? `${activeStorageOption?.displayName || activeHost.name} · ${resolveFileHubShareDir(activeHubRoot, activeShareDirName)}`
                : '未配置存储设备'}
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', flexShrink: 0, maxWidth: '100%' }}>
            {onOpenClipboard ? (
              <AmbientButton
                type="button"
                variant="option"
                data-testid="android-file-hub-open-clipboard"
                onClick={() => {
                  onClose();
                  onOpenClipboard();
                }}
                style={headerBtnStyle}
              >
                剪贴板
              </AmbientButton>
            ) : null}
            <AmbientButton
              type="button"
              variant="option"
              data-testid="android-file-hub-refresh-btn"
              onClick={() => void refreshList()}
              disabled={loading}
              style={headerBtnStyle}
            >
              刷新
            </AmbientButton>
            <AmbientButton
              type="button"
              variant="option"
              data-testid="android-file-hub-open-settings"
              aria-label="设置"
              title="中转站设置"
              onClick={() => {
                onClose();
                onOpenSettings?.();
              }}
              style={{ ...headerBtnStyle, padding: '0 10px' }}
            >
              <MinimalIcon name="settings" size={16} />
            </AmbientButton>
            <AmbientButton
              type="button"
              variant="option"
              onClick={onClose}
              style={headerBtnStyle}
            >
              关闭
            </AmbientButton>
          </div>
        </div>
        {activeTarget ? (
          <div
            data-testid="file-hub-active-target-banner"
            style={{
              fontSize: 12,
              padding: '6px 10px',
              borderRadius: 6,
              border: '1px solid var(--design-outline, var(--zterm-panel-border))',
              background: 'var(--design-surface, var(--zterm-panel-surface))',
              color: 'var(--design-text, var(--zterm-panel-text))',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
            }}
          >
            {`当前窗口：${activeTarget.label}`}
          </div>
        ) : null}

        {!activeHost ? (
          <div
            data-testid="android-file-hub-setup-prompt"
            style={{
              padding: '12px 14px',
              borderRadius: 8,
              background: 'rgba(245, 158, 11, 0.14)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              fontSize: 13,
            }}
          >
            <span>尚未配置中转站存储设备</span>
            <AmbientButton
              type="button"
              variant="option"
              onClick={() => {
                onClose();
                onOpenSettings?.();
              }}
              style={{ ...neutralActionBtnStyle, minHeight: 34, width: 'auto', padding: '0 14px', borderRadius: 8, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              去设置
            </AmbientButton>
          </div>
        ) : null}

        <input
          ref={webFileInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) {
              setPendingSendFiles(
                files.map((f, idx) => ({
                  id: `web-${Date.now()}-${idx}`,
                  fileName: f.name,
                  mimeType: f.type || 'application/octet-stream',
                  bytes: f.size,
                  browserFile: f,
                })),
              );
            }
            e.target.value = '';
          }}
        />

        <AmbientButton
          type="button"
          variant="option"
          data-testid="android-file-hub-send-btn"
          onClick={() => void handlePickFiles()}
          disabled={uploading || !activeHost}
          style={{ ...neutralActionBtnStyle, width: '100%', boxSizing: 'border-box', minHeight: 42, borderRadius: 8, fontSize: 14, fontWeight: 600 }}
        >
          {uploading ? '发送中...' : '发文件到中转站'}
        </AmbientButton>

        {pendingSendFiles.length > 0 ? (
          <HubTargetCapsuleBar
            targets={targetOptions}
            lastTargetId={lastTargetId}
            busy={uploading}
            title={`已选 ${pendingSendFiles.length} 个文件，点一下立即发送`}
            onSelectTarget={(targetId) => void handleSendToTarget(targetId)}
            onCancel={() => setPendingSendFiles([])}
          />
        ) : null}

        {statusText ? (
          <div data-testid="android-file-hub-status" style={{ fontSize: 12, color: 'var(--design-success, var(--zterm-settings-success))', background: 'var(--zterm-settings-success-soft)', padding: '6px 10px', borderRadius: 8, wordBreak: 'break-word' }}>
            {statusText}
          </div>
        ) : null}
        {errorText ? (
          <div data-testid="android-file-hub-error" style={{ fontSize: 12, color: 'var(--design-danger, var(--zterm-settings-danger))', background: 'var(--zterm-settings-danger-soft)', padding: '6px 10px', borderRadius: 8, wordBreak: 'break-word' }}>
            {errorText}
          </div>
        ) : null}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '0 2px', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
            <span style={{ fontSize: 12, color: 'var(--design-text-muted, var(--zterm-panel-muted))' }}>
              {showAllItems ? `中转站文件 (${visibleItems.length})` : `给本机的文件 (${visibleItems.length}/${items.length})`}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', maxWidth: '100%' }}>
              <AmbientButton
                type="button"
                variant="option"
                selected={sortField === 'time'}
                data-testid="android-file-hub-sort-time"
                onClick={() => handleSortFieldClick('time')}
                style={{ ...(sortField === 'time' ? selectedChipStyle : null), minHeight: 32, width: 'auto', padding: '0 10px', borderRadius: 999, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                按时间
              </AmbientButton>
              <AmbientButton
                type="button"
                variant="option"
                selected={sortField === 'name'}
                data-testid="android-file-hub-sort-name"
                onClick={() => handleSortFieldClick('name')}
                style={{ ...(sortField === 'name' ? selectedChipStyle : null), minHeight: 32, width: 'auto', padding: '0 10px', borderRadius: 999, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                按名称
              </AmbientButton>
              <AmbientButton
                type="button"
                variant="option"
                data-testid="android-file-hub-sort-dir"
                onClick={() => setSortDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                style={{ minHeight: 32, width: 'auto', padding: '0 10px', borderRadius: 999, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {sortDirection === 'desc' ? '↓ 倒序' : '↑ 正序'}
              </AmbientButton>
              <AmbientButton
                type="button"
                variant="option"
                selected={!showAllItems}
                data-testid="android-file-hub-audience-toggle"
                onClick={() => setShowAllItems((prev) => !prev)}
                style={{ ...(!showAllItems ? selectedChipStyle : null), minHeight: 32, width: 'auto', padding: '0 10px', borderRadius: 999, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {showAllItems ? '只看本机' : '全部'}
              </AmbientButton>
              <AmbientButton
                type="button"
                variant="option"
                selected={editMode}
                data-testid="android-file-hub-edit-btn"
                onClick={() => {
                  setEditMode((prev) => {
                    if (prev) setSelectedIds(new Set());
                    return !prev;
                  });
                }}
                style={{ ...(editMode ? selectedChipStyle : null), minHeight: 30, padding: '0 10px', borderRadius: 999, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {editMode ? '完成' : '编辑'}
              </AmbientButton>
            </div>
          </div>

          {editMode ? (
            <div
              data-testid="android-file-hub-edit-bar"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '6px 10px',
                borderRadius: 10,
                background: 'rgba(239,68,68,0.1)',
                border: '1px solid rgba(239,68,68,0.32)',
              }}
            >
              <AmbientButton
                type="button"
                variant="option"
                data-testid="android-file-hub-select-all"
                onClick={() => {
                  if (allVisibleSelected) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(visibleItems.map((item) => item.itemId)));
                  }
                }}
                style={{ minHeight: 28, padding: '0 10px', borderRadius: 8, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {allVisibleSelected ? '取消全选' : '全选'}
              </AmbientButton>
              <AmbientButton
                type="button"
                variant="option"
                data-testid="android-file-hub-delete-selected"
                disabled={selectedVisibleItems.length === 0 || busyId !== null}
                onClick={() => void handleRemoveItems(selectedVisibleItems)}
                style={{
                  minHeight: 30,
                  padding: '0 12px',
                  borderRadius: 8,
                  fontSize: 12,
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  backgroundColor: selectedVisibleItems.length > 0 ? 'var(--design-danger, var(--zterm-settings-danger))' : 'var(--design-surface, var(--zterm-panel-surface))',
                  borderColor: selectedVisibleItems.length > 0 ? 'var(--design-danger, var(--zterm-settings-danger))' : 'var(--design-outline, var(--zterm-panel-border))',
                  color: selectedVisibleItems.length > 0 ? 'var(--design-on-primary, var(--zterm-settings-accent-text))' : 'var(--design-text-muted, var(--zterm-panel-muted))',
                }}
              >
                {busyId === '__batch__' ? '删除中...' : `删除所选 (${selectedVisibleItems.length})`}
              </AmbientButton>
            </div>
          ) : null}
        </div>

        <div style={{ overflowY: 'auto', overflowX: 'hidden', flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 120, minWidth: 0 }}>
          {visibleItems.length === 0 ? (
            <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center', padding: 20 }}>
              {loading ? '正在读取中转站...' : '暂无文件'}
            </div>
          ) : (
            visibleItems.map((item) => {
              const selected = selectedIds.has(item.itemId);
              const pulledPath = pulledPathsByKey[getPulledPathCacheKey(item.itemId)] ?? null;
              const shortTime = formatFileHubShortTime(item.createdAt);
              const targetLabel = item.targetDevices.length === 0 || item.targetDevices.includes('*') || item.targetDevices.includes('all')
                ? '全部'
                : item.targetDevices.join(',');
              return (
                <div
                  key={item.itemId}
                  data-testid={`file-hub-item-${item.itemId}`}
                  onClick={() => {
                    if (editMode) {
                      toggleSelectItem(item.itemId);
                      return;
                    }
                    if (busyId !== item.itemId) void handlePullAndInvoke(item, 'open');
                  }}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: selected ? 'var(--zterm-settings-danger-soft)' : 'var(--design-surface-raised, var(--zterm-panel-surface))',
                    border: selected ? '1px solid var(--design-danger, var(--zterm-settings-danger))' : '1px solid var(--design-outline, var(--zterm-panel-border))',
                    cursor: busyId === item.itemId ? 'wait' : 'pointer',
                    minWidth: 0,
                    boxSizing: 'border-box',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    {editMode ? (
                      <input
                        type="checkbox"
                        checked={selected}
                        data-testid={`file-hub-select-${item.itemId}`}
                        aria-label={`选择 ${item.fileName}`}
                        onChange={() => toggleSelectItem(item.itemId)}
                        onClick={(e) => e.stopPropagation()}
                        style={{ width: 18, height: 18, flexShrink: 0, cursor: 'pointer' }}
                      />
                    ) : null}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.fileName}
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.68, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {`${formatHubBytes(item.bytes)} · ${item.sourceDevice}${shortTime ? ` · ${shortTime}` : ''} · → ${targetLabel}`}
                      </div>
                    </div>
                  </div>
                  {pulledPath ? (
                    <div
                      data-testid={`file-hub-item-path-${item.itemId}`}
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                        fontSize: 11,
                        padding: '4px 8px',
                        borderRadius: 6,
                        background: 'var(--design-surface, var(--zterm-panel-bg))',
                        border: '1px solid var(--design-outline, var(--zterm-panel-border))',
                        color: 'var(--design-text, var(--zterm-panel-text))',
                        wordBreak: 'break-all',
                        userSelect: 'text',
                      }}
                    >
                      {pulledPath}
                    </div>
                  ) : null}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }}>
                    {(() => {
                      const isMobileLocalClient =
                        isAndroidNativeDownloadSupported()
                        || isAndroidShareIntentSupported()
                        || Boolean(getHarmonyFileBridge());
                      if (editMode) return null;
                      return (
                        <>
                          {isMobileLocalClient ? (
                            <AmbientButton
                              type="button"
                              variant="option"
                              data-testid={`file-hub-pull-local-${item.itemId}`}
                              disabled={busyId === item.itemId}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handlePullAndInvoke(item, 'open');
                              }}
                              style={{ ...neutralActionBtnStyle, padding: '5px 10px', borderRadius: 6, fontSize: 12, minHeight: 30, whiteSpace: 'nowrap' }}
                            >
                              拉到本地
                            </AmbientButton>
                          ) : null}
                          {!isMobileLocalClient && activeTarget?.pastePathText ? (
                            <AmbientButton
                              type="button"
                              variant="option"
                              data-testid={`file-hub-pull-paste-${item.itemId}`}
                              disabled={busyId === item.itemId}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handlePullAndPastePath(item);
                              }}
                              style={{ padding: '5px 9px', borderRadius: 6, fontSize: 12, minHeight: 28, whiteSpace: 'nowrap' }}
                            >
                              拉取并贴入
                            </AmbientButton>
                          ) : null}
                          {!isMobileLocalClient ? (
                            <AmbientButton
                              type="button"
                              variant="option"
                              data-testid={`file-hub-copy-path-${item.itemId}`}
                              disabled={busyId === item.itemId}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handlePullAndCopyPath(item);
                              }}
                              style={{ padding: '5px 9px', borderRadius: 6, fontSize: 12, minHeight: 28, whiteSpace: 'nowrap' }}
                            >
                              {pulledPath ? '复制路径' : '拉取路径'}
                            </AmbientButton>
                          ) : null}
                          <AmbientButton
                            type="button"
                            variant="option"
                            data-testid={`file-hub-share-${item.itemId}`}
                            disabled={busyId === item.itemId}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handlePullAndInvoke(item, 'share');
                            }}
                            style={{ padding: '5px 9px', borderRadius: 6, fontSize: 12, minHeight: 28, whiteSpace: 'nowrap' }}
                          >
                            分享
                          </AmbientButton>
                          {isMobileLocalClient && activeTarget?.pastePathText ? (
                            <AmbientButton
                              type="button"
                              variant="option"
                              data-testid={`file-hub-pull-paste-${item.itemId}`}
                              disabled={busyId === item.itemId}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handlePullAndPastePath(item);
                              }}
                              style={{ padding: '5px 9px', borderRadius: 6, fontSize: 12, minHeight: 28, whiteSpace: 'nowrap' }}
                            >
                              贴到远端
                            </AmbientButton>
                          ) : null}
                        </>
                      );
                    })()}
                    <AmbientButton
                      type="button"
                      variant="option"
                      data-testid={`file-hub-delete-${item.itemId}`}
                      disabled={busyId === item.itemId || busyId === '__batch__'}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveItem(item);
                      }}
                      style={{ padding: '5px 8px', borderRadius: 6, fontSize: 12, minHeight: 28, whiteSpace: 'nowrap' }}
                    >
                      删除
                    </AmbientButton>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
