import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_BEST_ROUTE_CHIP,
  FILE_HUB_BEST_ROUTE_TABLE,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_ROUTE_LABELS,
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  buildFileHubShareRelPath,
  mergeFileHubStorageDeviceOptions,
  parseAccountFileHubConfig,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  resolveFileHubShareDir,
  upsertFileHubManifestItem,
  type AccountFileHubConfig,
  type FileHubItem,
  type FileHubManifest,
  type FileHubRoutePreference,
  type FileHubStorageDeviceOption,
  type FileHubStorageKind,
} from '@zterm/shared';
import { FILE_TRANSFER_WIRE_CHUNK_BYTES } from '@zterm/shared/protocol';
import {
  loadAccountFileHubConfig,
  readLocalFileHubConfig,
  saveAccountFileHubConfig,
} from '../lib/file-hub-config-client';
import { readTraversalRelayAccountState } from '../lib/traversal-relay-client';
import {
  dropItemToUploadFile,
  hasActiveRemoteWindowDropTarget,
  remoteWindowDirectDropChannel,
  type ResolvedSuperHubDropItem,
} from '../lib/harmony-drop-bridge';
import type { Host } from '../lib/types';
import {
  isAndroidShareIntentSupported,
  ShareIntent,
  type SharedInboxItem,
  type SharedIntentPayload,
} from '../plugins/ShareIntentPlugin';
import { StoragePermissionPlugin } from '../plugins/StoragePermissionPlugin';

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
      if (existingId) {
        return existingId;
      }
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
          else if (s?.state === 'error' || s?.state === 'closed') {
            done(false, s.lastError || `连接 ${host.name} 失败`);
          }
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

export interface FileHubDrawerProps {
  open: boolean;
  hosts: readonly Host[];
  transport?: FileHubTransportPort;
  initialSharedPayload?: SharedIntentPayload | null;
  onConsumeInitialShared?: () => void;
  initialDroppedItems?: readonly ResolvedSuperHubDropItem[] | null;
  onConsumeInitialDropped?: () => void;
  onClose: () => void;
}

interface StagedHubFile {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  cachePath?: string;
  browserFile?: File;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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
  if (storageOption?.defaultRootPath?.trim()) {
    return storageOption.defaultRootPath.trim().replace(/\/+$/, '');
  }
  if (host.storageProfile?.defaultRootPath?.trim()) {
    return host.storageProfile.defaultRootPath.trim().replace(/\/+$/, '');
  }
  if (
    config?.defaultStorageRoot?.trim()
    && (!config.defaultStorageDeviceId || matchesHostToStorageDevice(host, {
      deviceId: config.defaultStorageDeviceId,
      displayName: config.defaultStorageDeviceId,
      storageKind: 'nas',
      defaultRootPath: config.defaultStorageRoot,
      shareDirName: config.shareDirName || FILE_HUB_SHARE_DIR_NAME,
      source: 'account-configured',
    }))
  ) {
    return config.defaultStorageRoot.trim().replace(/\/+$/, '');
  }
  if (isT2sHost(host)) return FILE_HUB_T2S_PHYSICAL_ROOT;
  return '~/zterm-hub';
}

