import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_FILE_HUB_TTL_MS,
  FILE_HUB_BEST_ROUTE_CHIP,
  FILE_HUB_BEST_ROUTE_TABLE,
  FILE_HUB_MANIFEST_NAME,
  FILE_HUB_ROUTE_LABELS,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  upsertFileHubManifestItem,
  type FileHubItem,
  type FileHubManifest,
  type FileHubRoutePreference,
} from '@zterm/shared';
import { FILE_TRANSFER_WIRE_CHUNK_BYTES } from '@zterm/shared/protocol';
import type { Host } from '../lib/types';
import {
  isAndroidShareIntentSupported,
  ShareIntent,
  type SharedInboxItem,
  type SharedIntentPayload,
} from '../plugins/ShareIntentPlugin';
import { StoragePermissionPlugin } from '../plugins/StoragePermissionPlugin';

export interface FileHubDrawerProps {
  open: boolean;
  hosts: readonly Host[];
  initialSharedPayload?: SharedIntentPayload | null;
  onConsumeInitialShared?: () => void;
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
  return host.name.toLowerCase().includes('t2s') || host.id.toLowerCase() === 't2s';
}

function resolveHubRootForHost(host: Host): string {
  if (isT2sHost(host)) return FILE_HUB_T2S_PHYSICAL_ROOT;
  return '~/Mounts/t2s-nvme11/zterm-hub';
}

function resolveHostWsUrl(host: Host): string {
  return `ws://${host.bridgeHost}:${host.bridgePort}`;
}

async function withDaemonWs<T>(
  host: Host,
  fn: (ws: WebSocket, sendAndWait: <R = Record<string, unknown>>(payload: Record<string, unknown>, expectType: string | string[]) => Promise<R>) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(resolveHostWsUrl(host));
    let settled = false;
    const listeners = new Set<(msg: Record<string, unknown>) => void>();
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.close();
        rejectPromise(new Error(`连接 ${host.name} 超时`));
      }
    }, 30_000);

    const sendAndWait = <R = Record<string, unknown>>(
      payload: Record<string, unknown>,
      expectType: string | string[],
    ): Promise<R> => {
      const expected = Array.isArray(expectType) ? expectType : [expectType];
      return new Promise<R>((res, rej) => {
        const msgTimer = setTimeout(() => {
          listeners.delete(onMsg);
          rej(new Error(`等待 ${expected.join('/')} 响应超时`));
        }, 30_000);
        const onMsg = (msg: Record<string, unknown>) => {
          const msgType = typeof msg.type === 'string' ? msg.type : '';
          if (msgType === 'error' || msgType === 'file-transfer-error') {
            clearTimeout(msgTimer);
            listeners.delete(onMsg);
            rej(new Error(String(msg.message ?? msg.error ?? '远端返回错误')));
            return;
          }
          if (expected.includes(msgType)) {
            clearTimeout(msgTimer);
            listeners.delete(onMsg);
            res(msg as R);
          }
        };
        listeners.add(onMsg);
        ws.send(JSON.stringify(payload));
      });
    };

    ws.onopen = async () => {
      try {
        await sendAndWait({ type: 'auth', token: host.authToken }, ['auth-ok', 'authenticated']);
        const out = await fn(ws, sendAndWait);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          ws.close();
          resolvePromise(out);
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          ws.close();
          rejectPromise(err instanceof Error ? err : new Error(String(err)));
        }
      }
    };

    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
        for (const l of [...listeners]) {
          l(parsed);
        }
      } catch {
        // ignore non-JSON
      }
    };

    ws.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectPromise(new Error(`无法连接到 ${host.name} (${resolveHostWsUrl(host)})`));
      }
    };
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

