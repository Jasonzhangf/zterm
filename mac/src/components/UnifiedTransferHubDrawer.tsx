// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  ZTERM_TRANSFER_HUB_UPDATED_EVENT,
  ZTERM_TRANSFER_ITEM_MIME,
  computeClipboardContentHash,
  createDefaultAccountFileHubConfig,
  parseAccountFileHubConfig,
  resolveFileHubShareDir,
  resolveTransferHubDelivery,
  type AccountFileHubConfig,
  type ClipboardHistoryItem,
  type FileHubItem,
  type FileHubStorageDeviceOption,
  type FileHubStorageKind,
  type Host,
  type TransferHubDeliveryAction,
  type TransferHubDeliveryPayload,
  type TransferHubItemKind,
} from '@zterm/shared';

export interface UnifiedTransferHubDrawerProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings?: () => void;
  hosts?: readonly Host[];
  requestedTab?: { readonly tab: TransferHubItemKind; readonly seq: number } | null;
  onDeliverText?: (text: string) => boolean | void;
  onDeliverImage?: (pngBase64: string) => boolean | void;
  onDeliverFile?: (item: FileHubItem) => boolean | void;
  hasActiveTarget?: boolean;
  activeTargetTitle?: string;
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
  'paste-text-to-active-app': (ctx) => {
return (ctx.payload.kind !== 'text' || !ctx.onDeliverText) ? (() => { return false; })() : (() => {
return ctx.onDeliverText(ctx.payload.text) !== false;
})();
},
  'paste-image-to-active-app': (ctx) => {
return (ctx.payload.kind !== 'image' || !ctx.onDeliverImage) ? (() => { return false; })() : (() => {
return ctx.onDeliverImage(ctx.payload.imagePngBase64) !== false;
})();
},
  'download-and-paste-path': (ctx) => {
return (ctx.payload.kind !== 'file' || !ctx.fileItem || !ctx.onDeliverFile) ? (() => { return false; })() : (() => {
return ctx.onDeliverFile(ctx.fileItem) !== false;
})();
},
});

function formatBytes(bytes: number): string {
return (!Number.isFinite(bytes) || bytes < 1024) ? (() => { return `${bytes} B`; })() : (bytes < 1024 * 1024) ? (() => { return `${(bytes / 1024).toFixed(1)} KB`; })() : (bytes < 1024 * 1024 * 1024) ? (() => { return `${(bytes / (1024 * 1024)).toFixed(1)} MB`; })() : (() => {
return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
})();
}

