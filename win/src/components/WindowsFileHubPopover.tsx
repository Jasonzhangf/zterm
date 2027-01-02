import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_DIRECT_INBOX_DIR,
  decideHubTargetSendMode,
  formatFileHubBytes,
  formatFileHubShortTime,
  type FileHubItem,
} from '@zterm/shared';

export interface WindowsHubInboxItem {
  readonly fileName: string;
  readonly localPath: string;
  readonly bytes: number;
  readonly arrivedAtMs: number;
}

export interface WindowsHubTargetOption {
  readonly id: string;
  readonly label: string;
  readonly online: boolean;
  readonly isHub?: boolean;
}

export interface WindowsFileHubBridgeApi {
  selectFiles?: () => Promise<{ ok: boolean; paths: string[]; canceled?: boolean; error?: string }>;
  list?: () => Promise<{ ok: boolean; manifest?: { items?: FileHubItem[] }; error?: string }>;
  put?: (payload: { filePath: string; targets?: string[]; route?: 'auto' | 'direct' | 'hub' | 't2s' }) => Promise<{ ok: boolean; error?: string }>;
  get?: (payload: { itemId: string; outDir?: string }) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
  rm?: (payload: { itemId: string }) => Promise<{ ok: boolean; error?: string }>;
  revealPath?: (localPath: string) => Promise<{ ok: boolean; error?: string }>;
  openPath?: (localPath: string) => Promise<{ ok: boolean; error?: string }>;
  getPathForFile?: (file: File) => string;
  stageDrop?: (paths: string[]) => Promise<{ ok: boolean; count: number }>;
  recentInbox?: () => Promise<{ ok: boolean; items: WindowsHubInboxItem[] }>;
  toggleOrb?: () => Promise<{ ok: boolean; visible: boolean }>;
  togglePopover?: () => Promise<{ ok: boolean }>;
  clearBadge?: () => Promise<{ ok: boolean }>;
  onStagedDrop?: (listener: (payload: { paths: string[] }) => void) => () => void;
  onInboxArrived?: (listener: (payload: { items: WindowsHubInboxItem[] }) => void) => () => void;
}

function getWindowsHubApi(): WindowsFileHubBridgeApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { ztermWindows?: { fileHub?: WindowsFileHubBridgeApi } }).ztermWindows?.fileHub;
}

const SURFACE_BG = 'var(--design-background, var(--shell-panelBg))';
const CARD_BG = 'var(--design-surface-raised, var(--shell-panelSurface))';
const FIELD_BG = 'var(--design-surface, var(--shell-panelBg))';
const ACTIVE_BG = 'var(--design-selected-strong, var(--shell-panelActive))';
const BORDER_COLOR = 'var(--design-outline, color-mix(in srgb, var(--shell-panelMuted) 28%, transparent))';
const BORDER_STRONG = 'var(--design-outline-strong, color-mix(in srgb, var(--shell-panelMuted) 44%, transparent))';
const TEXT_COLOR = 'var(--design-text, var(--shell-panelText))';
const MUTED_COLOR = 'var(--design-text-muted, var(--shell-panelMuted))';
const SUCCESS_COLOR = 'var(--design-success, var(--status-ok))';
const DANGER_COLOR = 'var(--design-danger, var(--status-err))';
const NEUTRAL_COLOR = 'var(--design-neutral, var(--shell-panelMuted))';

