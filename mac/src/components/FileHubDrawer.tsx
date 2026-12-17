import { useCallback, useEffect, useState } from 'react';
import { FILE_HUB_ROUTE_LABELS, type FileHubItem, type FileHubRoutePreference } from '@zterm/shared';

export interface FileHubDrawerProps {
  open: boolean;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function FileHubDrawer({ open, onClose }: FileHubDrawerProps) {
  const [items, setItems] = useState<FileHubItem[]>([]);
  const [backendLabel, setBackendLabel] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [routePref, setRoutePref] = useState<FileHubRoutePreference>('auto');
  const [targetsText, setTargetsText] = useState('all');
  const [messageText, setMessageText] = useState('');
  const [agentText, setAgentText] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const hubApi = typeof window !== 'undefined' ? window.ztermMac?.fileHub : undefined;

  const refreshList = useCallback(async () => {
    if (!hubApi) {
      setErrorText('当前环境未启用 Mac 文件中转站桥接。');
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const res = await hubApi.list();
      if (!res.ok) {
        setErrorText(res.error ?? '读取中转站列表失败');
        return;
      }
      setItems((res.manifest?.items ?? []) as FileHubItem[]);
      setBackendLabel(res.backend === 'local-mount' ? 'T2S 本地挂载 (~/Mounts/t2s-nvme11/zterm-hub)' : 'T2S 远端通道');
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [hubApi]);

  useEffect(() => {
    if (open) {
      void refreshList();
    }
  }, [open, refreshList]);

  const putPaths = useCallback(
    async (paths: string[]) => {
      if (!hubApi || paths.length === 0) return;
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
            message: messageText.trim() || undefined,
            agent: agentText.trim() || undefined,
          });
          if (!res.ok) {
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
    },
    [hubApi, targetsText, routePref, messageText, agentText, refreshList],
  );

  const handleSelectAndPut = async () => {
    if (!hubApi) return;
    const picked = await hubApi.selectFiles();
    if (!picked.ok || picked.paths.length === 0) return;
    await putPaths(picked.paths);
  };

  const handlePull = async (itemId: string) => {
    if (!hubApi) return;
    setBusyId(itemId);
    setErrorText(null);
    setStatusText(null);
    try {
      const res = await hubApi.get({ itemId });
      if (!res.ok) {
        setErrorText(res.error ?? '拉取失败');
        return;
      }
      setStatusText(`已同步到本地：${res.localPath ?? '~/Downloads/zterm/'}`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (itemId: string) => {
    if (!hubApi) return;
    setBusyId(itemId);
    setErrorText(null);
    try {
      const res = await hubApi.rm({ itemId });
      if (!res.ok) {
        setErrorText(res.error ?? '移除失败');
        return;
      }
      await refreshList();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  if (!open) return null;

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
            <h3 style={{ margin: 0, fontSize: 16 }}>跨端文件中转站 (T2S Hub)</h3>
            <div style={{ fontSize: 12, opacity: 0.72, marginTop: 2 }}>
              {backendLabel || 'T2S 根目录 zterm-hub/ · 自动选择最佳链路'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="mac-secondary-button" onClick={() => void refreshList()} disabled={loading}>
              刷新
            </button>
            <button type="button" className="mac-secondary-button" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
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
            链路策略
            <select
              value={routePref}
              onChange={(e) => setRoutePref(e.target.value as FileHubRoutePreference)}
              style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
            >
              <option value="auto">自动最佳链路（单端直传 / 多端 T2S）</option>
              <option value="direct">强制直传远端 (LAN / Tailscale)</option>
              <option value="t2s">强制落地 T2S 中转站</option>
            </select>
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            附言（可选）
            <input
              type="text"
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="例如：最新构建包 / 设计稿"
              style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
            />
          </label>
          <label style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
            通知 Agent（可选）
            <input
              type="text"
              value={agentText}
              onChange={(e) => setAgentText(e.target.value)}
              placeholder="例如：@claw"
              style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
            />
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
            if (droppedPaths.length > 0) {
              void putPaths(droppedPaths);
            }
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
}
