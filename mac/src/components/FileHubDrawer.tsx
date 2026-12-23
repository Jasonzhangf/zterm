// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FILE_HUB_ROUTE_LABELS,
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  createDefaultAccountFileHubConfig,
  parseAccountFileHubConfig,
  resolveFileHubShareDir,
  type AccountFileHubConfig,
  type FileHubItem,
  type FileHubRoutePreference,
  type FileHubStorageDeviceOption,
  type FileHubStorageKind,
  type Host,
} from '@zterm/shared';

export interface FileHubDrawerProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings?: () => void;
  hosts?: readonly Host[];
}

function formatStorageKindBadge(kind: FileHubStorageKind): string {
return (kind === 'nas') ? (() => { return 'NAS'; })() : (kind === 'server') ? (() => { return '服务器存储'; })() : (() => {
return '自定义存储';
})();
}

function formatBytes(bytes: number): string {
return (!Number.isFinite(bytes) || bytes < 1024) ? (() => { return `${bytes} B`; })() : (bytes < 1024 * 1024) ? (() => { return `${(bytes / 1024).toFixed(1)} KB`; })() : (bytes < 1024 * 1024 * 1024) ? (() => { return `${(bytes / (1024 * 1024)).toFixed(1)} MB`; })() : (() => {
return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
})();
}