const secondaryBtnStyle = {
  minHeight: 28,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${BORDER_STRONG}`,
  background: FIELD_BG,
  color: TEXT_COLOR,
  fontSize: 11,
  cursor: 'pointer' as const,
  whiteSpace: 'nowrap' as const,
  flexShrink: 0,
};

export interface WindowsFileHubPopoverProps {
  readonly peerTargets?: readonly WindowsHubTargetOption[];
  readonly onClose?: () => void;
}

export function WindowsFileHubPopover({
  peerTargets = [],
  onClose,
}: WindowsFileHubPopoverProps) {
  const api = getWindowsHubApi();
  const [items, setItems] = useState<FileHubItem[]>([]);
  const [recentInbox, setRecentInbox] = useState<WindowsHubInboxItem[]>([]);
  const [pendingPaths, setPendingPaths] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const targets: WindowsHubTargetOption[] = [
    { id: 'all', label: '中转站', online: true, isHub: true },
    ...peerTargets,
  ];

  const refresh = useCallback(async () => {
    if (!api?.list) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await api.list();
      if (res.ok && Array.isArray(res.manifest?.items)) {
        setItems(res.manifest.items);
      } else if (!res.ok) {
        setErrorText(res.error || '读取中转站失败');
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [api]);

  useEffect(() => {
    void api?.clearBadge?.();
    void api?.recentInbox?.().then((res) => {
      if (res.ok && Array.isArray(res.items)) setRecentInbox(res.items);
    }).catch(() => undefined);
    void refresh();
    const unsubInbox = api?.onInboxArrived?.((payload) => {
      if (Array.isArray(payload.items)) setRecentInbox(payload.items);
    });
    const unsubDrop = api?.onStagedDrop?.((payload) => {
      if (Array.isArray(payload.paths) && payload.paths.length > 0) {
        setPendingPaths(payload.paths);
      }
    });
    return () => {
      unsubInbox?.();
      unsubDrop?.();
    };
  }, [api, refresh]);

  const handleSelectFiles = async () => {
    if (!api?.selectFiles) return;
    const picked = await api.selectFiles();
    if (picked.ok && picked.paths.length > 0) {
      setPendingPaths(picked.paths);
    }
  };

  const handleSendToTarget = async (target: WindowsHubTargetOption) => {
    if (!api?.put || pendingPaths.length === 0) return;
    const paths = pendingPaths;
    setPendingPaths([]);
    setBusy(true);
    setErrorText(null);
    const decision = decideHubTargetSendMode({
      isHubTarget: Boolean(target.isHub) || target.id === 'all',
      targetOnline: target.online,
      hasDirectHost: !target.isHub && target.id !== 'all',
    });
    const route = decision.mode === 'direct-peer-host' ? 'direct' : 'hub';
    const targetIds = target.isHub || target.id === 'all' ? ['all'] : [target.id];
    try {
      for (let i = 0; i < paths.length; i += 1) {
        const filePath = paths[i]!;
        const name = filePath.split(/[/\\]/).pop() || filePath;
        setStatusText(`正在发送 (${i + 1}/${paths.length})：${name}`);
        const res = await api.put({ filePath, targets: targetIds, route });
        if (!res.ok) {
          setErrorText(res.error || `发送失败：${name}`);
          return;
        }
      }
      setStatusText(
        route === 'direct'
          ? `已直传 ${paths.length} 项至 ${target.label}（${DEFAULT_DIRECT_INBOX_DIR}）`
          : decision.fallbackFromOffline
            ? `${target.label} 当前离线，已暂存中转站`
            : `已发 ${paths.length} 项到中转站`,
      );
      await refresh();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePull = async (item: FileHubItem, openAfter: boolean) => {
    if (!api?.get) return;
    setBusy(true);
    setErrorText(null);
    setStatusText(`正在拉取 ${item.fileName}...`);
    try {
      const res = await api.get({ itemId: item.itemId });
      if (!res.ok) {
        setErrorText(res.error || `拉取失败：${item.fileName}`);
        return;
      }
      setStatusText(`已保存：${res.localPath || item.fileName}`);
      if (openAfter && res.localPath && api.openPath) {
        await api.openPath(res.localPath);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (item: FileHubItem) => {
    if (!api?.rm) return;
    setBusy(true);
    try {
      const res = await api.rm({ itemId: item.itemId });
      if (!res.ok) setErrorText(res.error || '删除失败');
      else await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="windows-hub-popover"
      style={{
        width: '100%',
        height: '100%',
        maxWidth: '100%',
        overflow: 'hidden',
        background: SURFACE_BG,
        color: TEXT_COLOR,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 12,
        boxSizing: 'border-box',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, minWidth: 0 }}>
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 650 }}>中转站</h3>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void refresh()}
            style={secondaryBtnStyle}
          >
            刷新
          </button>
          <button
            type="button"
            onClick={() => (onClose ? onClose() : window.close())}
            style={secondaryBtnStyle}
          >
            关闭
          </button>
        </div>
      </div>

      {recentInbox.length > 0 ? (
        <div
          data-testid="windows-hub-recent-inbox"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '8px 10px',
            borderRadius: 7,
            background: CARD_BG,
            border: `1px solid ${BORDER_COLOR}`,
            minWidth: 0,
            boxSizing: 'border-box',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, color: SUCCESS_COLOR }}>
            刚刚直传到达 ({recentInbox.length})
          </div>
          {recentInbox.slice(0, 3).map((entry) => (
            <div key={`${entry.localPath}-${entry.arrivedAtMs}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 12, minWidth: 0 }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.fileName}</span>
              <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => void api?.openPath?.(entry.localPath)}
                  style={{ ...secondaryBtnStyle, minHeight: 24, padding: '0 6px' }}
                >
                  打开
                </button>
                <button
                  type="button"
                  onClick={() => void api?.revealPath?.(entry.localPath)}
                  style={{ ...secondaryBtnStyle, minHeight: 24, padding: '0 6px' }}
                >
                  显示
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div
        data-testid="windows-hub-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const dropped = Array.from(e.dataTransfer.files)
            .map((f) => (api?.getPathForFile ? api.getPathForFile(f) : ((f as File & { path?: string }).path || '')))
            .filter(Boolean);
          if (dropped.length > 0) setPendingPaths(dropped);
        }}
        style={{
          border: `1px solid ${dragOver ? BORDER_STRONG : BORDER_COLOR}`,
          borderRadius: 7,
          padding: 10,
          background: dragOver ? ACTIVE_BG : CARD_BG,
          textAlign: 'center',
          boxSizing: 'border-box',
        }}
      >
        <button
          type="button"
          data-testid="windows-hub-select-btn"
          disabled={busy}
          onClick={() => void handleSelectFiles()}
          style={{
            minHeight: 34,
            padding: '0 14px',
            borderRadius: 6,
            border: `1px solid ${BORDER_STRONG}`,
            background: ACTIVE_BG,
            color: TEXT_COLOR,
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          选择文件发送
        </button>
        <div style={{ fontSize: 11, color: MUTED_COLOR, marginTop: 6 }}>
          拖入文件或点击选择，点一下目标立即发送
        </div>
      </div>

      {pendingPaths.length > 0 ? (
        <div
          data-testid="windows-hub-target-bar"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '10px 12px',
            borderRadius: 7,
            background: CARD_BG,
            border: `1px solid ${BORDER_COLOR}`,
            minWidth: 0,
            boxSizing: 'border-box',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, minWidth: 0 }}>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>已选 {pendingPaths.length} 个文件，点一下发送</span>
            <button
              type="button"
              onClick={() => setPendingPaths([])}
              style={{ ...secondaryBtnStyle, minHeight: 24 }}
            >
              取消
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, minWidth: 0, maxWidth: '100%' }}>
            {targets.map((target) => {
              const isHub = Boolean(target.isHub);
              return (
                <button
                  key={target.id}
                  type="button"
                  data-testid={`windows-hub-target-${target.id}`}
                  disabled={busy}
                  onClick={() => void handleSendToTarget(target)}
                  style={{
                    minHeight: 32,
                    maxWidth: '100%',
                    minWidth: 0,
                    overflow: 'hidden',
                    padding: '0 12px',
                    borderRadius: 999,
                    border: `1px solid ${BORDER_STRONG}`,
                    background: FIELD_BG,
                    color: TEXT_COLOR,
                    fontSize: 12,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {isHub ? null : (
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 999,
                        flexShrink: 0,
                        background: target.online ? SUCCESS_COLOR : NEUTRAL_COLOR,
                      }}
                    />
                  )}
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{target.label}</span>
                  {isHub ? <span style={{ fontSize: 11, color: MUTED_COLOR, fontWeight: 500, flexShrink: 0 }}>对方自拉</span> : null}
                  {!isHub && !target.online ? <span style={{ fontSize: 11, color: MUTED_COLOR, fontWeight: 500, flexShrink: 0 }}>离线</span> : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {statusText ? (
        <div data-testid="windows-hub-status" style={{ fontSize: 12, color: SUCCESS_COLOR, padding: '4px 8px', borderRadius: 6, background: CARD_BG, border: `1px solid ${BORDER_COLOR}`, wordBreak: 'break-word' }}>
          {statusText}
        </div>
      ) : null}
      {errorText ? (
        <div data-testid="windows-hub-error" style={{ fontSize: 12, color: DANGER_COLOR, padding: '4px 8px', borderRadius: 6, background: CARD_BG, border: `1px solid ${BORDER_COLOR}`, wordBreak: 'break-word' }}>
          {errorText}
        </div>
      ) : null}

      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', display: 'flex', flexDirection: 'column', gap: 6, minHeight: 80, minWidth: 0 }}>
        {items.length === 0 ? (
          <div style={{ fontSize: 12, color: MUTED_COLOR, textAlign: 'center', padding: 18 }}>
            暂无中转站文件
          </div>
        ) : items.map((item) => (
          <div
            key={item.itemId}
            data-testid={`windows-hub-item-${item.itemId}`}
            style={{
              padding: '8px 10px',
              borderRadius: 7,
              background: CARD_BG,
              border: `1px solid ${BORDER_COLOR}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              minWidth: 0,
              boxSizing: 'border-box',
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {item.fileName}
            </div>
            <div style={{ fontSize: 11, color: MUTED_COLOR, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {`${formatFileHubBytes(item.bytes)} · ${item.sourceDevice} · ${formatFileHubShortTime(item.createdAt)}`}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePull(item, true)}
                style={{ ...secondaryBtnStyle, minHeight: 26, background: ACTIVE_BG }}
              >
                拉取并打开
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePull(item, false)}
                style={{ ...secondaryBtnStyle, minHeight: 26 }}
              >
                仅拉取
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete(item)}
                style={{ ...secondaryBtnStyle, minHeight: 26, color: DANGER_COLOR }}
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
