import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  FILE_HUB_SHARE_DIR_NAME,
  transferHubUpdatedSignalChannel,
  ZTERM_TRANSFER_ITEM_MIME,
  computeClipboardContentHash,
  createDefaultAccountFileHubConfig,
  filterFileHubItemsByAudience,
  formatFileHubShortTime,
  parseAccountFileHubConfig,
  resolveFileHubShareDir,
  resolveTransferHubDelivery,
  sortFileHubItems,
  type AccountFileHubConfig,
  type ClipboardHistoryItem,
  type FileHubItem,
  type FileHubSortDirection,
  type FileHubSortField,
  type FileHubStorageDeviceOption,
  type FileHubStorageKind,
  type Host,
  type TransferHubDeliveryAction,
  type TransferHubDeliveryPayload,
  type TransferHubItemKind,
} from '@zterm/shared';

import { MinimalIcon } from './MinimalIcon';
import { TargetDeviceCapsuleBar } from './TargetDeviceCapsuleBar';
import {
  formatFileHubTargetPayload,
  resolveLocalMacAudienceKeys,
} from '../app/file-hub/target-device-storage';
import type { MacRuntimeRegistry } from '../app/runtime/MacRuntimeRegistry';
import {
  downloadHubFileToLocalWithFallback,
  refreshHubFilesWithFallback,
  removeHubFileWithFallback,
  uploadHubFileWithFallback,
  type MacFileHubCliBridgeLike,
  type MacFsBridgeLike,
} from '../app/file-hub/mac-remote-file-hub-client';

export interface UnifiedTransferHubDrawerProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings?: () => void;
  hosts?: readonly Host[];
  runtimeRegistry?: MacRuntimeRegistry | null;
  requestedTab?: { readonly tab: TransferHubItemKind; readonly seq: number } | null;
  onDeliverText?: (text: string) => boolean | void;
  onDeliverImage?: (pngBase64: string) => boolean | void;
  onDeliverFile?: (item: FileHubItem) => boolean | void;
  hasActiveTarget?: boolean;
  activeTargetTitle?: string;
  localDeviceName?: string;
  popoverMode?: boolean;
}

interface TransferHubTabDefinition {
  readonly id: TransferHubItemKind;
  readonly label: string;
}

const TRANSFER_HUB_TABS: readonly TransferHubTabDefinition[] = Object.freeze([
  { id: 'text', label: '全局文字' },
  { id: 'image', label: '全局图片' },
  { id: 'file', label: '中转文件' },
]);

const STORAGE_KIND_LABELS: Readonly<Record<FileHubStorageKind, string>> = Object.freeze({
  nas: 'NAS',
  server: '服务器存储',
  custom: '自定义存储',
});

interface DeliveryDispatchContext {
  readonly payload: TransferHubDeliveryPayload;
  readonly onDeliverText?: (text: string) => boolean | void;
  readonly onDeliverImage?: (pngBase64: string) => boolean | void;
  readonly onDeliverFile?: (item: FileHubItem) => boolean | void;
  readonly fileItem?: FileHubItem;
}

const DELIVERY_DISPATCH_TABLE: Readonly<
  Record<TransferHubDeliveryAction, (ctx: DeliveryDispatchContext) => boolean>
> = Object.freeze({
  'paste-text-to-active-app': (ctx) => (ctx.payload.kind !== 'text' || !ctx.onDeliverText) ? (false) : (ctx.onDeliverText(ctx.payload.text) !== false),
  'paste-image-to-active-app': (ctx) => (ctx.payload.kind !== 'image' || !ctx.onDeliverImage) ? (false) : (ctx.onDeliverImage(ctx.payload.imagePngBase64) !== false),
  'download-and-paste-path': (ctx) => (ctx.payload.kind !== 'file' || !ctx.fileItem || !ctx.onDeliverFile) ? (false) : (ctx.onDeliverFile(ctx.fileItem) !== false),
});

function formatBytes(bytes: number): string {
return (!Number.isFinite(bytes) || bytes < 1024) ? (`${bytes} B`) : (bytes < 1024 * 1024) ? (`${(bytes / 1024).toFixed(1)} KB`) : (bytes < 1024 * 1024 * 1024) ? (`${(bytes / (1024 * 1024)).toFixed(1)} MB`) : (`${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`);
}

function mergeClipboardByKind(
  localItems: readonly ClipboardHistoryItem[],
  sharedItems: readonly ClipboardHistoryItem[],
  kind: 'text' | 'image',
): ClipboardHistoryItem[] {
  const bySig = new Map<string, ClipboardHistoryItem>();
  __policyT1: for (const item of [...sharedItems, ...localItems]) {
    if ((item.kind !== kind)) { continue __policyT1; }
    if ((kind === 'text' && !item.text)) { continue __policyT1; }
    if ((kind === 'image' && !item.imagePngBase64)) { continue __policyT1; }
    const sig = item.contentHash || computeClipboardContentHash(item.kind, item.text, item.imagePngBase64) || item.entryId;
    const existing = bySig.get(sig);
    if ((!existing)) {
      bySig.set(sig, item);
      continue __policyT1;
    }
    const liveExisting = existing!;
    const existingTs = Number.isFinite(liveExisting.updatedAtMs) ? liveExisting.updatedAtMs : 0;
    const incomingTs = Number.isFinite(item.updatedAtMs) ? item.updatedAtMs : 0;
    const preferIncoming = incomingTs > existingTs || (incomingTs === existingTs && Boolean(item.shared) && !liveExisting.shared);
        if ((preferIncoming)) bySig.set(sig, {
        ...item,
        shared: Boolean(item.shared || liveExisting.shared),
      });
    else if ((item.shared && !liveExisting.shared)) bySig.set(sig, { ...liveExisting, shared: true });
  }
  return Array.from(bySig.values()).sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
}

