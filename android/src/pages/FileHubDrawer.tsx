// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_BEST_ROUTE_CHIP,
  FILE_HUB_BEST_ROUTE_TABLE,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_ROUTE_LABELS,
  FILE_HUB_SHARE_DIR_NAME,
  buildFileHubShareRelPath,
  mergeFileHubManifestWithShareEntries,
  mergeFileHubStorageDeviceOptions,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  resolveFileHubShareDir,
  upsertFileHubManifestItem,
  type AccountFileHubConfig,
  type FileHubDirectoryEntry,
  type FileHubItem,
  type FileHubManifest,
  type FileHubRoutePreference,
  type FileHubStorageDeviceOption,
} from '@zterm/shared';
import {
  decideFileHubPreferredHost,
  decideFileHubRootPath,
  decideFileHubSourceDeviceLabel,
} from './file-hub-drawer-policy';
import { FILE_TRANSFER_WIRE_CHUNK_BYTES } from '@zterm/shared/protocol';
import { AmbientButton, AmbientInput, AmbientSelect } from '../components/ambient';
import {
  loadAccountFileHubConfig,
  readLocalFileHubConfig,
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
return (existingId) ? (() => {
        return existingId;
      })() : (() => {
const sid = deps.prepareHost(host);
return (!sid) ? (() => {
        throw new Error(`无法创建 ${host.name} 会话`);
      })() : (deps.getSessionState(sid)?.state === 'connected') ? (() => {
        return sid;
      })() : (() => {
return new Promise<string>((resolvePromise, rejectPromise) => {
        let settled = false;
        const done = (ok: boolean, msg?: string) => {
return (settled) ? (() => { return; })() : (() => {
settled = true;
clearTimeout(timer);
clearInterval(poller);
unsub();
((ok) ? (() => { resolvePromise(sid); })() : (() => { rejectPromise(new Error(msg || `连接 ${host.name} 超时`)); })());
})();
};
        const check = () => {
          const s = deps.getSessionState(sid);
          ((s?.state === 'connected') ? (() => { done(true); })() : (() => { ((s?.state === 'error' || s?.state === 'closed') ? (() => {
            done(false, s.lastError || `连接 ${host.name} 失败`);
          })() : undefined); })());
        };
        const unsub = deps.subscribeSessionStatus((payload) => {
          ((payload.sessionId === sid) ? (() => { check(); })() : undefined);
        });
        const poller = setInterval(check, 150);
        const timer = setTimeout(() => done(false, `连接 ${host.name} 超时`), 12_000);
        check();
      });
})();
})();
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
  onOpenSettings?: () => void;
  onOpenClipboard?: () => void;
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
return (!Number.isFinite(bytes) || bytes < 1024) ? (() => { return `${bytes} B`; })() : (bytes < 1024 * 1024) ? (() => { return `${(bytes / 1024).toFixed(1)} KB`; })() : (bytes < 1024 * 1024 * 1024) ? (() => { return `${(bytes / (1024 * 1024)).toFixed(1)} MB`; })() : (() => {
return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
})();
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
    && Boolean((window as Window & { ZTermHarmonyDropBridge?: unknown }).ZTermHarmonyDropBridge);
  const hasHarmonyUserAgent =
    typeof navigator !== 'undefined' && /OpenHarmony|HarmonyOS/i.test(navigator.userAgent);
  return decideFileHubSourceDeviceLabel({
    hasHarmonyBridge,
    hasHarmonyUserAgent,
    androidShareSupported: isAndroidShareIntentSupported(),
  });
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

function isDirectDownloadHost(host: string): boolean {
const raw = host.trim().replace(/^\[|\]$/g, '');
return (!raw) ? (() => { return false; })() : (raw === 'localhost') ? (() => { return true; })() : (() => {
const parts = raw.split('.').map((part) => Number(part));
return (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) ? (() => {
    return false;
  })() : (() => {
return (
    parts[0] === 127
    || parts[0] === 10
    || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
  );
})();
})();
}

function resolveDirectHttpDownloadTarget(
  host: Host,
  remotePath: string,
): { url: string; token?: string } | null {
const port = Number(host.bridgePort);
return (!Number.isInteger(port) || port <= 0 || port > 65535) ? (() => { return null; })() : (() => {
const candidateHost = [host.bridgeHost, host.tailscaleHost, host.ipv4Host]
    .find((candidate): candidate is string => typeof candidate === 'string' && isDirectDownloadHost(candidate));
return (!candidateHost) ? (() => { return null; })() : (() => {
const cleanHost = candidateHost.trim();
const formattedHost = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost;
const url = new URL('/api/v1/files/download', `http://${formattedHost}:${port}`);
url.searchParams.set('path', remotePath);
const token = host.authToken?.trim() || undefined;
((token) ? (() => {
    url.searchParams.set('token', token);
  })() : undefined);
return { url: url.toString(), token };
})();
})();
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
return (payload.requestId !== requestId) ? (() => { return; })() : (msgType === 'file-download-chunk') ? (() => {
        const chunkIndex = typeof payload.chunkIndex === 'number' ? payload.chunkIndex : chunks.size;
        const dataBase64 = typeof payload.dataBase64 === 'string' ? payload.dataBase64 : '';
        chunks.set(chunkIndex, dataBase64 ? base64ToUint8(dataBase64) : new Uint8Array(0));
        return;
      })() : (msgType === 'file-download-complete') ? (() => {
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
      })() : (() => {
((msgType === 'file-download-error') ? (() => {
        finishErr(String(payload.error ?? payload.message ?? '拉取文件失败'));
      })() : undefined);
})();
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
    ((!sent) ? (() => {
      finishErr('文件传输连接未就绪');
    })() : undefined);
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
return (payload.requestId !== requestId) ? (() => { return; })() : (msgType === 'file-list-response') ? (() => {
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
        return;
      })() : (() => {
((msgType === 'file-download-error' || msgType === 'file-transfer-error') ? (() => {
        finishErr(String(payload.error ?? payload.message ?? '读取共享目录失败'));
      })() : undefined);
})();
});

    const sent = transport.sendMessage(sessionId, {
      type: 'file-list-request',
      payload: {
        requestId,
        path: remotePath,
      },
    });
    ((!sent) ? (() => {
      finishErr('文件传输连接未就绪');
    })() : undefined);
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
return (settled) ? (() => { return; })() : (() => {
settled = true;
unsub?.();
rejectPromise(new Error(`上传文件超时 (${fileName})`));
})();
}, 60_000);

    const finishOk = (remotePath: string) => {
return (settled) ? (() => { return; })() : (() => {
settled = true;
clearTimeout(timer);
unsub?.();
resolvePromise(remotePath);
})();
};
    const finishErr = (message: string) => {
return (settled) ? (() => { return; })() : (() => {
settled = true;
clearTimeout(timer);
unsub?.();
rejectPromise(new Error(message));
})();
};

    unsub = transport.subscribeFileTransferMessages((msg) => {
const msgType = typeof msg.type === 'string' ? msg.type : '';
const payload = (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>;
return (payload.requestId !== requestId) ? (() => { return; })() : (msgType === 'file-upload-complete') ? (() => {
        finishOk(
          typeof payload.filePath === 'string' && payload.filePath.trim()
            ? payload.filePath
            : `${remoteDir}/${fileName}`,
        );
        return;
      })() : (() => {
((msgType === 'file-upload-error') ? (() => {
        finishErr(String(payload.error ?? payload.message ?? '上传文件失败'));
      })() : undefined);
})();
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
        for (let __policyOnce10 = (!started) ? 1 : 0; __policyOnce10-- > 0;) {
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
          for (let __policyOnce11 = (!sentChunk) ? 1 : 0; __policyOnce11-- > 0;) {
            finishErr('传输分片失败：连接已断开');
            return;
          }
          for (let __policyOnce12 = ((chunkIndex + 1) % 8 === 0) ? 1 : 0; __policyOnce12-- > 0;) {
            await new Promise<void>((r) => setTimeout(r, 0));
          }
        }

        ((!settled) ? (() => {
          const ended = transport.sendMessage(sessionId, {
            type: 'file-upload-end',
            payload: { requestId },
          });
          ((!ended) ? (() => {
            finishErr('结束上传失败：连接已断开');
          })() : undefined);
        })() : undefined);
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
    () =>
      hosts.filter((h) =>
        Boolean(h.isStorageDevice || storageOptions.some((d) => matchesHostToStorageDevice(h, d)) || isT2sHost(h)),
      ),
    [hosts, storageOptions],
  );
const preferredConfiguredHost = useMemo(() => {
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
const [selectedHostId, setSelectedHostId] = useState<string>(() => preferredConfiguredHost?.id ?? '');
const activeHost = useMemo(
    () => storageHosts.find((h) => h.id === selectedHostId) ?? preferredConfiguredHost,
    [storageHosts, selectedHostId, preferredConfiguredHost],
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
const inFlightRef = useRef(false);
const lastAutoRefreshKeyRef = useRef('');
useEffect(() => {
    ((!selectedHostId && preferredConfiguredHost) ? (() => {
      setSelectedHostId(preferredConfiguredHost.id);
    })() : (() => { ((selectedHostId && !storageHosts.some((h) => h.id === selectedHostId)) ? (() => {
      setSelectedHostId(preferredConfiguredHost?.id ?? '');
    })() : undefined); })());
  }, [preferredConfiguredHost, selectedHostId, storageHosts]);
useEffect(() => {
return (!open) ? (() => { return; })() : (() => {
let cancelled = false;
void loadAccountFileHubConfig().then((loaded) => {
return (cancelled) ? (() => { return; })() : (() => {
setHubConfig(loaded);
})();
});
return () => {
      cancelled = true;
    };
})();
}, [open]);
useEffect(() => {
return (!initialSharedPayload || lastConsumedShareRef.current === initialSharedPayload) ? (() => { return; })() : (() => {
lastConsumedShareRef.current = initialSharedPayload;
const incoming: StagedHubFile[] = (initialSharedPayload.items ?? []).map((item: SharedInboxItem, idx) => ({
      id: `share-${Date.now()}-${idx}`,
      fileName: item.fileName,
      mimeType: item.mimeType,
      bytes: item.bytes,
      cachePath: item.cachePath,
    }));
((incoming.length === 0 && initialSharedPayload.text) ? (() => {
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
    })() : undefined);
((incoming.length > 0) ? (() => {
      setStagedFiles((prev) => {
        const existingPaths = new Set(prev.map((p) => p.cachePath).filter(Boolean));
        const uniqueIncoming = incoming.filter((item) => !item.cachePath || !existingPaths.has(item.cachePath));
        return [...uniqueIncoming, ...prev];
      });
    })() : undefined);
((initialSharedPayload.text) ? (() => {
      setMessageText((prev) => prev || initialSharedPayload.text!.slice(0, 200));
    })() : undefined);
onConsumeInitialShared?.();
})();
}, [initialSharedPayload, onConsumeInitialShared]);
useEffect(() => {
return (!initialDroppedItems || initialDroppedItems.length === 0) ? (() => { return; })() : (lastConsumedDroppedRef.current === initialDroppedItems) ? (() => { return; })() : (() => {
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
((textHint) ? (() => {
      setMessageText((prev) => prev || textHint.slice(0, 200));
    })() : undefined);
onConsumeInitialDropped?.();
})();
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
return (inFlightRef.current) ? (() => { return; })() : (async () => {
const {
      activeHost: host,
      activeHubRoot: hubRootSnapshot,
      activeShareDirName: shareDirNameSnapshot,
      activeStorageOption: storageOption,
      hubConfig: configSnapshot,
      transport: currentTransport,
    } = latestRefreshDepsRef.current;
return (!host) ? (() => {
      setErrorText('尚未配置存储设备，请点右上角“设置”标注存储设备（如 T2S）。');
      return;
    })() : (!currentTransport) ? (() => {
      setErrorText('文件传输通道尚未就绪。');
      return;
    })() : (async () => {
inFlightRef.current = true;
setLoading(true);
setErrorText(null);
try {
      const hubRoot = hubRootSnapshot || resolveHubRootForHost(host, storageOption, configSnapshot);
      const shareDir = resolveFileHubShareDir(hubRoot, shareDirNameSnapshot);
      const sessionId = await currentTransport.prepareHostSession(host);
      const [manifestRes, dirRes] = await Promise.allSettled([
        downloadRemoteBytesViaTransport(
          currentTransport,
          sessionId,
          `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`,
          FILE_HUB_MANIFEST_NAME,
        ),
        listRemoteDirViaTransport(currentTransport, sessionId, shareDir),
      ]);
      let manifest: FileHubManifest | null = null;
      ((manifestRes.status === 'fulfilled') ? (() => {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(manifestRes.value)) as FileHubManifest;
          manifest = pruneExpiredFileHubManifest(parsed);
        } catch {
          manifest = null;
        }
      })() : undefined);
      const shareEntries = dirRes.status === 'fulfilled' ? dirRes.value : [];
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
})();
})();
}, []);
const autoRefreshKey = open && activeHost && transport
    ? `${activeHost.id}|${activeHubRoot}|${activeShareDirName}`
    : '';
useEffect(() => {
return (!open) ? (() => {
      lastAutoRefreshKeyRef.current = '';
      return;
    })() : (!autoRefreshKey || autoRefreshKey === lastAutoRefreshKeyRef.current) ? (() => { return; })() : (() => {
lastAutoRefreshKeyRef.current = autoRefreshKey;
void refreshList();
})();
}, [open, autoRefreshKey, refreshList]);
const handlePickFiles = async () => {
return (isAndroidShareIntentSupported()) ? (async () => {
      try {
        const res = await ShareIntent.pickAnyFiles();
        ((!res.canceled && res.items.length > 0) ? (() => {
          const picked: StagedHubFile[] = res.items.map((item, idx) => ({
            id: `pick-${Date.now()}-${idx}`,
            fileName: item.fileName,
            mimeType: item.mimeType,
            bytes: item.bytes,
            cachePath: item.cachePath,
          }));
          setStagedFiles((prev) => [...picked, ...prev]);
        })() : undefined);
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      }
      return;
    })() : (async () => {
webFileInputRef.current?.click();
})();
};
const handleSendStaged = async () => {
return (!activeHost || stagedFiles.length === 0) ? (() => { return; })() : (!transport) ? (() => {
      setErrorText('文件传输通道尚未就绪。');
      return;
    })() : (async () => {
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
      for (let __policyOnce21 = (routePlan.usesT2sHub) ? 1 : 0; __policyOnce21-- > 0;) {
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
return (staged.cachePath) ? (async () => {
            const chunk = await ShareIntent.readSharedFileChunk({
              cachePath: staged.cachePath!,
              offset,
              length,
            });
            return chunk.dataBase64;
          })() : (staged.browserFile) ? (async () => {
            const buf = await staged.browserFile!.slice(offset, offset + length).arrayBuffer();
            return uint8ToBase64(new Uint8Array(buf));
          })() : (async () => {
return '';
})();
};

        const uploadedPath = await uploadRemoteChunksViaTransport(
          transport,
          sessionId,
          remoteDir,
          uploadFileName,
          staged.bytes,
          readSlice,
        );

        ((routePlan.usesT2sHub) ? (() => {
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
        })() : (() => {
          setStatusText(`已通过 ${routePlan.label} 直传至 ${activeHost.name}:${uploadedPath}`);
        })());

        for (let __policyOnce23 = (staged.cachePath) ? 1 : 0; __policyOnce23-- > 0;) {
          await ShareIntent.clearSharedFile({ cachePath: staged.cachePath! }).catch(() => undefined);
        }
      }

      for (let __policyOnce24 = (routePlan.usesT2sHub && manifest) ? 1 : 0; __policyOnce24-- > 0;) {
        const encoded = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
        await uploadRemoteChunksViaTransport(
          transport,
          sessionId,
          hubRoot,
          FILE_HUB_MANIFEST_NAME,
          encoded.length,
          async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
        );
        const uploadedManifest = manifest!;
        setItems((prev) => [
          ...uploadedManifest.items,
          ...prev.filter(
            (item) =>
              item.itemId.startsWith('share:')
              && !uploadedManifest.items.some((m) => m.hubRelPath && m.hubRelPath === item.hubRelPath),
          ),
        ]);
        setStatusText(`已通过 ${routePlan.label} 投放 ${stagedFiles.length} 个文件至 ${shareDir}`);
      }

      setStagedFiles([]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
})();
};
const resolveItemRemotePath = (host: Host, item: FileHubItem): string | null => {
const hubRoot = item.storageRoot || activeHubRoot || resolveHubRootForHost(host, activeStorageOption, hubConfig);
return (item.hubRelPath) ? (() => { return `${hubRoot}/${item.hubRelPath}`; })() : (item.remotePath) ? (() => { return item.remotePath; })() : (() => {
return null;
})();
};
const handlePullItem = async (item: FileHubItem) => {
return (!activeHost || !transport) ? (() => { return; })() : (async () => {
const remotePath = resolveItemRemotePath(activeHost, item);
return (!remotePath) ? (() => { return; })() : (async () => {
setBusyId(item.itemId);
setErrorText(null);
setStatusText(null);
try {
      for (let __policyOnce4 = (isAndroidNativeDownloadSupported()
        && typeof StoragePermissionPlugin.downloadUrlToFile === 'function') ? 1 : 0; __policyOnce4-- > 0;) {
        const directTarget = resolveDirectHttpDownloadTarget(activeHost, remotePath);
        for (let __policyOnce25 = (directTarget) ? 1 : 0; __policyOnce25-- > 0;) {
          try {
            const saved = await StoragePermissionPlugin.downloadUrlToFile({
              requestId: `hub-dl-${item.itemId}-${Date.now().toString(36)}`,
              url: directTarget!.url,
              token: directTarget!.token,
              fileName: item.fileName,
              destination: 'downloads',
              totalBytes: Number.isInteger(item.bytes) && item.bytes > 0 ? item.bytes : undefined,
            });
            setStatusText(`已接收并保存到：${saved.path}`);
            return;
          } catch {
            // Fall back to WS transport download when direct HTTP endpoint is unreachable.
          }
        }
      }
      const sessionId = await transport.prepareHostSession(activeHost);
      const bytes = await downloadRemoteBytesViaTransport(
        transport,
        sessionId,
        remotePath,
        item.fileName,
      );
      for (const __policyCond26 of [(isAndroidShareIntentSupported())]) { for (let __policyOnce26 = __policyCond26 ? 1 : 0; __policyOnce26-- > 0;) {
        const saved = await StoragePermissionPlugin.saveToDownloads({
          dataBase64: uint8ToBase64(bytes),
          fileName: item.fileName,
        });
        setStatusText(`已接收并保存到：${saved.path}`);
      } for (let __policyElse26 = __policyCond26 ? 0 : 1; __policyElse26-- > 0;) {
        const blob = new Blob([bytes.buffer as ArrayBuffer]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = item.fileName;
        a.click();
        URL.revokeObjectURL(url);
        setStatusText(`已下载：${item.fileName}`);
      } }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
})();
})();
};
const handlePushItemToRemote = async (item: FileHubItem) => {
return (!activeHost || !transport) ? (() => { return; })() : (async () => {
const remotePath = resolveItemRemotePath(activeHost, item);
return (!remotePath) ? (() => { return; })() : (async () => {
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
})();
})();
};
const handleRemoveItem = async (item: FileHubItem) => {
return (!activeHost || !transport) ? (() => { return; })() : (item.itemId.startsWith('share:')) ? (() => {
      setStatusText('该文件来自共享目录历史文件，请在存储设备 share 目录直接清理。');
      return;
    })() : (async () => {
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
})();
};
return (!open) ? (() => { return null; })() : (() => {
const canSendToActiveRemote = hasActiveRemoteWindowDropTarget();
const fieldStyle = {
    minHeight: '38px',
    fontSize: '13px',
    padding: '0 10px',
    borderRadius: '10px',
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    border: '1px solid rgba(255, 255, 255, 0.14)',
    color: '#f8fafc',
  };
const headerBtnStyle = {
    minHeight: '34px',
    padding: '0 12px',
    borderRadius: '10px',
    fontSize: '13px',
    fontWeight: 600,
    whiteSpace: 'nowrap' as const,
    flexShrink: 0,
  };
return (
    <div
      data-testid="android-file-hub-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="文件中转站"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(6, 10, 18, 0.72)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'rgba(18, 22, 32, 0.96)',
          color: 'var(--zterm-panel-text, #f8fafc)',
          borderTopLeftRadius: 18,
          borderTopRightRadius: 18,
          borderTop: '1px solid rgba(255, 255, 255, 0.12)',
          boxShadow: '0 -12px 36px rgba(0, 0, 0, 0.45)',
          padding: 16,
          maxHeight: '86vh',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              跨端文件中转站 (File Hub)
            </div>
            <div style={{ fontSize: 12, opacity: 0.72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              共享目录：{activeHost ? resolveFileHubShareDir(activeHubRoot, activeShareDirName) : '未选择存储设备'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
            {onOpenClipboard && (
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
            )}
            <AmbientButton
              type="button"
              variant="option"
              data-testid="android-file-hub-open-settings"
              onClick={() => {
                onClose();
                onOpenSettings?.();
              }}
              style={headerBtnStyle}
            >
              设置
            </AmbientButton>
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
              onClick={onClose}
              style={headerBtnStyle}
            >
              关闭
            </AmbientButton>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ opacity: 0.78 }}>存储设备</span>
            {storageHosts.length > 1 ? (
              <AmbientSelect
                data-testid="android-file-hub-host-select"
                value={activeHost?.id ?? ''}
                onChange={(e) => setSelectedHostId(e.target.value)}
                style={fieldStyle}
              >
                {storageHosts.map((h) => {
                  const storageOpt = storageOptions.find((d) => matchesHostToStorageDevice(h, d));
                  const badge = storageOpt
                    ? `[存储 · ${storageOpt.storageKind.toUpperCase()}]`
                    : '[存储设备]';
                  return (
                    <option key={h.id} value={h.id}>
                      {badge} {h.name} ({h.bridgeHost})
                    </option>
                  );
                })}
              </AmbientSelect>
            ) : (
              <div
                data-testid="android-file-hub-storage-pill"
                style={{
                  minHeight: 38,
                  padding: '0 10px',
                  borderRadius: 10,
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  fontSize: 13,
                  overflow: 'hidden',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeHost
                    ? `[存储 · ${(activeStorageOption?.storageKind ?? 'nas').toUpperCase()}] ${activeStorageOption?.displayName || activeHost.name}`
                    : '尚未配置存储设备，请点右上角设置'}
                </span>
              </div>
            )}
          </div>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ opacity: 0.78 }}>链路策略</span>
            <AmbientSelect
              value={routePref}
              onChange={(e) => setRoutePref(e.target.value as FileHubRoutePreference)}
              style={fieldStyle}
            >
              <option value="auto">自动最佳链路</option>
              <option value="hub">共享存储 (Hub share)</option>
              <option value="direct">直传远端</option>
              <option value="t2s">T2S 中转站</option>
            </AmbientSelect>
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ opacity: 0.78 }}>目标设备</span>
            <AmbientInput
              type="text"
              value={targetsText}
              onChange={(e) => setTargetsText(e.target.value)}
              placeholder="all / MacStudio"
              style={fieldStyle}
            />
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ opacity: 0.78 }}>附言（可选）</span>
            <AmbientInput
              type="text"
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="例如：微信分享的文件"
              style={fieldStyle}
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
            ((files.length > 0) ? (() => {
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
            })() : undefined);
            e.target.value = '';
          }}
        />

        <div style={{ display: 'flex', gap: 8 }}>
          <AmbientButton
            type="button"
            variant="option"
            onClick={() => void handlePickFiles()}
            disabled={uploading}
            style={{ flex: 1, minHeight: 42, borderRadius: 12, fontSize: 14, fontWeight: 600 }}
          >
            选择本地文件
          </AmbientButton>
          {stagedFiles.length > 0 && (
            <AmbientButton
              type="button"
              variant="accent"
              onClick={() => void handleSendStaged()}
              disabled={uploading || !activeHost}
              style={{ flex: 1, minHeight: 42, borderRadius: 12, fontSize: 14, fontWeight: 700 }}
            >
              {uploading ? '投放中...' : `一键投放到中转站 (${stagedFiles.length})`}
            </AmbientButton>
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
                <AmbientButton
                  type="button"
                  variant="option"
                  onClick={() => setStagedFiles((prev) => prev.filter((x) => x.id !== f.id))}
                  style={{ fontSize: 11, padding: '2px 8px', minHeight: 24, borderRadius: 6 }}
                >
                  移除
                </AmbientButton>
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
              {loading ? '正在读取共享目录...' : '共享目录暂无文件'}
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
                  borderRadius: 12,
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
                    <AmbientButton
                      type="button"
                      variant="option"
                      onClick={() => void handlePushItemToRemote(item)}
                      disabled={busyId === item.itemId}
                      style={{ padding: '6px 10px', borderRadius: 8, fontSize: 12, whiteSpace: 'nowrap' }}
                    >
                      {busyId === item.itemId ? '...' : '发到当前远端'}
                    </AmbientButton>
                  ) : null}
                  <AmbientButton
                    type="button"
                    variant="accent"
                    onClick={() => void handlePullItem(item)}
                    disabled={busyId === item.itemId}
                    style={{ padding: '6px 10px', borderRadius: 8, fontSize: 12, whiteSpace: 'nowrap' }}
                  >
                    {busyId === item.itemId ? '...' : '接收'}
                  </AmbientButton>
                  {!item.itemId.startsWith('share:') ? (
                    <AmbientButton
                      type="button"
                      variant="option"
                      onClick={() => void handleRemoveItem(item)}
                      disabled={busyId === item.itemId}
                      style={{ padding: '6px 8px', borderRadius: 8, fontSize: 12, whiteSpace: 'nowrap' }}
                    >
                      删
                    </AmbientButton>
                  ) : null}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
})();
}