function mergeClipboardByKind(
  localItems: readonly ClipboardHistoryItem[],
  sharedItems: readonly ClipboardHistoryItem[],
  kind: 'text' | 'image',
): ClipboardHistoryItem[] {
  const bySig = new Map<string, ClipboardHistoryItem>();
  __policyT1: for (const item of [...sharedItems, ...localItems]) {
    for (let __policyOnce1 = (item.kind !== kind) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
    for (let __policyOnce2 = (kind === 'text' && !item.text) ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }
    for (let __policyOnce3 = (kind === 'image' && !item.imagePngBase64) ? 1 : 0; __policyOnce3-- > 0;) { continue __policyT1; }
    const sig = item.contentHash || computeClipboardContentHash(item.kind, item.text, item.imagePngBase64) || item.entryId;
    const existing = bySig.get(sig);
    for (let __policyOnce4 = (!existing) ? 1 : 0; __policyOnce4-- > 0;) {
      bySig.set(sig, item);
      continue __policyT1;
    }
    const liveExisting = existing!;
    const existingTs = Number.isFinite(liveExisting.updatedAtMs) ? liveExisting.updatedAtMs : 0;
    const incomingTs = Number.isFinite(item.updatedAtMs) ? item.updatedAtMs : 0;
    const preferIncoming = incomingTs > existingTs || (incomingTs === existingTs && Boolean(item.shared) && !liveExisting.shared);
    ((preferIncoming) ? (() => {
      bySig.set(sig, {
        ...item,
        shared: Boolean(item.shared || liveExisting.shared),
      });
    })() : (() => { ((item.shared && !liveExisting.shared) ? (() => {
      bySig.set(sig, { ...liveExisting, shared: true });
    })() : undefined); })());
  }
  return Array.from(bySig.values()).sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
}

function setTransferDragData(e: DragEvent<HTMLElement>, payload: TransferHubDeliveryPayload, fallbackText: string): void {
  e.dataTransfer.setData(ZTERM_TRANSFER_ITEM_MIME, JSON.stringify(payload));
  e.dataTransfer.setData('text/plain', fallbackText);
  e.dataTransfer.effectAllowed = 'copy';
}

export function UnifiedTransferHubDrawer({
  open,
  onClose,
  onOpenSettings,
  hosts = [],
  requestedTab = null,
  onDeliverText,
  onDeliverImage,
  onDeliverFile,
  hasActiveTarget = true,
  activeTargetTitle,
}: UnifiedTransferHubDrawerProps) {
const [activeTab, setActiveTab] = useState<TransferHubItemKind>(requestedTab?.tab ?? 'text');
useEffect(() => {
    ((requestedTab?.tab) ? (() => {
      setActiveTab(requestedTab.tab);
    })() : undefined);
  }, [requestedTab?.seq, requestedTab?.tab]);
const [localClipItems, setLocalClipItems] = useState<ClipboardHistoryItem[]>([]);
const [sharedClipItems, setSharedClipItems] = useState<ClipboardHistoryItem[]>([]);
const [clipboardSyncedToStorage, setClipboardSyncedToStorage] = useState(false);
const [fileItems, setFileItems] = useState<FileHubItem[]>([]);
const [hubConfig, setHubConfig] = useState<AccountFileHubConfig>(() => createDefaultAccountFileHubConfig());
const [remoteStorageDevices, setRemoteStorageDevices] = useState<FileHubStorageDeviceOption[]>([]);
const [selectedStorageId, setSelectedStorageId] = useState<string>('');
const [dragOver, setDragOver] = useState(false);
const [loading, setLoading] = useState(false);
const [statusText, setStatusText] = useState<string | null>(null);
const [errorText, setErrorText] = useState<string | null>(null);
const inFlightRef = useRef(false);
const fileHubApi = typeof window !== 'undefined' ? window.ztermMac?.fileHub : undefined;
const clipboardHubApi = typeof window !== 'undefined' ? window.ztermMac?.clipboardHub : undefined;
const storageDevices = useMemo(() => {
    const byId = new Map<string, FileHubStorageDeviceOption>();
    for (const host of hosts) {
      ((host.isStorageDevice && host.storageProfile) ? (() => {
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
      })() : undefined);
    }
    for (const dev of hubConfig.registeredStorageDevices) {
      byId.set(dev.deviceId, dev);
    }
    for (const dev of remoteStorageDevices) {
      byId.set(dev.deviceId, dev);
    }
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
const activeShareDir = useMemo(() => {
    const root = activeStorage?.defaultRootPath ?? hubConfig.defaultStorageRoot ?? FILE_HUB_T2S_PHYSICAL_ROOT;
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
const tabCounts: Readonly<Record<TransferHubItemKind, number>> = {
    text: textEntries.length,
    image: imageEntries.length,
    file: fileItems.length,
  };
const refreshAll = useCallback(async () => {
return (inFlightRef.current) ? (() => { return; })() : (!clipboardHubApi && !fileHubApi) ? (() => {
      setErrorText('当前环境未启用 Mac 全局中转站桥接。');
      return;
    })() : (async () => {
inFlightRef.current = true;
setLoading(true);
setErrorText(null);
try {
      const [clipRes, fileListRes, storageRes, configRes] = await Promise.all([
        clipboardHubApi ? clipboardHubApi.list().catch(() => null) : Promise.resolve(null),
        fileHubApi ? fileHubApi.list().catch(() => null) : Promise.resolve(null),
        fileHubApi?.storageList ? fileHubApi.storageList().catch(() => null) : Promise.resolve(null),
        fileHubApi?.configGet ? fileHubApi.configGet().catch(() => null) : Promise.resolve(null),
      ]);

      ((clipRes?.ok) ? (() => {
        setLocalClipItems((clipRes.localItems ?? []) as ClipboardHistoryItem[]);
        setSharedClipItems((clipRes.sharedItems ?? []) as ClipboardHistoryItem[]);
        setClipboardSyncedToStorage(Boolean((clipRes as { syncedToStorage?: boolean }).syncedToStorage));
      })() : undefined);

      ((fileListRes?.ok) ? (() => {
        setFileItems((fileListRes.manifest?.items ?? []) as FileHubItem[]);
      })() : undefined);

      ((storageRes?.ok || configRes?.ok) ? (() => {
        const parsedConfig = configRes?.ok && configRes.config
          ? parseAccountFileHubConfig(configRes.config)
          : parseAccountFileHubConfig({
              defaultStorageDeviceId: storageRes?.defaultStorageDeviceId ?? undefined,
              defaultStorageRoot: storageRes?.defaultStorageRoot ?? undefined,
              shareDirName: storageRes?.shareDirName ?? FILE_HUB_SHARE_DIR_NAME,
              registeredStorageDevices: storageRes?.devices ?? [],
            });
        const nextDevices = (storageRes?.ok && Array.isArray(storageRes.devices) && storageRes.devices.length > 0)
          ? storageRes.devices
          : (configRes?.ok && Array.isArray(configRes.storageDevices) && configRes.storageDevices.length > 0)
            ? configRes.storageDevices
            : parsedConfig.registeredStorageDevices;
        setHubConfig(parsedConfig);
        setRemoteStorageDevices([...nextDevices]);
        const preferredId = parsedConfig.defaultStorageDeviceId ?? nextDevices[0]?.deviceId ?? '';
        ((preferredId) ? (() => {
          setSelectedStorageId((prev) => prev || preferredId);
        })() : undefined);
      })() : undefined);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
})();
}, [clipboardHubApi, fileHubApi]);
useEffect(() => {
return (!open) ? (() => { return; })() : (() => {
void refreshAll();
})();
}, [open, refreshAll]);
useEffect(() => {
return (!open || typeof window === 'undefined') ? (() => { return; })() : (() => {
const handleUpdated = () => {
      void refreshAll();
    };
window.addEventListener(ZTERM_TRANSFER_HUB_UPDATED_EVENT, handleUpdated);
return () => {
      window.removeEventListener(ZTERM_TRANSFER_HUB_UPDATED_EVENT, handleUpdated);
    };
})();
}, [open, refreshAll]);
const putPaths = useCallback(
    async (paths: string[]) => {
return (!fileHubApi || paths.length === 0) ? (() => { return; })() : (async () => {
setLoading(true);
setErrorText(null);
setStatusText(null);
try {
        for (const filePath of paths) {
          const res = await fileHubApi.put({
            filePath,
            targets: ['all'],
            route: 'auto',
            ...(selectedStorageId ? { device: selectedStorageId } : {}),
          });
          for (let __policyOnce11 = (!res.ok) ? 1 : 0; __policyOnce11-- > 0;) {
            setErrorText(res.error ?? `投放失败：${filePath}`);
            return;
          }
          setStatusText(`已投放到中转站：${filePath.split('/').pop() ?? filePath}`);
        }
        await refreshAll();
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
})();
},
    [fileHubApi, selectedStorageId, refreshAll],
  );
const handleSelectAndPut = async () => {
return (!fileHubApi) ? (() => { return; })() : (async () => {
const picked = await fileHubApi.selectFiles();
return (!picked.ok || picked.paths.length === 0) ? (() => { return; })() : (async () => {
await putPaths(picked.paths);
})();
})();
};
const handleDeliver = (payload: TransferHubDeliveryPayload, fileItem?: FileHubItem) => {
return (!hasActiveTarget) ? (() => {
      setErrorText('请先聚焦一个目标面板或远端应用。');
      return;
    })() : (() => {
const rule = resolveTransferHubDelivery(payload.kind);
const dispatched = DELIVERY_DISPATCH_TABLE[rule.deliveryAction]({
      payload,
      onDeliverText,
      onDeliverImage,
      onDeliverFile,
      fileItem,
    });
return (!dispatched) ? (() => {
      setErrorText('当前面板不支持投放该类型内容。');
      return;
    })() : (() => {
setErrorText(null);
setStatusText(`已触发：${rule.actionLabel}${activeTargetTitle ? ` → ${activeTargetTitle}` : ''}`);
})();
})();
};
return (!open) ? (() => { return null; })() : (() => {
return (
    <div
      data-testid="unified-transfer-hub-drawer"
      style={{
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
          borderRadius: 12,
          border: '1px solid rgba(148, 163, 184, 0.28)',
          background: 'rgba(15, 23, 42, 0.94)',
          backdropFilter: 'blur(16px)',
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
          color: '#f8fafc',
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
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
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
              收起
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
          {TRANSFER_HUB_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`unified-transfer-hub-tab-${tab.id}`}
              className={activeTab === tab.id ? 'mac-primary-button' : 'mac-secondary-button'}
              style={{ fontSize: 12, padding: '5px 6px', whiteSpace: 'nowrap' }}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label} ({tabCounts[tab.id]})
            </button>
          ))}
        </div>

        {statusText && (
          <div style={{ fontSize: 11, color: '#86efac', background: 'rgba(34,197,94,0.14)', padding: '5px 8px', borderRadius: 6 }}>
            {statusText}
          </div>
        )}
        {errorText && (
          <div style={{ fontSize: 11, color: '#fca5a5', background: 'rgba(239,68,68,0.14)', padding: '5px 8px', borderRadius: 6 }}>
            {errorText}
          </div>
        )}

        {activeTab === 'file' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {storageDevices.length > 1 ? (
                <select
                  data-testid="unified-transfer-hub-storage-select"
                  value={selectedStorageId}
                  onChange={(e) => setSelectedStorageId(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 11,
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid rgba(255,255,255,0.16)',
                    background: 'rgba(0,0,0,0.28)',
                    color: 'inherit',
                  }}
                >
                  {storageDevices.map((dev) => (
                    <option key={dev.deviceId} value={dev.deviceId}>
                      [{STORAGE_KIND_LABELS[dev.storageKind]}] {dev.displayName}
                    </option>
                  ))}
                </select>
              ) : (
                <div
                  data-testid="unified-transfer-hub-storage-pill"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 11,
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid rgba(255,255,255,0.14)',
                    background: 'rgba(255,255,255,0.05)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={activeShareDir}
                >
                  {activeStorage
                    ? `${activeStorage.displayName} · ${STORAGE_KIND_LABELS[activeStorage.storageKind]}`
                    : `未声明存储设备 · ${activeShareDir}`}
                </div>
              )}
              {onOpenSettings && (
                <button
                  type="button"
                  className="mac-secondary-button"
                  style={{ fontSize: 11, padding: '4px 8px', whiteSpace: 'nowrap' }}
                  onClick={onOpenSettings}
                >
                  设置
                </button>
              )}
            </div>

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
                const droppedPaths = Array.from(e.dataTransfer.files)
                  .map((f) => (f as File & { path?: string }).path)
                  .filter((p): p is string => typeof p === 'string' && p.length > 0);
                ((droppedPaths.length > 0) ? (() => {
                  void putPaths(droppedPaths);
                })() : undefined);
              }}
              style={{
                border: `1px dashed ${dragOver ? '#60a5fa' : 'rgba(255,255,255,0.24)'}`,
                borderRadius: 8,
                padding: '10px 12px',
                textAlign: 'center',
                background: dragOver ? 'rgba(96,165,250,0.14)' : 'rgba(255,255,255,0.03)',
              }}
            >
              <div style={{ fontSize: 11, opacity: 0.85, marginBottom: 6 }}>拖入文件上传到共享存储设备</div>
              <button
                type="button"
                className="mac-primary-button"
                style={{ fontSize: 11, padding: '4px 10px' }}
                onClick={() => void handleSelectAndPut()}
                disabled={loading}
              >
                {loading ? '处理中...' : '选择文件投放'}
              </button>
            </div>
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
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(255,255,255,0.04)',
                      cursor: 'grab',
                    }}
                  >
                    <div style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 72, overflow: 'hidden' }}>
                      {text}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 10, opacity: 0.62, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {entry.shared ? '全局' : '本机'} · {entry.sourceDevice}
                      </span>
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
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(255,255,255,0.04)',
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
                        background: 'rgba(0,0,0,0.32)',
                      }}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 10, opacity: 0.62, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {entry.shared ? '全局' : '本机'} · {entry.sourceDevice}
                      </span>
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
                    </div>
                  </div>
                );
              })
            )
          )}

          {activeTab === 'file' && (
            fileItems.length === 0 ? (
              <div style={{ fontSize: 12, opacity: 0.6, textAlign: 'center', padding: 20 }}>
                {loading ? '正在加载中转文件...' : '中转站暂无待取文件'}
              </div>
            ) : (
              fileItems.map((item) => {
                const payload: TransferHubDeliveryPayload = {
                  kind: 'file',
                  itemId: item.itemId,
                  fileName: item.fileName,
                  bytes: item.bytes,
                  hubRelPath: item.hubRelPath,
                  sourceDevice: item.sourceDevice,
                };
                const deliveryRule = resolveTransferHubDelivery('file');
                return (
                  <div
                    key={item.itemId}
                    draggable
                    data-testid={`unified-transfer-hub-item-${item.itemId}`}
                    onDragStart={(e) => setTransferDragData(e, payload, item.fileName)}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid rgba(255,255,255,0.12)',
                      background: 'rgba(255,255,255,0.04)',
                      cursor: 'grab',
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 500, wordBreak: 'break-all' }}>{item.fileName}</div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 10, opacity: 0.62, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {formatBytes(item.bytes)} · {item.sourceDevice}
                      </span>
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
                    </div>
                  </div>
                );
              })
            )
          )}
        </div>
      </aside>
    </div>
  );
})();
}