function setTransferDragData(e: DragEvent<HTMLElement>, payload: TransferHubDeliveryPayload, fallbackText: string): void {
  e.dataTransfer.setData(ZTERM_TRANSFER_ITEM_MIME, JSON.stringify(payload));
  e.dataTransfer.setData('text/plain', fallbackText);
  e.dataTransfer.effectAllowed = 'copy';
}

const EMPTY_HOSTS: readonly Host[] = Object.freeze([]);

export function UnifiedTransferHubDrawer({
  open,
  onClose,
  onOpenSettings,
  hosts = EMPTY_HOSTS,
  runtimeRegistry = null,
  requestedTab = null,
  onDeliverText,
  onDeliverImage,
  onDeliverFile,
  hasActiveTarget = true,
  activeTargetTitle,
  localDeviceName,
  popoverMode = false,
}: UnifiedTransferHubDrawerProps) {
const [activeTab, setActiveTab] = useState<TransferHubItemKind>(requestedTab?.tab ?? 'text');
useEffect(() => {
        if ((requestedTab?.tab)) setActiveTab(requestedTab.tab);
  }, [requestedTab?.seq, requestedTab?.tab]);
const [localClipItems, setLocalClipItems] = useState<ClipboardHistoryItem[]>([]);
const [sharedClipItems, setSharedClipItems] = useState<ClipboardHistoryItem[]>([]);
const [clipboardSyncedToStorage, setClipboardSyncedToStorage] = useState(false);
const [fileItems, setFileItems] = useState<FileHubItem[]>([]);
const [hubConfig, setHubConfig] = useState<AccountFileHubConfig>(() => createDefaultAccountFileHubConfig());
const [remoteStorageDevices, setRemoteStorageDevices] = useState<FileHubStorageDeviceOption[]>([]);
const [selectedStorageId, setSelectedStorageId] = useState<string>('');
const [dragOver, setDragOver] = useState(false);
const [pendingUploadEntries, setPendingUploadEntries] = useState<Array<{ filePath?: string; browserFile?: File }>>([]);
const [showAllAudience, setShowAllAudience] = useState(true);
const [sortField, setSortField] = useState<FileHubSortField>('time');
const [sortDirection, setSortDirection] = useState<FileHubSortDirection>('desc');
const [editMode, setEditMode] = useState(false);
const [selectedItemIds, setSelectedItemIds] = useState<ReadonlySet<string>>(() => new Set());
const [loading, setLoading] = useState(false);
const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
const [busyItemId, setBusyItemId] = useState<string | null>(null);
const [busyAction, setBusyAction] = useState<'download' | 'remove' | null>(null);
const [lastDownloadedPath, setLastDownloadedPath] = useState<string | null>(null);
const [statusText, setStatusText] = useState<string | null>(null);
const [errorText, setErrorText] = useState<string | null>(null);
const [recentInbox, setRecentInbox] = useState<Array<{ fileName: string; localPath: string; bytes: number; arrivedAtMs: number }>>([]);
const inFlightRef = useRef(false);
const fileInputRef = useRef<HTMLInputElement | null>(null);
const hubConfigRef = useRef(hubConfig);
hubConfigRef.current = hubConfig;
const selectedStorageIdRef = useRef(selectedStorageId);
selectedStorageIdRef.current = selectedStorageId;
const activeStorageRef = useRef<FileHubStorageDeviceOption | null>(null);
const fileHubApi = typeof window !== 'undefined' ? (window.ztermMac?.fileHub as MacFileHubCliBridgeLike | undefined) : undefined;
const fileHubOrbApi = typeof window !== 'undefined' ? window.ztermMac?.fileHub : undefined;
useEffect(() => {
  if (!open || !fileHubOrbApi) return;
  let active = true;
  void fileHubOrbApi.recentInbox?.().then((res) => {
    if (active && res?.ok && Array.isArray(res.items)) {
      setRecentInbox(res.items);
    }
  }).catch(() => undefined);
  const unsubInbox = fileHubOrbApi.onInboxArrived?.((payload) => {
    if (active && Array.isArray(payload?.items)) {
      setRecentInbox(payload.items);
    }
  });
  const unsubDrop = fileHubOrbApi.onStagedDrop?.((payload) => {
    if (active && Array.isArray(payload?.paths) && payload.paths.length > 0) {
      setActiveTab('file');
      setPendingUploadEntries(payload.paths.map((filePath) => ({ filePath })));
    }
  });
  return () => {
    active = false;
    unsubInbox?.();
    unsubDrop?.();
  };
}, [open, fileHubOrbApi]);
const fsApi = typeof window !== 'undefined' ? ((window.ztermMac?.fileSystem ?? window.ztermMac?.fs) as MacFsBridgeLike | undefined) : undefined;
const clipboardHubApi = typeof window !== 'undefined' ? window.ztermMac?.clipboardHub : undefined;
const storageDevices = useMemo(() => {
    const byId = new Map<string, FileHubStorageDeviceOption>();
    for (const host of hosts) if ((host.isStorageDevice && host.storageProfile)) {
        const deviceId = host.relayDeviceId ?? host.id;
        byId.set(deviceId, {
          deviceId,
          daemonHostId: host.id,
          displayName: host.storageProfile.label ?? host.name,
          storageKind: host.storageProfile.storageKind,
          defaultRootPath: host.storageProfile.defaultRootPath,
          shareDirName: host.storageProfile.shareDirName || FILE_HUB_SHARE_DIR_NAME,
          ...(host.storageProfile.localMountPath ? { localMountPath: host.storageProfile.localMountPath } : {}),
          source: 'daemon-registered',
        });
      }
    for (const dev of hubConfig.registeredStorageDevices) byId.set(dev.deviceId, dev);
    for (const dev of remoteStorageDevices) byId.set(dev.deviceId, dev);
    return Array.from(byId.values());
  }, [hosts, hubConfig.registeredStorageDevices, remoteStorageDevices]);
const activeStorage = useMemo(
    () =>
      storageDevices.find((d) => d.deviceId === selectedStorageId)
      ?? storageDevices.find((d) => d.deviceId === hubConfig.defaultStorageDeviceId)
      ?? storageDevices[0]
      ?? null,
    [storageDevices, selectedStorageId, hubConfig.defaultStorageDeviceId],
  );
activeStorageRef.current = activeStorage;
const activeShareDir = useMemo(() => {
    const root = activeStorage?.defaultRootPath ?? hubConfig.defaultStorageRoot ?? '';
    if (!root) return '';
    const shareName = hubConfig.shareDirName || activeStorage?.shareDirName || FILE_HUB_SHARE_DIR_NAME;
    return resolveFileHubShareDir(root, shareName);
  }, [activeStorage, hubConfig.defaultStorageRoot, hubConfig.shareDirName]);
const textEntries = useMemo(
    () => mergeClipboardByKind(localClipItems, sharedClipItems, 'text'),
    [localClipItems, sharedClipItems],
  );
const imageEntries = useMemo(
    () => mergeClipboardByKind(localClipItems, sharedClipItems, 'image'),
    [localClipItems, sharedClipItems],
  );
const hasConfiguredStorage = Boolean(
  storageDevices.length > 0
  || hubConfig.defaultStorageDeviceId
  || hubConfig.defaultStorageRoot,
);
const audienceKeys = useMemo(() => resolveLocalMacAudienceKeys(localDeviceName), [localDeviceName]);
const visibleFileItems = useMemo(() => {
  const filtered = filterFileHubItemsByAudience(
    fileItems.map((item) => ({ ...item, targets: item.targetDevices })),
    audienceKeys,
    showAllAudience,
  );
  return sortFileHubItems(filtered, sortField, sortDirection);
}, [fileItems, audienceKeys, showAllAudience, sortField, sortDirection]);
const handleSortFieldClick = (nextField: FileHubSortField) => {
  if (sortField === nextField) {
    setSortDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'));
  } else {
    setSortField(nextField);
    setSortDirection(nextField === 'time' ? 'desc' : 'asc');
  }
};
const toggleSelectItem = (itemId: string) => {
  setSelectedItemIds((prev) => {
    const next = new Set(prev);
    if (next.has(itemId)) {
      next.delete(itemId);
    } else {
      next.add(itemId);
    }
    return next;
  });
};
const allVisibleSelected = visibleFileItems.length > 0 && visibleFileItems.every((item) => selectedItemIds.has(item.itemId));
const selectedVisibleItems = useMemo(
  () => visibleFileItems.filter((item) => selectedItemIds.has(item.itemId)),
  [visibleFileItems, selectedItemIds],
);
const tabCounts: Readonly<Record<TransferHubItemKind, number>> = {
    text: textEntries.length,
    image: imageEntries.length,
    file: visibleFileItems.length,
  };
const refreshAll = useCallback(async () => {
if ((inFlightRef.current)) return undefined;
if ((!clipboardHubApi && !fileHubApi && !runtimeRegistry)) {
setErrorText('当前环境未启用 Mac 全局中转站桥接。');
return;
}
return (async () => {
inFlightRef.current = true;
setLoading(true);
setErrorText(null);
try {
      const [clipRes, storageRes, configRes] = await Promise.all([
        clipboardHubApi ? clipboardHubApi.list().catch(() => null) : Promise.resolve(null),
        fileHubApi?.storageList ? fileHubApi.storageList().catch(() => null) : Promise.resolve(null),
        fileHubApi?.configGet ? fileHubApi.configGet().catch(() => null) : Promise.resolve(null),
      ]);

            if ((clipRes?.ok)) {
        setLocalClipItems((clipRes.localItems ?? []) as ClipboardHistoryItem[]);
        setSharedClipItems((clipRes.sharedItems ?? []) as ClipboardHistoryItem[]);
        setClipboardSyncedToStorage(Boolean((clipRes as { syncedToStorage?: boolean }).syncedToStorage));
      }

      const parsedConfig = configRes?.ok && configRes.config
        ? parseAccountFileHubConfig(configRes.config)
        : (storageRes?.ok)
          ? parseAccountFileHubConfig({
              defaultStorageDeviceId: storageRes?.defaultStorageDeviceId ?? undefined,
              defaultStorageRoot: storageRes?.defaultStorageRoot ?? undefined,
              shareDirName: storageRes?.shareDirName ?? FILE_HUB_SHARE_DIR_NAME,
              registeredStorageDevices: storageRes?.devices ?? [],
            })
          : hubConfigRef.current;

      const fileRefreshRes = await refreshHubFilesWithFallback({
        fileHubApi,
        runtimeRegistry,
        hosts,
        selectedStorageId: selectedStorageIdRef.current,
        hubConfig: parsedConfig,
        activeStorage: activeStorageRef.current,
      });

            if ((fileRefreshRes.ok)) setFileItems(fileRefreshRes.items);
      else if ((fileRefreshRes.error)) setErrorText(fileRefreshRes.error ?? null);

      const effectiveConfig = fileRefreshRes.relayConfig ?? parsedConfig;
            if ((storageRes?.ok || configRes?.ok || fileRefreshRes.relayConfig)) {
        const nextDevices = (storageRes?.ok && Array.isArray(storageRes.devices) && storageRes.devices.length > 0)
          ? storageRes.devices
          : (configRes?.ok && Array.isArray(configRes.storageDevices) && configRes.storageDevices.length > 0)
            ? configRes.storageDevices
            : effectiveConfig.registeredStorageDevices;
        setHubConfig(effectiveConfig);
        setRemoteStorageDevices([...nextDevices]);
        const preferredId = effectiveConfig.defaultStorageDeviceId ?? nextDevices[0]?.deviceId ?? '';
                if ((preferredId)) setSelectedStorageId((prev) => prev || preferredId);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
      setHasLoadedOnce(true);
    }
})();
}, [clipboardHubApi, fileHubApi, runtimeRegistry, hosts]);
useEffect(() => {
if ((!open)) return undefined;
void refreshAll();
return undefined;
}, [open, refreshAll]);
useEffect(() => {
if ((!open)) return undefined;
const handleUpdated = () => {
      void refreshAll();
    };
return transferHubUpdatedSignalChannel.subscribe(handleUpdated);
}, [open, refreshAll]);
const uploadEntries = useCallback(
    async (entries: ReadonlyArray<{ filePath?: string; browserFile?: File }>, targetDeviceId = 'all') => (entries.length === 0) ? undefined : (async () => {
setLoading(true);
setErrorText(null);
setStatusText(null);
setLastDownloadedPath(null);
const targets = formatFileHubTargetPayload(targetDeviceId);
try {
        for (const [index, entry] of entries.entries()) {
          const entryName = entry.browserFile?.name || entry.filePath?.split(/[/\\]/).pop() || 'file';
          setStatusText(`正在上传 (${index + 1}/${entries.length})：${entryName}`);
          const res = await uploadHubFileWithFallback({
            fileHubApi,
            fsApi,
            runtimeRegistry,
            hosts,
            selectedStorageId,
            hubConfig,
            activeStorage,
            filePath: entry.filePath,
            browserFile: entry.browserFile,
            targets,
          });
          if ((!res.ok)) {
            setErrorText(res.error ?? `上传失败：${res.fileName}`);
            return;
          }
          setStatusText(`已上传到中转站：${res.fileName}`);
        }
        await refreshAll();
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
})(),
    [fileHubApi, fsApi, runtimeRegistry, hosts, selectedStorageId, hubConfig, activeStorage, refreshAll],
  );
const handleSelectAndPut = async () => {
  if (!fileHubApi?.selectFiles) {
    fileInputRef.current?.click();
    return undefined;
  }
  const picked = await fileHubApi.selectFiles();
  if (!picked.ok || picked.paths.length === 0) return undefined;
  setPendingUploadEntries(picked.paths.map((filePath) => ({ filePath })));
  return undefined;
};
const handleDownloadToLocal = async (item: FileHubItem, openAfter = false) => {
setBusyItemId(item.itemId);
setBusyAction('download');
setErrorText(null);
setStatusText(null);
setLastDownloadedPath(null);
try {
  const res = await downloadHubFileToLocalWithFallback({
    fileHubApi,
    fsApi,
    runtimeRegistry,
    hosts,
    selectedStorageId,
    hubConfig,
    activeStorage,
    item,
  });
  if ((!res.ok)) {
    setErrorText(res.error ?? `下载失败：${item.fileName}`);
    return;
  }
  const targetPath = res.localPath ?? `~/Downloads/zterm/${item.fileName}`;
  setLastDownloadedPath(res.localPath ?? null);
  setStatusText(`已下载到本机：${targetPath}`);
  if (openAfter && res.localPath && fileHubApi?.openPath) {
    void fileHubApi.openPath(res.localPath).then((openRes) => {
      if (!openRes.ok && openRes.error) setErrorText(`打开失败：${openRes.error}`);
    });
  }
} catch (err) {
  setErrorText(err instanceof Error ? err.message : String(err));
} finally {
  setBusyItemId(null);
  setBusyAction(null);
}
};
const handleRemoveItems = async (targets: readonly FileHubItem[]) => {
if (targets.length === 0) return;
setBusyItemId(targets.length === 1 ? targets[0].itemId : '__batch__');
setBusyAction('remove');
setErrorText(null);
setStatusText(null);
let removedCount = 0;
const errors: string[] = [];
try {
  for (const item of targets) {
    const res = await removeHubFileWithFallback({
      fileHubApi,
      fsApi,
      runtimeRegistry,
      hosts,
      selectedStorageId,
      hubConfig,
      activeStorage,
      item,
    });
    if (res.ok) {
      removedCount += 1;
    } else {
      errors.push(`${item.fileName}: ${res.error ?? '删除失败'}`);
    }
  }
  if (removedCount > 0) {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      for (const target of targets) next.delete(target.itemId);
      return next;
    });
    setStatusText(targets.length === 1 ? `已从中转站删除：${targets[0].fileName}` : `已从中转站删除 ${removedCount} 个文件`);
    await refreshAll();
  }
  if (errors.length > 0) {
    setErrorText(`部分删除失败：${errors.join('；')}`);
  }
} catch (err) {
  setErrorText(err instanceof Error ? err.message : String(err));
} finally {
  setBusyItemId(null);
  setBusyAction(null);
}
};
const handleRemoveItem = async (item: FileHubItem) => {
  await handleRemoveItems([item]);
};
const handleRevealDownloaded = async () => (!lastDownloadedPath || !fileHubApi?.revealPath) ? undefined : (async () => {
  await fileHubApi.revealPath!(lastDownloadedPath);
})();
const handleDeliver = (payload: TransferHubDeliveryPayload, fileItem?: FileHubItem) => {
if ((!hasActiveTarget)) {
setErrorText('请先聚焦一个目标面板或远端应用。');
return;
}
const rule = resolveTransferHubDelivery(payload.kind);
const dispatched = DELIVERY_DISPATCH_TABLE[rule.deliveryAction]({
      payload,
      onDeliverText,
      onDeliverImage,
      onDeliverFile,
      fileItem,
    });
if ((!dispatched)) {
setErrorText('当前面板不支持投放该类型内容。');
return;
}
setErrorText(null);
setStatusText(`已触发：${rule.actionLabel}${activeTargetTitle ? ` → ${activeTargetTitle}` : ''}`);
return undefined;
};
return (!open) ? (null) : ((
    <div
      data-testid="unified-transfer-hub-drawer"
      style={popoverMode ? {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
      } : {
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        width: 364,
        maxWidth: '94vw',
        pointerEvents: 'none',
        zIndex: 55,
        display: 'flex',
        justifyContent: 'flex-end',
        padding: 10,
      }}
    >
      <aside
        role="complementary"
        aria-label="全局中转站"
        data-testid="unified-transfer-hub-panel"
        style={{
          pointerEvents: 'auto',
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: 12,
          borderRadius: popoverMode ? 0 : 10,
          border: popoverMode ? 'none' : '1px solid color-mix(in srgb, var(--shell-panelMuted) 28%, transparent)',
          background: 'var(--shell-panelSurface)',
          color: 'var(--shell-panelText)',
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>全局中转站</h3>
            <div style={{ fontSize: 11, opacity: 0.72, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {clipboardSyncedToStorage ? '已连接共享存储 · 可直接拖入任意面板' : '可直接拖入任意面板或点击投放'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
            {onOpenSettings ? (
              <button
                type="button"
                data-testid="unified-transfer-hub-open-settings"
                className="mac-secondary-button"
                aria-label="设置"
                title="中转站存储设置"
                style={{ fontSize: 11, padding: '4px 6px', minHeight: 24, display: 'inline-flex', alignItems: 'center' }}
                onClick={onOpenSettings}
              >
                <MinimalIcon name="settings" size={13} />
              </button>
            ) : null}
            <button
              type="button"
              data-testid="unified-transfer-hub-refresh-btn"
              className="mac-secondary-button"
              style={{ fontSize: 11, padding: '4px 8px', whiteSpace: 'nowrap' }}
              onClick={() => void refreshAll()}
              disabled={loading}
            >
              刷新
            </button>
            <button
              type="button"
              className="mac-secondary-button"
              style={{ fontSize: 11, padding: '4px 8px', whiteSpace: 'nowrap' }}
              onClick={onClose}
            >
              {popoverMode ? '关闭' : '收起'}
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
          {TRANSFER_HUB_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`unified-transfer-hub-tab-${tab.id}`}
                aria-pressed={isActive}
                className="mac-secondary-button"
                style={{
                  fontSize: 12,
                  padding: '5px 6px',
                  whiteSpace: 'nowrap',
                  ...(isActive ? {
                    background: 'var(--design-selected-strong, var(--shell-panelActive))',
                    color: 'var(--design-text, var(--shell-panelText))',
                    borderColor: 'var(--design-outline-strong, var(--shell-panelMuted))',
                    fontWeight: 600,
                  } : {}),
                }}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label} ({tabCounts[tab.id]})
              </button>
            );
          })}
        </div>

        {statusText && (
          <div style={{ fontSize: 11, color: 'var(--design-success, #63c79b)', background: 'color-mix(in srgb, var(--design-success, #63c79b) 14%, transparent)', padding: '5px 8px', borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={statusText}>{statusText}</span>
            {lastDownloadedPath && fileHubApi?.revealPath && (
              <button
                type="button"
                data-testid="unified-transfer-hub-reveal-btn"
                className="mac-secondary-button"
                style={{ fontSize: 11, padding: '2px 6px', whiteSpace: 'nowrap', flexShrink: 0 }}
                onClick={() => void handleRevealDownloaded()}
              >
                在 Finder 中显示
              </button>
            )}
          </div>
        )}
        {errorText && (
          <div style={{ fontSize: 11, color: 'var(--design-danger, #ee8178)', background: 'color-mix(in srgb, var(--design-danger, #ee8178) 14%, transparent)', padding: '5px 8px', borderRadius: 6 }}>
            {errorText}
          </div>
        )}

        {activeTab === 'file' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
            {recentInbox.length > 0 ? (
              <div
                data-testid="unified-transfer-hub-recent-inbox"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: 'var(--design-surface-raised, var(--shell-panelSurface))',
                  border: '1px solid var(--design-outline, color-mix(in srgb, var(--shell-panelMuted) 28%, transparent))',
                  minWidth: 0,
                  boxSizing: 'border-box',
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--design-success, #63c79b)' }}>
                  刚刚直传到达 ({recentInbox.length})
                </div>
                {recentInbox.slice(0, 3).map((entry) => (
                  <div
                    key={`${entry.localPath}-${entry.arrivedAtMs}`}
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 12, minWidth: 0 }}
                  >
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--design-text, var(--shell-panelText))' }}>
                      {entry.fileName}
                    </span>
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      {fileHubApi?.openPath ? (
                        <button
                          type="button"
                          className="mac-secondary-button"
                          style={{ fontSize: 11, padding: '2px 6px', minHeight: 24 }}
                          onClick={() => void fileHubApi.openPath?.(entry.localPath)}
                        >
                          打开
                        </button>
                      ) : null}
                      {fileHubApi?.revealPath ? (
                        <button
                          type="button"
                          className="mac-secondary-button"
                          style={{ fontSize: 11, padding: '2px 6px', minHeight: 24 }}
                          onClick={() => void fileHubApi.revealPath?.(entry.localPath)}
                        >
                          显示
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            {hasLoadedOnce && !loading && !hasConfiguredStorage ? (
              <div
                data-testid="unified-transfer-hub-setup-hint"
                style={{
                  fontSize: 11,
                  color: '#d97706',
                  background: 'color-mix(in srgb, #f59e0b 14%, transparent)',
                  border: '1px solid color-mix(in srgb, #f59e0b 36%, transparent)',
                  padding: '6px 8px',
                  borderRadius: 6,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <span>尚未配置中转站存储设备</span>
                {onOpenSettings ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    style={{ fontSize: 11, padding: '2px 6px', minHeight: 20, whiteSpace: 'nowrap' }}
                    onClick={onOpenSettings}
                  >
                    去设置
                  </button>
                ) : null}
              </div>
            ) : null}

            <div
              data-testid="unified-transfer-hub-dropzone"
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const droppedEntries = Array.from(e.dataTransfer.files).map((f) => {
                  const filePath = (f as File & { path?: string }).path;
                  return typeof filePath === 'string' && filePath.length > 0
                    ? { filePath, browserFile: f }
                    : { browserFile: f };
                });
                if (droppedEntries.length > 0) setPendingUploadEntries(droppedEntries);
              }}
              style={{
                border: `1px dashed ${dragOver ? 'var(--shell-panelMuted)' : 'color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)'}`,
                borderRadius: 8,
                padding: '12px',
                textAlign: 'center',
                background: dragOver ? 'var(--shell-panelActive)' : 'color-mix(in srgb, var(--shell-panelBg) 60%, transparent)',
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  const picked = Array.from(e.target.files ?? []).map((f) => {
                    const filePath = (f as File & { path?: string }).path;
                    return typeof filePath === 'string' && filePath.length > 0
                      ? { filePath, browserFile: f }
                      : { browserFile: f };
                  });
                  e.target.value = '';
                  if (picked.length > 0) setPendingUploadEntries(picked);
                }}
              />
              <button
                type="button"
                data-testid="unified-transfer-hub-upload-btn"
                className="mac-secondary-button"
                style={{
                  fontSize: 12,
                  padding: '6px 14px',
                  fontWeight: 600,
                  background: 'var(--design-selected-strong, var(--shell-panelActive))',
                  color: 'var(--design-text, var(--shell-panelText))',
                  borderColor: 'var(--design-outline-strong, var(--shell-panelMuted))',
                }}
                onClick={() => void handleSelectAndPut()}
                disabled={loading}
              >
                {loading && !hasLoadedOnce ? '加载中...' : loading ? '处理中...' : '发文件到中转站'}
              </button>
              <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', marginTop: 6 }}>拖入 Finder 文件或点击选择后，点选目标设备即刻上传</div>
            </div>

            {pendingUploadEntries.length > 0 ? (
              <TargetDeviceCapsuleBar
                hosts={hosts}
                busy={loading}
                heading={`准备发送 ${pendingUploadEntries.length} 个文件 · 选择目标设备`}
                testIdPrefix="unified-transfer-hub-target"
                onSelectTarget={(targetId) => {
                  const entries = pendingUploadEntries;
                  setPendingUploadEntries([]);
                  void uploadEntries(entries, targetId);
                }}
                onCancel={() => setPendingUploadEntries([])}
              />
            ) : null}

            {fileItems.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, gap: 6, flexWrap: 'wrap' }}>
                <span style={{ color: 'var(--shell-panelMuted)' }}>
                  {showAllAudience ? `中转站文件 (${visibleFileItems.length})` : `发给本机 (${visibleFileItems.length}/${fileItems.length})`}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    data-testid="unified-transfer-hub-sort-time"
                    aria-pressed={sortField === 'time'}
                    className={sortField === 'time' ? 'mac-primary-button' : 'mac-secondary-button'}
                    style={{ fontSize: 11, padding: '2px 7px', minHeight: 20, whiteSpace: 'nowrap' }}
                    onClick={() => handleSortFieldClick('time')}
                  >
                    按时间
                  </button>
                  <button
                    type="button"
                    data-testid="unified-transfer-hub-sort-name"
                    aria-pressed={sortField === 'name'}
                    className={sortField === 'name' ? 'mac-primary-button' : 'mac-secondary-button'}
                    style={{ fontSize: 11, padding: '2px 7px', minHeight: 20, whiteSpace: 'nowrap' }}
                    onClick={() => handleSortFieldClick('name')}
                  >
                    按名称
                  </button>
                  <button
                    type="button"
                    data-testid="unified-transfer-hub-sort-dir"
                    className="mac-secondary-button"
                    style={{ fontSize: 11, padding: '2px 7px', minHeight: 20, whiteSpace: 'nowrap' }}
                    onClick={() => setSortDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                  >
                    {sortDirection === 'desc' ? '↓ 倒序' : '↑ 正序'}
                  </button>
                  <button
                    type="button"
                    data-testid="unified-transfer-hub-audience-toggle"
                    aria-pressed={!showAllAudience}
                    className={showAllAudience ? 'mac-secondary-button' : 'mac-primary-button'}
                    style={{ fontSize: 11, padding: '2px 7px', minHeight: 20, whiteSpace: 'nowrap' }}
                    onClick={() => setShowAllAudience((v) => !v)}
                  >
                    {showAllAudience ? '只看本机' : '全部'}
                  </button>
                  <button
                    type="button"
                    data-testid="unified-transfer-hub-edit-btn"
                    aria-pressed={editMode}
                    className={editMode ? 'mac-primary-button' : 'mac-secondary-button'}
                    style={{ fontSize: 11, padding: '2px 7px', minHeight: 20, whiteSpace: 'nowrap' }}
                    onClick={() => {
                      setEditMode((prev) => {
                        if (prev) setSelectedItemIds(new Set());
                        return !prev;
                      });
                    }}
                  >
                    {editMode ? '完成' : '编辑'}
                  </button>
                </div>
              </div>
              {editMode ? (
                <div
                  data-testid="unified-transfer-hub-edit-bar"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 8,
                    background: 'rgba(239,68,68,0.1)',
                    border: '1px solid rgba(239,68,68,0.32)',
                  }}
                >
                  <button
                    type="button"
                    data-testid="unified-transfer-hub-select-all"
                    className="mac-secondary-button"
                    style={{ fontSize: 11, padding: '2px 8px', minHeight: 22, whiteSpace: 'nowrap' }}
                    onClick={() => {
                      if (allVisibleSelected) {
                        setSelectedItemIds(new Set());
                      } else {
                        setSelectedItemIds(new Set(visibleFileItems.map((item) => item.itemId)));
                      }
                    }}
                  >
                    {allVisibleSelected ? '取消全选' : '全选'}
                  </button>
                  <button
                    type="button"
                    data-testid="unified-transfer-hub-delete-selected"
                    className="mac-secondary-button"
                    disabled={selectedVisibleItems.length === 0 || busyItemId !== null}
                    style={{
                      fontSize: 11,
                      padding: '2px 10px',
                      minHeight: 22,
                      whiteSpace: 'nowrap',
                      background: selectedVisibleItems.length > 0 ? 'var(--design-danger, #ee8178)' : undefined,
                      borderColor: selectedVisibleItems.length > 0 ? 'var(--design-danger, #ee8178)' : undefined,
                      color: selectedVisibleItems.length > 0 ? 'var(--design-on-primary, #0d0f11)' : undefined,
                      fontWeight: 600,
                    }}
                    onClick={() => void handleRemoveItems(selectedVisibleItems)}
                  >
                    {busyItemId === '__batch__' ? '删除中...' : `删除所选 (${selectedVisibleItems.length})`}
                  </button>
                </div>
              ) : null}
            </div>
            ) : null}
          </div>
        )}

        <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {activeTab === 'text' && (
            textEntries.length === 0 ? (
              <div style={{ fontSize: 12, opacity: 0.6, textAlign: 'center', padding: 20 }}>暂无全局文字记录</div>
            ) : (
              textEntries.map((entry) => {
                const text = entry.text ?? '';
                const payload: TransferHubDeliveryPayload = {
                  kind: 'text',
                  text,
                  entryId: entry.entryId,
                  sourceDevice: entry.sourceDevice,
                };
                const deliveryRule = resolveTransferHubDelivery('text');
                return (
                  <div
                    key={entry.entryId}
                    draggable
                    data-testid={`unified-transfer-hub-item-${entry.entryId}`}
                    onDragStart={(e) => setTransferDragData(e, payload, text)}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)',
                      background: 'color-mix(in srgb, var(--shell-panelBg) 68%, transparent)',
                      cursor: 'grab',
                    }}
                  >
                    <div style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 72, overflow: 'hidden' }}>
                      {text}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {entry.shared ? '全局' : '本机'} · {entry.sourceDevice}
                      </span>
                      {hasActiveTarget ? (
                        <button
                          type="button"
                          data-testid={`unified-transfer-hub-deliver-${entry.entryId}`}
                          className="mac-primary-button"
                          style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
                          title={deliveryRule.actionLabel}
                          aria-label={deliveryRule.actionLabel}
                          onClick={() => handleDeliver(payload)}
                        >
                          投到当前 APP
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )
          )}

          {activeTab === 'image' && (
            imageEntries.length === 0 ? (
              <div style={{ fontSize: 12, opacity: 0.6, textAlign: 'center', padding: 20 }}>暂无全局图片或截图</div>
            ) : (
              imageEntries.map((entry) => {
                const imagePngBase64 = entry.imagePngBase64 ?? '';
                const payload: TransferHubDeliveryPayload = {
                  kind: 'image',
                  imagePngBase64,
                  entryId: entry.entryId,
                  sourceDevice: entry.sourceDevice,
                };
                const deliveryRule = resolveTransferHubDelivery('image');
                return (
                  <div
                    key={entry.entryId}
                    draggable
                    data-testid={`unified-transfer-hub-item-${entry.entryId}`}
                    onDragStart={(e) => setTransferDragData(e, payload, `[图片] ${entry.sourceDevice}`)}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)',
                      background: 'color-mix(in srgb, var(--shell-panelBg) 68%, transparent)',
                      cursor: 'grab',
                    }}
                  >
                    <img
                      src={`data:image/png;base64,${imagePngBase64}`}
                      alt={`全局图片 ${entry.entryId}`}
                      draggable={false}
                      style={{
                        width: '100%',
                        maxHeight: 112,
                        objectFit: 'contain',
                        borderRadius: 6,
                        background: 'color-mix(in srgb, var(--shell-panelBg) 90%, transparent)',
                      }}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {entry.shared ? '全局' : '本机'} · {entry.sourceDevice}
                      </span>
                      {hasActiveTarget ? (
                        <button
                          type="button"
                          data-testid={`unified-transfer-hub-deliver-${entry.entryId}`}
                          className="mac-primary-button"
                          style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
                          title={deliveryRule.actionLabel}
                          aria-label={deliveryRule.actionLabel}
                          onClick={() => handleDeliver(payload)}
                        >
                          投到当前 APP
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )
          )}

          {activeTab === 'file' && (
            visibleFileItems.length === 0 ? (
              <div style={{ fontSize: 12, opacity: 0.6, textAlign: 'center', padding: 20 }}>
                {loading ? '正在加载中转文件...' : '中转站暂无待取文件'}
              </div>
            ) : (
              visibleFileItems.map((item) => {
                const payload: TransferHubDeliveryPayload = {
                  kind: 'file',
                  itemId: item.itemId,
                  fileName: item.fileName,
                  bytes: item.bytes,
                  hubRelPath: item.hubRelPath,
                  sourceDevice: item.sourceDevice,
                };
                const deliveryRule = resolveTransferHubDelivery('file');
                const selected = selectedItemIds.has(item.itemId);
                const shortTime = formatFileHubShortTime(item.createdAt);
                const targetLabel = item.targetDevices.length === 0 || item.targetDevices.includes('*') || item.targetDevices.includes('all')
                  ? '全部'
                  : item.targetDevices.join(',');
                return (
                  <div
                    key={item.itemId}
                    draggable={!editMode}
                    data-testid={`unified-transfer-hub-item-${item.itemId}`}
                    onDragStart={(e) => setTransferDragData(e, payload, item.fileName)}
                    onClick={() => {
                      if (editMode) {
                        toggleSelectItem(item.itemId);
                        return;
                      }
                      void handleDownloadToLocal(item, true);
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: selected ? '1px solid rgba(239,68,68,0.5)' : '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)',
                      background: selected ? 'rgba(239,68,68,0.12)' : 'color-mix(in srgb, var(--shell-panelBg) 68%, transparent)',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {editMode ? (
                        <input
                          type="checkbox"
                          checked={selected}
                          data-testid={`unified-transfer-hub-select-${item.itemId}`}
                          aria-label={`选择 ${item.fileName}`}
                          onChange={() => toggleSelectItem(item.itemId)}
                          onClick={(e) => e.stopPropagation()}
                          style={{ width: 14, height: 14, flexShrink: 0, cursor: 'pointer' }}
                        />
                      ) : null}
                      <div style={{ fontSize: 12, fontWeight: 500, wordBreak: 'break-all', flex: 1 }}>{item.fileName}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 11, opacity: 0.62, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {`${formatBytes(item.bytes)} · ${item.sourceDevice}${shortTime ? ` · ${shortTime}` : ''} · → ${targetLabel}`}
                      </span>
                    </div>
                    <div
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {!editMode ? (
                        <>
                          <button
                            type="button"
                            data-testid={`unified-transfer-hub-download-${item.itemId}`}
                            className="mac-secondary-button"
                            style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
                            disabled={busyItemId === item.itemId}
                            onClick={() => void handleDownloadToLocal(item, true)}
                          >
                            {busyItemId === item.itemId && busyAction === 'download' ? '下载中...' : '下载并打开'}
                          </button>
                          {hasActiveTarget ? (
                            <button
                              type="button"
                              data-testid={`unified-transfer-hub-deliver-${item.itemId}`}
                              className="mac-primary-button"
                              style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
                              title={deliveryRule.actionLabel}
                              aria-label={deliveryRule.actionLabel}
                              onClick={() => handleDeliver(payload, item)}
                            >
                              投到当前 APP
                            </button>
                          ) : null}
                        </>
                      ) : null}
                      <button
                        type="button"
                        data-testid={`unified-transfer-hub-remove-${item.itemId}`}
                        className="mac-secondary-button"
                        style={{ fontSize: 11, padding: '3px 8px', whiteSpace: 'nowrap' }}
                        disabled={busyItemId === item.itemId || busyItemId === '__batch__'}
                        onClick={() => void handleRemoveItem(item)}
                      >
                        {busyItemId === item.itemId && busyAction === 'remove' ? '删除中...' : '删除'}
                      </button>
                    </div>
                  </div>
                );
              })
            )
          )}
        </div>
      </aside>
    </div>
  ));
}