async function downloadRemoteBytes(
  sendAndWait: <R = Record<string, unknown>>(payload: Record<string, unknown>, expectType: string | string[]) => Promise<R>,
  remotePath: string,
): Promise<Uint8Array> {
  const transferId = `hub-dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (true) {
    const resp = await sendAndWait<{
      type: string;
      data?: string;
      eof?: boolean;
      size?: number;
    }>(
      {
        type: 'file-download-request',
        transferId,
        remotePath,
        offset,
        length: 256 * 1024,
      },
      ['file-download-chunk', 'file-download-data'],
    );
    if (resp.data) {
      const part = base64ToUint8(resp.data);
      chunks.push(part);
      offset += part.length;
    }
    if (resp.eof || !resp.data) break;
  }
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }
  return merged;
}

async function uploadRemoteChunks(
  sendAndWait: <R = Record<string, unknown>>(payload: Record<string, unknown>, expectType: string | string[]) => Promise<R>,
  remoteDir: string,
  fileName: string,
  totalBytes: number,
  readSlice: (offset: number, length: number) => Promise<string>,
): Promise<string> {
  const transferId = `hub-ul-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  await sendAndWait(
    {
      type: 'file-upload-init',
      transferId,
      remoteDir,
      fileName,
      totalBytes,
      overwrite: true,
    },
    ['file-upload-ready', 'file-upload-ack'],
  );

  let offset = 0;
  let chunkIndex = 0;
  while (offset < totalBytes || (totalBytes === 0 && chunkIndex === 0)) {
    const length = Math.min(FILE_TRANSFER_WIRE_CHUNK_BYTES, Math.max(0, totalBytes - offset));
    const dataBase64 = totalBytes === 0 ? '' : await readSlice(offset, length);
    await sendAndWait(
      {
        type: 'file-upload-chunk',
        transferId,
        chunkIndex,
        offset,
        data: dataBase64,
      },
      ['file-upload-progress', 'file-upload-ack'],
    );
    if (totalBytes === 0) break;
    offset += length;
    chunkIndex += 1;
  }

  const done = await sendAndWait<{ remotePath?: string }>(
    {
      type: 'file-upload-complete',
      transferId,
    },
    'file-upload-complete',
  );
  return done.remotePath ?? `${remoteDir}/${fileName}`;
}