function detectSourceDeviceLabel(): string {
  if (typeof window !== 'undefined') {
    const win = window as Window & { ZTermHarmonyDropBridge?: unknown };
    if (win.ZTermHarmonyDropBridge) {
      return 'HarmonyOS';
    }
  }
  if (typeof navigator !== 'undefined' && /OpenHarmony|HarmonyOS/i.test(navigator.userAgent)) {
    return 'HarmonyOS';
  }
  if (isAndroidShareIntentSupported()) {
    return 'Android';
  }
  return 'Web';
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function downloadRemoteBytesViaTransport(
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
        return;
      }
      if (msgType === 'file-download-complete') {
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
        return;
      }
      if (msgType === 'file-download-error') {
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

async function uploadRemoteChunksViaTransport(
  transport: FileHubTransportPort,
  sessionId: string,
  remoteDir: string,
  fileName: string,
  totalBytes: number,
  readSlice: (offset: number, length: number) => Promise<string>,
): Promise<string> {
  const requestId = `hub-ul-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / FILE_TRANSFER_WIRE_CHUNK_BYTES));

  return new Promise<string>((resolvePromise, rejectPromise) => {
    let settled = false;
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsub?.();
      rejectPromise(new Error(`上传文件超时 (${fileName})`));
    }, 60_000);

    const finishOk = (remotePath: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub?.();
      resolvePromise(remotePath);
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
        finishOk(
          typeof payload.filePath === 'string' && payload.filePath.trim()
            ? payload.filePath
            : `${remoteDir}/${fileName}`,
        );
        return;
      }
      if (msgType === 'file-upload-error') {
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
            payload: {
              requestId,
              chunkIndex,
              dataBase64,
            },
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
  initialSharedPayload,
  onConsumeInitialShared,
  initialDroppedItems,
  onConsumeInitialDropped,
  onClose,
}: FileHubDrawerProps) {
  const [hubConfig, setHubConfig] = useState<AccountFileHubConfig>(() => readLocalFileHubConfig());
  const directoryDevices = useMemo(
    () => readTraversalRelayAccountState()?.directory?.devices ?? [],
    [open, hosts],
  );
  const storageOptions = useMemo(
    () => mergeFileHubStorageDeviceOptions(directoryDevices, hubConfig),
    [directoryDevices, hubConfig],
  );
  const preferredConfiguredHost = useMemo(() => {
    if (hubConfig.defaultStorageDeviceId) {
      const configuredOption = storageOptions.find((d) => d.deviceId === hubConfig.defaultStorageDeviceId);
      if (configuredOption) {
        const matched = hosts.find((h) => matchesHostToStorageDevice(h, configuredOption));
        if (matched) return matched;
      }
    }
    for (const option of storageOptions) {
      const matched = hosts.find((h) => matchesHostToStorageDevice(h, option));
      if (matched) return matched;
    }
    return hosts.find((h) => h.isStorageDevice) ?? hosts.find(isT2sHost) ?? hosts[0] ?? null;
  }, [hosts, storageOptions, hubConfig.defaultStorageDeviceId]);

  const [selectedHostId, setSelectedHostId] = useState<string>(() => preferredConfiguredHost?.id ?? '');
  const activeHost = useMemo(
    () => hosts.find((h) => h.id === selectedHostId) ?? preferredConfiguredHost,
    [hosts, selectedHostId, preferredConfiguredHost],
  );
  const activeStorageOption = useMemo(
    () => (activeHost ? storageOptions.find((d) => matchesHostToStorageDevice(activeHost, d)) ?? null : null),
    [activeHost, storageOptions],
  );
  const activeHubRoot = useMemo(
    () => (activeHost ? resolveHubRootForHost(activeHost, activeStorageOption, hubConfig) : hubConfig.defaultStorageRoot ?? ''),
    [activeHost, activeStorageOption, hubConfig],
  );
  const activeShareDirName = activeStorageOption?.shareDirName || hubConfig.shareDirName || FILE_HUB_SHARE_DIR_NAME;

  const [storageEditorOpen, setStorageEditorOpen] = useState(false);
  const [rootDraft, setRootDraft] = useState(() => hubConfig.defaultStorageRoot || FILE_HUB_T2S_PHYSICAL_ROOT);
  const [shareDirDraft, setShareDirDraft] = useState(() => hubConfig.shareDirName || FILE_HUB_SHARE_DIR_NAME);
  const [kindDraft, setKindDraft] = useState<FileHubStorageKind>('nas');
  const [savingStorageConfig, setSavingStorageConfig] = useState(false);

  const [items, setItems] = useState<FileHubItem[]>([]);
  const [stagedFiles, setStagedFiles] = useState<StagedHubFile[]>([]);
  const [routePref, setRoutePref] = useState<FileHubRoutePreference>('auto');
  const [targetsText, setTargetsText] = useState('all');
  const [messageText, setMessageText] = useState('');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const webFileInputRef = useRef<HTMLInputElement | null>(null);
  const lastConsumedShareRef = useRef<SharedIntentPayload | null>(null);
  const lastConsumedDroppedRef = useRef<readonly ResolvedSuperHubDropItem[] | null>(null);

  useEffect(() => {
    if (!selectedHostId && preferredConfiguredHost) {
      setSelectedHostId(preferredConfiguredHost.id);
    }
  }, [preferredConfiguredHost, selectedHostId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void loadAccountFileHubConfig().then((loaded) => {
      if (cancelled) return;
      setHubConfig(loaded);
      if (loaded.defaultStorageRoot) setRootDraft(loaded.defaultStorageRoot);
      if (loaded.shareDirName) setShareDirDraft(loaded.shareDirName);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (activeStorageOption?.defaultRootPath) {
      setRootDraft(activeStorageOption.defaultRootPath);
      setShareDirDraft(activeStorageOption.shareDirName || FILE_HUB_SHARE_DIR_NAME);
      setKindDraft(activeStorageOption.storageKind);
    }
  }, [activeStorageOption]);

  useEffect(() => {
    if (!initialSharedPayload || lastConsumedShareRef.current === initialSharedPayload) return;
    lastConsumedShareRef.current = initialSharedPayload;
    const incoming: StagedHubFile[] = (initialSharedPayload.items ?? []).map((item: SharedInboxItem, idx) => ({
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
    if (incoming.length > 0) {
      setStagedFiles((prev) => {
        const existingPaths = new Set(prev.map((p) => p.cachePath).filter(Boolean));
        const uniqueIncoming = incoming.filter((item) => !item.cachePath || !existingPaths.has(item.cachePath));
        return [...uniqueIncoming, ...prev];
      });
    }
    if (initialSharedPayload.text) {
      setMessageText((prev) => prev || initialSharedPayload.text!.slice(0, 200));
    }
    onConsumeInitialShared?.();
  }, [initialSharedPayload, onConsumeInitialShared]);

  useEffect(() => {
    if (!initialDroppedItems || initialDroppedItems.length === 0) return;
    if (lastConsumedDroppedRef.current === initialDroppedItems) return;
    lastConsumedDroppedRef.current = initialDroppedItems;
    const incoming: StagedHubFile[] = initialDroppedItems.map((entry, idx) => {
      const file = dropItemToUploadFile(entry);
      return {
        id: `drop-${Date.now()}-${idx}`,
        fileName: file.name,
        mimeType: file.type || entry.mimeType,
        bytes: file.size,
        browserFile: file,
      };
    });
    setStagedFiles((prev) => [...incoming, ...prev]);
    const textHint = initialDroppedItems.find((item) => item.kind === 'text')?.text;
    if (textHint) {
      setMessageText((prev) => prev || textHint.slice(0, 200));
    }
    onConsumeInitialDropped?.();
  }, [initialDroppedItems, onConsumeInitialDropped]);

  const refreshList = useCallback(async () => {
    if (!activeHost) {
      setErrorText('请先在连接列表添加至少一台主机（推荐 T2S）。');
      return;
    }
    if (!transport) {
      setErrorText('文件传输通道尚未就绪。');
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const hubRoot = activeHubRoot || resolveHubRootForHost(activeHost, activeStorageOption, hubConfig);
      const sessionId = await transport.prepareHostSession(activeHost);
      try {
        const bytes = await downloadRemoteBytesViaTransport(
          transport,
          sessionId,
          `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
          FILE_HUB_MANIFEST_NAME,
        );
        const parsed = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
        const manifest = pruneExpiredFileHubManifest(parsed);
        setItems([...manifest.items]);
      } catch {
        setItems([]);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeHost, activeHubRoot, activeStorageOption, hubConfig, transport]);

  useEffect(() => {
    if (open && activeHost && transport) {
      void refreshList();
    }
  }, [open, activeHost, transport, refreshList]);

  const handlePickFiles = async () => {
    if (isAndroidShareIntentSupported()) {
      try {
        const res = await ShareIntent.pickAnyFiles();
        if (!res.canceled && res.items.length > 0) {
          const picked: StagedHubFile[] = res.items.map((item, idx) => ({
            id: `pick-${Date.now()}-${idx}`,
            fileName: item.fileName,
            mimeType: item.mimeType,
            bytes: item.bytes,
            cachePath: item.cachePath,
          }));
          setStagedFiles((prev) => [...picked, ...prev]);
        }
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    webFileInputRef.current?.click();
  };

  const handleSendStaged = async () => {
    if (!activeHost || stagedFiles.length === 0) return;
    if (!transport) {
      setErrorText('文件传输通道尚未就绪。');
      return;
    }
    setUploading(true);
    setErrorText(null);
    setStatusText(null);
    const rawTargets = targetsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.toLowerCase() === 'all' || s === '*' ? '*' : s));
    const normalizedTargets = rawTargets.length === 0 || rawTargets.includes('*') ? ['*'] : rawTargets;
    const singleOnline = normalizedTargets.length === 1 && normalizedTargets[0] !== '*';

    const routePlan = FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
      preference: routePref,
      targetScope: singleOnline ? 'single-online' : 'multi-or-offline',
      t2sAvailable: true,
      directPath: /^100\./.test(activeHost.bridgeHost) ? 'tailscale' : 'lan',
    });

    try {
      const hubRoot = activeHubRoot || resolveHubRootForHost(activeHost, activeStorageOption, hubConfig);
      const shareDir = resolveFileHubShareDir(hubRoot, activeShareDirName);
      const sessionId = await transport.prepareHostSession(activeHost);
      let manifest: FileHubManifest | null = null;
      if (routePlan.usesT2sHub) {
        try {
          const bytes = await downloadRemoteBytesViaTransport(
            transport,
            sessionId,
            `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
            FILE_HUB_MANIFEST_NAME,
          );
          manifest = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
        } catch {
          manifest = null;
        }
      }

      const sourceDevice = detectSourceDeviceLabel();
      for (const staged of stagedFiles) {
        const nowMs = Date.now();
        const itemId = `hub-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        const activeExisting = manifest ? pruneExpiredFileHubManifest(manifest, nowMs).items : [];
        const hubRelPath = routePlan.usesT2sHub
          ? buildFileHubShareRelPath(staged.fileName, activeExisting, itemId, activeShareDirName)
          : '';
        const remoteDir = routePlan.usesT2sHub ? shareDir : '~/Downloads/zterm';
        const uploadFileName = routePlan.usesT2sHub ? (hubRelPath.split('/').pop() || staged.fileName) : staged.fileName;

        const readSlice = async (offset: number, length: number): Promise<string> => {
          if (staged.cachePath) {
            const chunk = await ShareIntent.readSharedFileChunk({
              cachePath: staged.cachePath,
              offset,
              length,
            });
            return chunk.dataBase64;
          }
          if (staged.browserFile) {
            const buf = await staged.browserFile.slice(offset, offset + length).arrayBuffer();
            return uint8ToBase64(new Uint8Array(buf));
          }
          return '';
        };

        const uploadedPath = await uploadRemoteChunksViaTransport(
          transport,
          sessionId,
          remoteDir,
          uploadFileName,
          staged.bytes,
          readSlice,
        );

        if (routePlan.usesT2sHub) {
          const newItem: FileHubItem = {
            itemId,
            fileName: staged.fileName,
            bytes: staged.bytes,
            sha256: '',
            sourceDevice,
            targetDevices: normalizedTargets,
            route: routePlan.route,
            storageKind: 't2s-hub',
            storageDeviceId: activeStorageOption?.deviceId || activeHost.relayDeviceId || activeHost.id,
            storageRoot: hubRoot,
            hubRelPath,
            ...(messageText.trim() ? { message: messageText.trim() } : {}),
            createdAt: new Date(nowMs).toISOString(),
            expiresAt: new Date(nowMs + DEFAULT_FILE_HUB_TTL_MS).toISOString(),
          };
          manifest = upsertFileHubManifestItem(manifest, newItem, nowMs);
        } else {
          setStatusText(`已通过 ${routePlan.label} 直传至 ${activeHost.name}:${uploadedPath}`);
        }

        if (staged.cachePath) {
          await ShareIntent.clearSharedFile({ cachePath: staged.cachePath }).catch(() => undefined);
        }
      }

      if (routePlan.usesT2sHub && manifest) {
        const encoded = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
        await uploadRemoteChunksViaTransport(
          transport,
          sessionId,
          hubRoot,
          FILE_HUB_MANIFEST_NAME,
          encoded.length,
          async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
        );
        setItems([...manifest.items]);
        setStatusText(`已通过 ${routePlan.label} 投放 ${stagedFiles.length} 个文件至 ${shareDir}`);
      }

      setStagedFiles([]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const resolveItemRemotePath = (host: Host, item: FileHubItem): string | null => {
    const hubRoot = item.storageRoot || activeHubRoot || resolveHubRootForHost(host, activeStorageOption, hubConfig);
    if (item.hubRelPath) return `${hubRoot}/${item.hubRelPath}`;
    if (item.remotePath) return item.remotePath;
    return null;
  };

  const handleSaveDefaultStorage = async () => {
    if (!activeHost || !rootDraft.trim()) return;
    setSavingStorageConfig(true);
    setErrorText(null);
    setStatusText(null);
    const deviceId = activeStorageOption?.deviceId || activeHost.relayDeviceId || activeHost.daemonHostId || activeHost.id;
    const cleanRoot = rootDraft.trim().replace(/\/+$/, '');
    const cleanShare = shareDirDraft.trim().replace(/^\/+|\/+$/g, '') || FILE_HUB_SHARE_DIR_NAME;
    const entry: FileHubStorageDeviceOption = {
      deviceId,
      ...(activeHost.daemonHostId ? { daemonHostId: activeHost.daemonHostId } : {}),
      displayName: activeStorageOption?.displayName || activeHost.name,
      storageKind: kindDraft,
      defaultRootPath: cleanRoot,
      shareDirName: cleanShare,
      source: 'account-configured',
    };
    const next = parseAccountFileHubConfig({
      ...hubConfig,
      defaultStorageDeviceId: entry.deviceId,
      defaultStorageRoot: entry.defaultRootPath,
      shareDirName: entry.shareDirName,
      registeredStorageDevices: [
        entry,
        ...hubConfig.registeredStorageDevices.filter((d) => d.deviceId !== entry.deviceId),
      ],
    });
    const res = await saveAccountFileHubConfig(next);
    setHubConfig(res.config);
    setSavingStorageConfig(false);
    setStorageEditorOpen(false);
    setStatusText(
      `已设定默认存储：${entry.displayName} (${resolveFileHubShareDir(entry.defaultRootPath, entry.shareDirName)})${res.syncedToRelay ? '，已同步到账号' : ''}`,
    );
  };

  const handlePullItem = async (item: FileHubItem) => {
    if (!activeHost || !transport) return;
    const remotePath = resolveItemRemotePath(activeHost, item);
    if (!remotePath) return;
    setBusyId(item.itemId);
    setErrorText(null);
    setStatusText(null);
    try {
      const sessionId = await transport.prepareHostSession(activeHost);
      const bytes = await downloadRemoteBytesViaTransport(
        transport,
        sessionId,
        remotePath,
        item.fileName,
      );
      if (isAndroidShareIntentSupported()) {
        const saved = await StoragePermissionPlugin.saveToDownloads({
          dataBase64: uint8ToBase64(bytes),
          fileName: item.fileName,
        });
        setStatusText(`已接收并保存到：${saved.path}`);
      } else {
        const blob = new Blob([bytes.buffer as ArrayBuffer]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = item.fileName;
        a.click();
        URL.revokeObjectURL(url);
        setStatusText(`已下载：${item.fileName}`);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handlePushItemToRemote = async (item: FileHubItem) => {
    if (!activeHost || !transport) return;
    const remotePath = resolveItemRemotePath(activeHost, item);
    if (!remotePath) return;
    setBusyId(item.itemId);
    setErrorText(null);
    setStatusText(null);
    try {
      const sessionId = await transport.prepareHostSession(activeHost);
      const bytes = await downloadRemoteBytesViaTransport(
        transport,
        sessionId,
        remotePath,
        item.fileName,
      );
      const lower = item.fileName.toLowerCase();
      const isImage = /\.(png|jpe?g|gif|webp|bmp|heic|svg)$/.test(lower);
      const mimeType = isImage ? 'image/png' : 'application/octet-stream';
      const file = new File([bytes.buffer as ArrayBuffer], item.fileName, { type: mimeType });
      const previewUrl = isImage && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : undefined;
      remoteWindowDirectDropChannel.publish([{
        id: `hub-pull-${item.itemId}`,
        kind: isImage ? 'image' : 'file',
        label: item.fileName,
        file,
        previewUrl,
        mimeType,
        size: file.size,
      }]);
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveItem = async (item: FileHubItem) => {
    if (!activeHost || !transport) return;
    setBusyId(item.itemId);
    setErrorText(null);
    try {
      const hubRoot = item.storageRoot || activeHubRoot || resolveHubRootForHost(activeHost, activeStorageOption, hubConfig);
      const sessionId = await transport.prepareHostSession(activeHost);
      const bytes = await downloadRemoteBytesViaTransport(
        transport,
        sessionId,
        `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
        FILE_HUB_MANIFEST_NAME,
      );
      const manifest = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
      const updated = removeFileHubManifestItem(manifest, item.itemId);
      const encoded = new TextEncoder().encode(`${JSON.stringify(updated, null, 2)}\n`);
      await uploadRemoteChunksViaTransport(
        transport,
        sessionId,
        hubRoot,
        FILE_HUB_MANIFEST_NAME,
        encoded.length,
        async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
      );
      setItems([...updated.items]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  if (!open) return null;

  const canSendToActiveRemote = hasActiveRemoteWindowDropTarget();

  return (
    <div
      data-testid="android-file-hub-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="文件中转站"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 950,
        background: 'rgba(6, 10, 18, 0.78)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
      }}
    >
      <div
        style={{
          background: 'var(--zterm-panel-surface, #111827)',
          color: 'var(--zterm-panel-text, #f8fafc)',
          borderTopLeftRadius: 16,
          borderTopRightRadius: 16,
          borderTop: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.14))',
          padding: 16,
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>跨端文件中转站 (File Hub)</div>
            <div style={{ fontSize: 12, opacity: 0.72 }}>
              共享目录：{activeHost ? resolveFileHubShareDir(activeHubRoot, activeShareDirName) : '未选择存储设备'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              data-testid="android-file-hub-storage-toggle"
              onClick={() => setStorageEditorOpen((v) => !v)}
              style={{ padding: '6px 10px', borderRadius: 8 }}
            >
              存储配置
            </button>
            <button type="button" onClick={() => void refreshList()} disabled={loading} style={{ padding: '6px 10px', borderRadius: 8 }}>
              刷新
            </button>
            <button type="button" onClick={onClose} style={{ padding: '6px 10px', borderRadius: 8 }}>
              关闭
            </button>
          </div>
        </div>

        {storageEditorOpen ? (
          <div
            data-testid="android-file-hub-storage-config"
            style={{
              padding: 10,
              borderRadius: 10,
              background: 'rgba(255,255,255,0.05)',
              border: '1px solid rgba(255,255,255,0.12)',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 8,
            }}
          >
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4, gridColumn: 'span 2' }}>
              默认存储根路径
              <input
                type="text"
                data-testid="android-file-hub-storage-root-input"
                value={rootDraft}
                onChange={(e) => setRootDraft(e.target.value)}
                placeholder="/tmp/zfsv3/nvme11/.../zterm-hub"
                style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              共享子目录 (share)
              <input
                type="text"
                data-testid="android-file-hub-share-dir-input"
                value={shareDirDraft}
                onChange={(e) => setShareDirDraft(e.target.value)}
                placeholder="share"
                style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
              />
            </label>
            <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              设备类型
              <select
                value={kindDraft}
                onChange={(e) => setKindDraft(e.target.value as FileHubStorageKind)}
                style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
              >
                <option value="nas">NAS 存储设备 (MAAS/NAS)</option>
                <option value="server">服务器存储</option>
                <option value="custom">自定义共享节点</option>
              </select>
            </label>
            <button
              type="button"
              data-testid="android-file-hub-storage-save"
              onClick={() => void handleSaveDefaultStorage()}
              disabled={savingStorageConfig || !activeHost}
              style={{ gridColumn: 'span 2', padding: '8px 10px', borderRadius: 8, background: '#16a34a', color: '#fff', border: 'none', fontWeight: 600 }}
            >
              {savingStorageConfig ? '保存中...' : '标注当前主机为存储设备并设为默认'}
            </button>
          </div>
        ) : null}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            存储设备 / 网关
            <select
              data-testid="android-file-hub-host-select"
              value={activeHost?.id ?? ''}
              onChange={(e) => setSelectedHostId(e.target.value)}
              style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
            >
              {hosts.map((h) => {
                const storageOpt = storageOptions.find((d) => matchesHostToStorageDevice(h, d));
                const badge = storageOpt
                  ? `[存储设备 · ${storageOpt.storageKind.toUpperCase()}]`
                  : h.isStorageDevice
                    ? '[存储设备]'
                    : '';
                return (
                  <option key={h.id} value={h.id}>
                    {badge ? `${badge} ` : ''}{h.name} ({h.bridgeHost})
                  </option>
                );
              })}
            </select>
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            链路策略
            <select
              value={routePref}
              onChange={(e) => setRoutePref(e.target.value as FileHubRoutePreference)}
              style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
            >
              <option value="auto">自动最佳链路</option>
              <option value="hub">共享存储 (Hub share)</option>
              <option value="direct">直传远端</option>
              <option value="t2s">T2S 中转站</option>
            </select>
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            目标设备
            <input
              type="text"
              value={targetsText}
              onChange={(e) => setTargetsText(e.target.value)}
              placeholder="all / MacStudio"
              style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
            />
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            附言（可选）
            <input
              type="text"
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="例如：微信分享的文件"
              style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
            />
          </label>
        </div>

        <input
          ref={webFileInputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) {
              setStagedFiles((prev) => [
                ...files.map((f, idx) => ({
                  id: `web-${Date.now()}-${idx}`,
                  fileName: f.name,
                  mimeType: f.type || 'application/octet-stream',
                  bytes: f.size,
                  browserFile: f,
                })),
                ...prev,
              ]);
            }
            e.target.value = '';
          }}
        />

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={() => void handlePickFiles()}
            disabled={uploading}
            style={{ flex: 1, padding: '10px 12px', borderRadius: 10, fontWeight: 600 }}
          >
            选择本地文件
          </button>
          {stagedFiles.length > 0 && (
            <button
              type="button"
              onClick={() => void handleSendStaged()}
              disabled={uploading || !activeHost}
              style={{ flex: 1, padding: '10px 12px', borderRadius: 10, fontWeight: 700, background: '#2563eb', color: '#fff', border: 'none' }}
            >
              {uploading ? '投放中...' : `一键投放到中转站 (${stagedFiles.length})`}
            </button>
          )}
        </div>

        {stagedFiles.length > 0 && (
          <div style={{ padding: 10, borderRadius: 10, background: 'rgba(59,130,246,0.14)', border: '1px solid rgba(59,130,246,0.35)', fontSize: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>待投放文件：</div>
            {stagedFiles.map((f) => (
              <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.fileName} ({formatBytes(f.bytes)})
                </span>
                <button
                  type="button"
                  onClick={() => setStagedFiles((prev) => prev.filter((x) => x.id !== f.id))}
                  style={{ fontSize: 11, padding: '2px 6px' }}
                >
                  移除
                </button>
              </div>
            ))}
          </div>
        )}

        {statusText && (
          <div style={{ fontSize: 12, color: '#86efac', background: 'rgba(34,197,94,0.12)', padding: '6px 10px', borderRadius: 8 }}>
            {statusText}
          </div>
        )}
        {errorText && (
          <div style={{ fontSize: 12, color: '#fca5a5', background: 'rgba(239,68,68,0.12)', padding: '6px 10px', borderRadius: 8 }}>
            {errorText}
          </div>
        )}

        <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 120 }}>
          {items.length === 0 ? (
            <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center', padding: 20 }}>
              {loading ? '正在读取中转站清单...' : '中转站暂无待取文件'}
            </div>
          ) : (
            items.map((item) => (
              <div
                key={item.itemId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid rgba(255,255,255,0.1)',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.fileName}
                  </div>
                  <div style={{ fontSize: 11, opacity: 0.72 }}>
                    {formatBytes(item.bytes)} · {item.sourceDevice} · {FILE_HUB_ROUTE_LABELS[item.route] ?? item.route}
                    {item.message ? ` · "${item.message}"` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  {canSendToActiveRemote ? (
                    <button
                      type="button"
                      onClick={() => void handlePushItemToRemote(item)}
                      disabled={busyId === item.itemId}
                      style={{ padding: '6px 10px', borderRadius: 8 }}
                    >
                      {busyId === item.itemId ? '...' : '发到当前远端'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handlePullItem(item)}
                    disabled={busyId === item.itemId}
                    style={{ padding: '6px 10px', borderRadius: 8 }}
                  >
                    {busyId === item.itemId ? '...' : '接收'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemoveItem(item)}
                    disabled={busyId === item.itemId}
                    style={{ padding: '6px 8px', borderRadius: 8 }}
                  >
                    删
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