export function FileHubDrawer({ open, onClose, onOpenSettings, hosts = [] }: FileHubDrawerProps) {
const [items, setItems] = useState<FileHubItem[]>([]);
const [backendLabel, setBackendLabel] = useState<string>('');
const [hubConfig, setHubConfig] = useState<AccountFileHubConfig>(() => createDefaultAccountFileHubConfig());
const [remoteStorageDevices, setRemoteStorageDevices] = useState<FileHubStorageDeviceOption[]>([]);
const [selectedStorageId, setSelectedStorageId] = useState<string>('');
const [loading, setLoading] = useState(false);
const [busyId, setBusyId] = useState<string | null>(null);
const [routePref, setRoutePref] = useState<FileHubRoutePreference>('auto');
const [targetsText, setTargetsText] = useState('all');
const [messageText, setMessageText] = useState('');
const [agentText, setAgentText] = useState('');
const [dragOver, setDragOver] = useState(false);
const [statusText, setStatusText] = useState<string | null>(null);
const [errorText, setErrorText] = useState<string | null>(null);
const inFlightRef = useRef(false);
const loadedForOpenRef = useRef(false);
const hubApi = typeof window !== 'undefined' ? window.ztermMac?.fileHub : undefined;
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
const applyLoadedStorageState = useCallback(
    (nextConfig: AccountFileHubConfig, nextDevices: readonly FileHubStorageDeviceOption[]) => {
      setHubConfig(nextConfig);
      setRemoteStorageDevices([...nextDevices]);
      const preferredId =
        nextConfig.defaultStorageDeviceId
        ?? nextDevices[0]?.deviceId
        ?? '';
      ((preferredId) ? (() => {
        setSelectedStorageId((prev) => prev || preferredId);
      })() : undefined);
    },
    [],
  );
const refreshList = useCallback(async () => {
return (inFlightRef.current) ? (() => { return; })() : (!hubApi) ? (() => {
      setErrorText('当前环境未启用 Mac 文件中转站桥接。');
      return;
    })() : (async () => {
inFlightRef.current = true;
setLoading(true);
setErrorText(null);
try {
      const [listRes, storageRes, configRes] = await Promise.all([
        hubApi.list(),
        hubApi.storageList ? hubApi.storageList().catch(() => null) : Promise.resolve(null),
        hubApi.configGet ? hubApi.configGet().catch(() => null) : Promise.resolve(null),
      ]);
      for (let __policyOnce3 = (!listRes.ok) ? 1 : 0; __policyOnce3-- > 0;) {
        setErrorText(listRes.error ?? '读取中转站列表失败');
        return;
      }
      setItems((listRes.manifest?.items ?? []) as FileHubItem[]);
      let resolvedRootHint = listRes.rootDir ?? FILE_HUB_T2S_PHYSICAL_ROOT;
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
        applyLoadedStorageState(parsedConfig, nextDevices);
        ((!listRes.rootDir && parsedConfig.defaultStorageRoot) ? (() => {
          resolvedRootHint = resolveFileHubShareDir(parsedConfig.defaultStorageRoot, parsedConfig.shareDirName);
        })() : undefined);
      })() : undefined);
      setBackendLabel(
        listRes.backend === 'local-mount'
          ? `本地挂载 (${listRes.rootDir ?? '~/Mounts/t2s-nvme11/zterm-hub'})`
          : `远端存储通道 (${resolvedRootHint})`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
})();
}, [hubApi, applyLoadedStorageState]);
useEffect(() => {
return (!open) ? (() => {
      loadedForOpenRef.current = false;
      return;
    })() : (loadedForOpenRef.current) ? (() => { return; })() : (() => {
loadedForOpenRef.current = true;
void refreshList();
})();
}, [open, refreshList]);
const putPaths = useCallback(
    async (paths: string[]) => {
return (!hubApi || paths.length === 0) ? (() => { return; })() : (async () => {
setLoading(true);
setErrorText(null);
setStatusText(null);
const targets = targetsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
try {
        for (const filePath of paths) {
          const res = await hubApi.put({
            filePath,
            targets: targets.length > 0 ? targets : ['all'],
            route: routePref,
            ...(selectedStorageId ? { device: selectedStorageId } : {}),
            message: messageText.trim() || undefined,
            agent: agentText.trim() || undefined,
          });
          for (let __policyOnce5 = (!res.ok) ? 1 : 0; __policyOnce5-- > 0;) {
            setErrorText(res.error ?? `投放失败：${filePath}`);
            return;
          }
          setStatusText(`已通过 ${res.routePlan?.label ?? routePref} 投放：${filePath.split('/').pop() ?? filePath}`);
        }
        await refreshList();
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
})();
},
    [hubApi, targetsText, routePref, selectedStorageId, messageText, agentText, refreshList],
  );
const handleSelectAndPut = async () => {
return (!hubApi) ? (() => { return; })() : (async () => {
const picked = await hubApi.selectFiles();
return (!picked.ok || picked.paths.length === 0) ? (() => { return; })() : (async () => {
await putPaths(picked.paths);
})();
})();
};
const handlePull = async (itemId: string) => {
return (!hubApi) ? (() => { return; })() : (async () => {
setBusyId(itemId);
setErrorText(null);
setStatusText(null);
try {
      const res = await hubApi.get({ itemId });
      for (let __policyOnce6 = (!res.ok) ? 1 : 0; __policyOnce6-- > 0;) {
        setErrorText(res.error ?? '拉取失败');
        return;
      }
      setStatusText(`已同步到本地：${res.localPath ?? '~/Downloads/zterm/'}`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
})();
};
const handleRemove = async (itemId: string) => {
return (!hubApi) ? (() => { return; })() : (async () => {
setBusyId(itemId);
setErrorText(null);
try {
      const res = await hubApi.rm({ itemId });
      for (let __policyOnce7 = (!res.ok) ? 1 : 0; __policyOnce7-- > 0;) {
        setErrorText(res.error ?? '移除失败');
        return;
      }
      await refreshList();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
})();
};
return (!open) ? (() => { return null; })() : (() => {
return (
    <div
      className="mac-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="文件中转站"
      data-testid="mac-file-hub-drawer"
    >
      <div className="mac-modal-panel" style={{ width: 640, maxWidth: '92vw', maxHeight: '84vh', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>跨端文件中转站 (File Hub)</h3>
            <div style={{ fontSize: 12, opacity: 0.72, marginTop: 2 }}>
              {activeStorage
                ? `${activeStorage.displayName} [${formatStorageKindBadge(activeStorage.storageKind)}] · 共享目录 ${activeShareDir}`
                : (backendLabel || `默认共享目录 ${activeShareDir} · 自动选择最佳链路`)}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              data-testid="mac-file-hub-open-settings"
              className="mac-secondary-button"
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => {
                onClose();
                onOpenSettings?.();
              }}
            >
              设置
            </button>
            <button
              type="button"
              data-testid="mac-file-hub-refresh-btn"
              className="mac-secondary-button"
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => void refreshList()}
              disabled={loading}
            >
              刷新共享文件
            </button>
            <button type="button" className="mac-secondary-button" style={{ whiteSpace: 'nowrap' }} onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span>共享存储设备</span>
            {storageDevices.length > 1 ? (
              <select
                data-testid="mac-file-hub-storage-select"
                value={selectedStorageId}
                onChange={(e) => setSelectedStorageId(e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
              >
                {storageDevices.map((dev) => {
                  const badge = formatStorageKindBadge(dev.storageKind);
                  const shareDir = resolveFileHubShareDir(dev.defaultRootPath, dev.shareDirName || FILE_HUB_SHARE_DIR_NAME);
                  return (
                    <option key={dev.deviceId} value={dev.deviceId}>
                      [存储设备 · {badge}] {dev.displayName} ({shareDir})
                    </option>
                  );
                })}
              </select>
            ) : (
              <div
                data-testid="mac-file-hub-storage-pill"
                style={{
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid rgba(255,255,255,0.16)',
                  background: 'rgba(255,255,255,0.05)',
                  fontSize: 12,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeStorage
                  ? `[存储 · ${formatStorageKindBadge(activeStorage.storageKind)}] ${activeStorage.displayName}`
                  : `尚未标注存储设备（默认 ${activeShareDir}）`}
              </div>
            )}
          </div>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            链路策略
            <select
              data-testid="mac-file-hub-route-select"
              value={routePref}
              onChange={(e) => setRoutePref(e.target.value as FileHubRoutePreference)}
              style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
            >
              <option value="auto">自动最佳链路（单端直传 / 多端共享存储）</option>
              <option value="hub">共享存储 (Hub share/)</option>
              <option value="direct">强制直传远端 (LAN / Tailscale)</option>
              <option value="t2s">兼容：T2S 中转站</option>
            </select>
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            目标设备 (逗号分隔或 all)
            <input
              type="text"
              value={targetsText}
              onChange={(e) => setTargetsText(e.target.value)}
              placeholder="all / macbookair,claw"
              style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
            />
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            附言 / 通知 Agent（可选）
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder="附言：最新构建包"
                style={{ flex: 1, minWidth: 0, padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
              />
              <input
                type="text"
                value={agentText}
                onChange={(e) => setAgentText(e.target.value)}
                placeholder="@claw"
                style={{ width: 96, padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
              />
            </div>
          </label>
        </div>

        <div
          data-testid="mac-file-hub-dropzone"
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
            border: `1px dashed ${dragOver ? '#60a5fa' : 'rgba(255,255,255,0.25)'}`,
            borderRadius: 8,
            padding: '14px 16px',
            textAlign: 'center',
            background: dragOver ? 'rgba(96,165,250,0.12)' : 'rgba(255,255,255,0.03)',
          }}
        >
          <div style={{ fontSize: 13, marginBottom: 8 }}>将本地文件拖入此处，或点击下方按钮投放到中转站</div>
          <button type="button" className="mac-primary-button" onClick={() => void handleSelectAndPut()} disabled={loading}>
            {loading ? '处理中...' : '选择文件投放'}
          </button>
        </div>

        {statusText && (
          <div style={{ fontSize: 12, color: '#86efac', background: 'rgba(34,197,94,0.12)', padding: '6px 10px', borderRadius: 6 }}>
            {statusText}
          </div>
        )}
        {errorText && (
          <div style={{ fontSize: 12, color: '#fca5a5', background: 'rgba(239,68,68,0.12)', padding: '6px 10px', borderRadius: 6 }}>
            {errorText}
          </div>
        )}

        <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 160 }}>
          {items.length === 0 ? (
            <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center', padding: 24 }}>
              {loading ? '正在加载中转站清单...' : '中转站暂无待取文件'}
            </div>
          ) : (
            items.map((item) => {
              const routeLabel = FILE_HUB_ROUTE_LABELS[item.route] ?? item.route;
              return (
                <div
                  key={item.itemId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(255,255,255,0.1)',
                    background: 'rgba(255,255,255,0.03)',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.fileName}
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.72, marginTop: 2 }}>
                      {formatBytes(item.bytes)} · 来自 {item.sourceDevice} · 目标 {item.targetDevices.join(',')} · {routeLabel}
                      {item.message ? ` · "${item.message}"` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="mac-primary-button"
                      onClick={() => void handlePull(item.itemId)}
                      disabled={busyId === item.itemId}
                    >
                      {busyId === item.itemId ? '同步中...' : '同步到本地'}
                    </button>
                    <button
                      type="button"
                      className="mac-secondary-button"
                      onClick={() => void handleRemove(item.itemId)}
                      disabled={busyId === item.itemId}
                    >
                      移除
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
})();
}