export function FileHubDrawer({
  open,
  hosts,
  initialSharedPayload,
  onConsumeInitialShared,
  onClose,
}: FileHubDrawerProps) {
  const defaultHost = useMemo(() => hosts.find(isT2sHost) ?? hosts[0] ?? null, [hosts]);
  const [selectedHostId, setSelectedHostId] = useState<string>(() => defaultHost?.id ?? '');
  const activeHost = useMemo(
    () => hosts.find((h) => h.id === selectedHostId) ?? defaultHost,
    [hosts, selectedHostId, defaultHost],
  );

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

  useEffect(() => {
    if (!selectedHostId && defaultHost) {
      setSelectedHostId(defaultHost.id);
    }
  }, [defaultHost, selectedHostId]);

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

  const refreshList = useCallback(async () => {
    if (!activeHost) {
      setErrorText('请先在连接列表添加至少一台主机（推荐 T2S）。');
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const hubRoot = resolveHubRootForHost(activeHost);
      const manifest = await withDaemonWs<FileHubManifest | null>(activeHost, async (_ws, sendAndWait) => {
        try {
          const bytes = await downloadRemoteBytes(sendAndWait, `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`);
          const parsed = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
          return pruneExpiredFileHubManifest(parsed);
        } catch {
          return null;
        }
      });
      setItems([...(manifest?.items ?? [])]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [activeHost]);

  useEffect(() => {
    if (open && activeHost) {
      void refreshList();
    }
  }, [open, activeHost, refreshList]);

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
    setUploading(true);
    setErrorText(null);
    setStatusText(null);
    const targets = targetsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const normalizedTargets = targets.length > 0 ? targets : ['*'];
    const singleOnline = normalizedTargets.length === 1 && normalizedTargets[0] !== '*';

    const routePlan = FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
      preference: routePref,
      targetScope: singleOnline ? 'single-online' : 'multi-or-offline',
      t2sAvailable: true,
      directPath: /^100\./.test(activeHost.bridgeHost) ? 'tailscale' : 'lan',
    });

    try {
      const hubRoot = resolveHubRootForHost(activeHost);
      await withDaemonWs(activeHost, async (_ws, sendAndWait) => {
        let manifest: FileHubManifest | null = null;
        if (routePlan.usesT2sHub) {
          try {
            const bytes = await downloadRemoteBytes(sendAndWait, `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`);
            manifest = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
          } catch {
            manifest = null;
          }
        }

        for (const staged of stagedFiles) {
          const nowMs = Date.now();
          const itemId = `hub-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
          const remoteDir = routePlan.usesT2sHub ? `${hubRoot}/items/${itemId}` : '~/Downloads/zterm';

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

          const uploadedPath = await uploadRemoteChunks(
            sendAndWait,
            remoteDir,
            staged.fileName,
            staged.bytes,
            readSlice,
          );

          if (routePlan.usesT2sHub) {
            const newItem: FileHubItem = {
              itemId,
              fileName: staged.fileName,
              bytes: staged.bytes,
              sha256: '',
              sourceDevice: 'Android',
              targetDevices: normalizedTargets,
              route: routePlan.route,
              storageKind: 't2s-hub',
              hubRelPath: `items/${itemId}/${staged.fileName}`,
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
          await uploadRemoteChunks(
            sendAndWait,
            hubRoot,
            FILE_HUB_MANIFEST_NAME,
            encoded.length,
            async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
          );
          setItems([...manifest.items]);
          setStatusText(`已通过 ${routePlan.label} 投放 ${stagedFiles.length} 个文件至中转站`);
        }
      });

      setStagedFiles([]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handlePullItem = async (item: FileHubItem) => {
    if (!activeHost || !item.hubRelPath) return;
    setBusyId(item.itemId);
    setErrorText(null);
    setStatusText(null);
    try {
      const hubRoot = resolveHubRootForHost(activeHost);
      const bytes = await withDaemonWs(activeHost, (_ws, sendAndWait) =>
        downloadRemoteBytes(sendAndWait, `${hubRoot}/${item.hubRelPath}`),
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

  const handleRemoveItem = async (item: FileHubItem) => {
    if (!activeHost) return;
    setBusyId(item.itemId);
    setErrorText(null);
    try {
      const hubRoot = resolveHubRootForHost(activeHost);
      await withDaemonWs(activeHost, async (_ws, sendAndWait) => {
        const bytes = await downloadRemoteBytes(sendAndWait, `${hubRoot}/${FILE_HUB_MANIFEST_NAME}`);
        const manifest = JSON.parse(new TextDecoder().decode(bytes)) as FileHubManifest;
        const updated = removeFileHubManifestItem(manifest, item.itemId);
        const encoded = new TextEncoder().encode(`${JSON.stringify(updated, null, 2)}\n`);
        await uploadRemoteChunks(
          sendAndWait,
          hubRoot,
          FILE_HUB_MANIFEST_NAME,
          encoded.length,
          async (offset, length) => uint8ToBase64(encoded.subarray(offset, offset + length)),
        );
        setItems([...updated.items]);
      });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  if (!open) return null;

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
            <div style={{ fontSize: 16, fontWeight: 700 }}>跨端文件中转站 (T2S Hub)</div>
            <div style={{ fontSize: 12, opacity: 0.72 }}>
              支持从其它 App「分享」到 ZTerm 一键投放或接收
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => void refreshList()} disabled={loading} style={{ padding: '6px 10px', borderRadius: 8 }}>
              刷新
            </button>
            <button type="button" onClick={onClose} style={{ padding: '6px 10px', borderRadius: 8 }}>
              关闭
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            中转网关主机
            <select
              value={activeHost?.id ?? ''}
              onChange={(e) => setSelectedHostId(e.target.value)}
              style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(0,0,0,0.25)', color: 'inherit' }}
            >
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name} ({h.bridgeHost})
                </option>
              ))}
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
                <div style={{ display: 'flex', gap: 6 }}>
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
