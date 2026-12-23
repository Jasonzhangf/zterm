// @policy-table
import { resolveAttachmentBatchDownloadAction, resolveImageViewerTouchMove, resolveImageViewerTouchStart } from '../../lib/image-viewer-touch-table';
/**
 * AttachmentDrawer - 显示从其他设备发送的附件列表
 * 
 * 支持功能：
 * - 预览图片（点击缩略图全屏预览）
 * - 下载原图
 * - 48h TTL 自动清理
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react';

import {
  blobToBase64,
  clampPanForScale,
  formatRelativeTime,
  formatFileSize,
  MAX_ZOOM,
  MIN_ZOOM,
} from './attachment-drawer-helpers';
import { LocalNotifications } from '@capacitor/local-notifications';
import { nextNotificationId } from '../../lib/notification-helper';
import { StoragePermissionPlugin } from '../../plugins/StoragePermissionPlugin';
import type { AttachmentEntry } from '../../lib/session-attachment-store';
import { AmbientButton } from '../ambient';


const zoomButtonStyle: React.CSSProperties = {
  background: 'var(--zterm-settings-surface)',
  border: 'none',
  borderRadius: 20,
  color: 'var(--zterm-settings-text)',
  fontSize: 18,
  width: 40,
  height: 40,
  cursor: 'pointer',
  lineHeight: 1,
};

export interface AttachmentDrawerProps {
  open: boolean;
  topInsetPx?: number;
  bottomInsetPx?: number;
  /** 从 context 获取的附件列表 getter */
  getPendingAttachments: () => AttachmentEntry[];
  /** 查询 daemon 附件历史（含已确认收过的） */
  queryAttachmentHistory?: () => void;
  /** 重新拉取某个附件的 preview/original（历史重下载） */
  fetchAttachmentAsset?: (attachmentId: string, asset: 'preview' | 'original') => boolean;
  /** 点击附件通知后请求直接打开预览的目标附件 */
  requestedPreview?: { attachmentId: string; nonce: number } | null;
  onClose: () => void;
  terminalShellSkin?: 'light' | 'blue' | 'black';
}

const SWIPE_CLOSE_THRESHOLD_PX = 48;

/**
 * 把 pan 限制在“图片放大后仍与视口有重叠”的范围内，避免把图片完全
 * 拖出视口后只看到黑色 overlay 背景。scale <= 1 时图片应居中，pan 归零。
 */



/**
 * 预览图缩放容器。
 *
 * 实现方式：纯布局缩放（width/height/left/top 按 scale 计算），img 用
 * object-fit: contain 填满容器。刻意**不使用 transform: scale**——
 * Android WebView 对"大图 transform scale 从 N>1 缩小到 1"存在光栅化
 * 自旋死循环（实测：缩小瞬间 renderer 进程 utime 每秒暴涨 ~2.8s CPU，
 * 屏幕黑屏，CDP/compositor 全部无响应；transform 终态无论 scale(1) 还是
 * none 都会触发）。布局缩放走常规重采样路径，不经过 transform 合成层。
 */
interface AttachmentBatchBehaviorContext {
  readonly id: string;
  readonly entry: AttachmentEntry;
  readonly saveEntryToDownloads: (entry: AttachmentEntry) => Promise<boolean>;
  readonly markBatchDone: () => void;
  readonly enqueueOriginalFetch: (id: string) => void;
}

const ATTACHMENT_BATCH_BEHAVIOR_OPERATORS: Readonly<
  Record<'saveReady' | 'fetchOriginal' | 'skip', (ctx: AttachmentBatchBehaviorContext) => void>
> = Object.freeze({
  saveReady: (ctx) => {
    ctx.saveEntryToDownloads(ctx.entry)
      .then((ok) => { ((ok) ? (() => { ctx.markBatchDone(); })() : undefined); })
      .catch(() => ctx.markBatchDone());
  },
  fetchOriginal: (ctx) => {
    ctx.enqueueOriginalFetch(ctx.id);
  },
  skip: (ctx) => {
    ctx.markBatchDone();
  },
});

function PreviewScaler({
  scale,
  pan,
  onDoubleClick,
  src,
  fileName,
}: {
  scale: number;
  pan: { x: number; y: number };
  onDoubleClick: () => void;
  src: string;
  fileName: string;
}) {
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 360;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 640;
  const baseW = 0.9 * viewportW;
  const baseH = 0.85 * viewportH;
  const wrapperW = baseW * scale;
  const wrapperH = baseH * scale;
  return (
    <div
      data-testid="attachment-preview-scaler"
      style={{
        position: 'absolute',
        left: (viewportW - wrapperW) / 2 + pan.x,
        top: (viewportH - wrapperH) / 2 + pan.y,
        width: wrapperW,
        height: wrapperH,
        touchAction: 'none',
      }}
    >
      <img
        src={src}
        alt={fileName}
        data-testid="attachment-preview-image"
        onDoubleClick={onDoubleClick}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          touchAction: 'none',
          userSelect: 'none',
        }}
      />
    </div>
  );
}

function AttachmentDrawerComponent({
  open,
  topInsetPx = 0,
  bottomInsetPx = 0,
  getPendingAttachments,
  queryAttachmentHistory,
  fetchAttachmentAsset,
  requestedPreview,
  onClose,
}: AttachmentDrawerProps) {
const touchStartRef = useRef<{ x: number; y: number } | null>(null);
const [previewEntry, setPreviewEntry] = useState<AttachmentEntry | null>(null);
const [downloading, setDownloading] = useState<Set<string>>(new Set());
const [selectionMode, setSelectionMode] = useState(false);
const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
const [batchQueue, setBatchQueue] = useState<Set<string>>(new Set());
const [batchMessage, setBatchMessage] = useState('');
const [receiveFeedback, setReceiveFeedback] = useState<{
    attachmentId: string;
    message: string;
    kind: 'error' | 'pending';
  } | null>(null);
const batchTotalRef = useRef(0);
const batchDoneCountRef = useRef(0);
const applyZoom = useCallback((nextScaleRaw: number) => {
    const nextScale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextScaleRaw));
    setScale(nextScale);
    // 缩小到 1（任何路径：按钮、双击、pinch）必须把图片拉回中心，否则
    // 残留的 pan 偏移会让图片停留在视口外，只剩黑色 overlay 背景（黑屏）。
    ((nextScale <= MIN_ZOOM) ? (() => {
      setPan({ x: 0, y: 0 });
    })() : (() => {
      setPan((current) => clampPanForScale(current, nextScale));
    })());
  }, []);
const previousPreviewRef = useRef<AttachmentEntry | null>(null);
useEffect(() => {
    ((previewEntry && previousPreviewRef.current === null) ? (() => {
      setScale(1);
      setPan({ x: 0, y: 0 });
    })() : undefined);
    previousPreviewRef.current = previewEntry;
  }, [previewEntry]);
const handlePreviewClose = useCallback(() => {
    setPreviewEntry(null);
    setScale(1);
    setPan({ x: 0, y: 0 });
    setPendingPreviewId(null);
  }, []);
const handleTouchStart = useCallback((e: React.TouchEvent) => {
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, []);
const handleTouchMove = useCallback((e: React.TouchEvent) => {
return (!touchStartRef.current) ? (() => { return; })() : (() => {
const deltaX = e.touches[0].clientX - touchStartRef.current.x;
((deltaX > SWIPE_CLOSE_THRESHOLD_PX && Math.abs(e.touches[0].clientY - touchStartRef.current.y) < 30) ? (() => {
      onClose();
      touchStartRef.current = null;
    })() : undefined);
})();
}, [onClose]);
const handleTouchEnd = useCallback(() => {
    touchStartRef.current = null;
  }, []);
const saveEntryToDownloads = useCallback(async (entry: AttachmentEntry) => {
return (!entry.originalUrl) ? (() => { return false; })() : (async () => {
const response = await fetch(entry.originalUrl!);
const blob = await response.blob();
const dataBase64 = await blobToBase64(blob);
await StoragePermissionPlugin.saveToDownloads({
      dataBase64,
      fileName: entry.fileName,
      mimeType: entry.mimeType || 'application/octet-stream',
    });
return true;
})();
}, []);
const handleDownloadOriginal = useCallback(async (entry: AttachmentEntry) => {
return (!entry.originalUrl || downloading.has(entry.attachmentId)) ? (() => { return; })() : (async () => {
setDownloading((prev) => new Set(prev).add(entry.attachmentId));
try {
      await saveEntryToDownloads(entry);
      // Show notification
      await LocalNotifications.schedule({
        notifications: [{
          title: '下载完成',
          body: `${entry.fileName} 已保存到下载目录`,
          id: nextNotificationId(),
        }],
      });
    } catch (err) {
      console.error('[AttachmentDrawer] Download failed:', err);
    } finally {
      setDownloading((prev) => {
        const next = new Set(prev);
        next.delete(entry.attachmentId);
        return next;
      });
    }
})();
}, [downloading, saveEntryToDownloads]);
const toggleSelected = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      ((next.has(id)) ? (() => { next.delete(id); })() : (() => { next.add(id); })());
      return next;
    });
  }, []);
const selectAll = useCallback(() => {
    setSelectedIds(new Set(getPendingAttachments().map((a) => a.attachmentId)));
  }, [getPendingAttachments]);
const markBatchDone = useCallback(() => {
    batchDoneCountRef.current += 1;
    const done = batchDoneCountRef.current;
    ((done >= batchTotalRef.current) ? (() => {
      setBatchMessage(`已保存 ${done} 个文件到下载目录`);
      LocalNotifications.schedule({
        notifications: [{
          title: '批量下载完成',
          body: `${done} 个文件已保存到下载目录`,
          id: nextNotificationId(),
        }],
      }).catch(() => {});
      setSelectionMode(false);
      setSelectedIds(new Set());
    })() : (() => {
      setBatchMessage(`下载中 ${done}/${batchTotalRef.current} ...`);
    })());
  }, []);
const handleBatchDownload = useCallback(() => {
return (selectedIds.size === 0) ? (() => { return; })() : (() => {
batchTotalRef.current = selectedIds.size;
batchDoneCountRef.current = 0;
setBatchMessage(`准备下载 ${selectedIds.size} 个文件...`);
__policyT1: for (const id of selectedIds) {
      const entry = getPendingAttachments().find((a) => a.attachmentId === id);
      for (let __policyOnce7 = (!entry) ? 1 : 0; __policyOnce7-- > 0;) { continue __policyT1; }
      const liveEntry = entry!;
      const batchAction = resolveAttachmentBatchDownloadAction({
        hasOriginalUrl: Boolean(liveEntry.originalUrl),
        canFetch: Boolean(fetchAttachmentAsset),
      });
      ATTACHMENT_BATCH_BEHAVIOR_OPERATORS[batchAction]({
        id,
        entry: liveEntry,
        saveEntryToDownloads,
        markBatchDone,
        enqueueOriginalFetch: (targetId) => {
          setBatchQueue((prev) => new Set(prev).add(targetId));
          fetchAttachmentAsset?.(targetId, 'original');
        },
      });
    }
})();
}, [selectedIds, getPendingAttachments, saveEntryToDownloads, fetchAttachmentAsset, markBatchDone]);
useEffect(() => {
return (batchQueue.size === 0) ? (() => { return; })() : (() => {
for (const id of batchQueue) {
      const entry = getPendingAttachments().find((a) => a.attachmentId === id);
      ((entry?.originalUrl) ? (() => {
        setBatchQueue((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        saveEntryToDownloads(entry)
          .then((ok) => { ((ok) ? (() => { markBatchDone(); })() : undefined); })
          .catch(() => markBatchDone());
      })() : undefined);
    }
})();
});
useEffect(() => {
const attachmentId = requestedPreview?.attachmentId;
return (!attachmentId) ? (() => { return; })() : (() => {
const entry = getPendingAttachments().find((a) => a.attachmentId === attachmentId);
return (entry) ? (() => {
      setPreviewEntry(entry);
      return;
    })() : (() => {
queryAttachmentHistory?.();
const timer = window.setTimeout(() => {
      const after = getPendingAttachments().find((a) => a.attachmentId === attachmentId);
      ((after) ? (() => {
        setPendingPreviewId(after.attachmentId);
        fetchAttachmentAsset?.(after.attachmentId, 'preview');
      })() : undefined);
    }, 1200);
return () => window.clearTimeout(timer);
})();
})();
}, [requestedPreview, getPendingAttachments, queryAttachmentHistory, fetchAttachmentAsset]);
const [historyLoaded, setHistoryLoaded] = useState(true);
const [pendingPreviewId, setPendingPreviewId] = useState<string | null>(null);
const [lastClickDiag, setLastClickDiag] = useState<string>('');
const [refreshTick, setRefreshTick] = useState(0);
const [scale, setScale] = useState(1);
const [pan, setPan] = useState({ x: 0, y: 0 });
const autoFetchingRef = useRef<Set<string>>(new Set());
const gestureRef = useRef<{
    mode: 'pinch' | 'pan' | null;
    startDist: number;
    startScale: number;
    startX: number;
    startY: number;
    startPan: { x: number; y: number };
  } | null>(null);
useEffect(() => {
    ((open) ? (() => {
      setHistoryLoaded(true);
      queryAttachmentHistory?.();
    })() : undefined);
  }, [open, queryAttachmentHistory]);
useEffect(() => {
return (!open) ? (() => { return; })() : (() => {
const timer = setInterval(() => {
      setRefreshTick((t) => t + 1);
      ((fetchAttachmentAsset) ? (() => {
        const entry = getPendingAttachments().find(
          (a) => !a.previewUrl && !autoFetchingRef.current.has(a.attachmentId),
        );
        ((entry) ? (() => {
          autoFetchingRef.current.add(entry.attachmentId);
          fetchAttachmentAsset(entry.attachmentId, 'preview');
        })() : undefined);
      })() : undefined);
    }, 500);
return () => clearInterval(timer);
})();
}, [open]);
useEffect(() => {
return (!pendingPreviewId) ? (() => { return; })() : (() => {
const entry = getPendingAttachments().find((a) => a.attachmentId === pendingPreviewId);
((entry?.previewUrl) ? (() => {
      setPreviewEntry(entry);
      setPendingPreviewId(null);
    })() : undefined);
})();
});
const attachments = open ? getPendingAttachments() : [];
const pendingItems = attachments.filter((a) => a.origin !== 'history');
const historyItems = attachments.filter((a) => a.origin === 'history');
const isEmpty = pendingItems.length === 0;
const handleHistoryEntryClick = (entry: AttachmentEntry) => {
return (entry.previewUrl) ? (() => {
      setPreviewEntry(entry);
      setLastClickDiag(`预览已就绪: ${entry.attachmentId.slice(0, 8)} (直接打开)`);
      return;
    })() : (() => {
((fetchAttachmentAsset) ? (() => {
      setPendingPreviewId(entry.attachmentId);
      const sent = fetchAttachmentAsset(entry.attachmentId, 'preview');
      setLastClickDiag(`请求: ${entry.attachmentId.slice(0, 8)} sent=${sent ? 'true' : 'false'}`);
    })() : (() => {
      setLastClickDiag(`无 fetchAttachmentAsset 能力 (${entry.attachmentId.slice(0, 8)})`);
    })());
})();
};
const bgColor = 'var(--zterm-settings-background)';
const textColor = 'var(--zterm-settings-text)';
const secondaryTextColor = 'var(--zterm-settings-muted)';
const dividerColor = 'var(--zterm-settings-border)';
const itemBg = 'var(--zterm-settings-surface)';
const accentColor = 'var(--zterm-settings-accent)';
return (!open) ? (() => { return null; })() : (() => {
return (
    <>
      {/* Backdrop */}
      <div
        onClick={onClose}
        style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'var(--zterm-sheet-overlay)',
          zIndex: 900,
        }}
      />

      {/* Drawer */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        style={{
          position: 'fixed',
          top: topInsetPx,
          right: 0,
          bottom: bottomInsetPx,
          width: '85vw',
          maxWidth: 400,
          backgroundColor: bgColor,
          borderLeft: `1px solid ${dividerColor}`,
          zIndex: 901,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px',
            borderBottom: `1px solid ${dividerColor}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ fontSize: 17, fontWeight: 600, color: textColor }}>
            附件 ({pendingItems.length})
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {!selectionMode ? (
              <AmbientButton
                onClick={() => setSelectionMode(true)}
                style={{
                  background: 'none',
                  border: 'none',
                  color: accentColor,
                  fontSize: 14,
                  cursor: 'pointer',
                  padding: '4px 8px',
                }}
              >
                选择
              </AmbientButton>
            ) : (
              <AmbientButton
                onClick={() => {
                  setSelectionMode(false);
                  setSelectedIds(new Set());
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: textColor,
                  fontSize: 14,
                  cursor: 'pointer',
                  padding: '4px 8px',
                }}
              >
                取消
              </AmbientButton>
            )}
            <AmbientButton
              onClick={onClose}
              style={{
                background: 'none',
                border: 'none',
                color: secondaryTextColor,
                fontSize: 24,
                cursor: 'pointer',
                padding: '4px 8px',
                lineHeight: 1,
              }}
            >
              ×
            </AmbientButton>
          </div>
        </div>
        {/* 诊断面板：附件链路状态（点击历史条目后的结果直接可见） */}
        <div
          style={{
            padding: '6px 16px',
            borderBottom: `1px solid ${dividerColor}`,
            fontSize: 11,
            color: secondaryTextColor,
            fontFamily: 'monospace',
            lineHeight: 1.5,
          }}
        >
          <div>pending={pendingItems.length} history={historyItems.length} refresh={refreshTick}</div>
          <div>预览={previewEntry ? '已打开' : '未打开'}{lastClickDiag ? ` | 上次点击: ${lastClickDiag}` : ''}</div>
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {isEmpty ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                height: '50vh',
                color: secondaryTextColor,
              }}
            >
              <span style={{ fontSize: 40, marginBottom: 12 }}>📭</span>
              <span style={{ fontSize: 15 }}>暂无附件</span>
            </div>
          ) : (
            <div style={{ padding: '8px 0' }}>
              {pendingItems.map((entry) => (
                <div
                  key={entry.attachmentId}
                  style={{
                    display: 'flex',
                    padding: '10px 16px',
                    borderBottom: `1px solid ${dividerColor}`,
                    backgroundColor: selectedIds.has(entry.attachmentId)
                      ? 'var(--zterm-settings-accent-soft)'
                      : itemBg,
                    cursor: 'pointer',
                  }}
                  onClick={() => {
return (selectionMode) ? (() => {
                      toggleSelected(entry.attachmentId);
                      return;
                    })() : (entry.previewUrl) ? (() => {
                      setPreviewEntry(entry);
                      return;
                    })() : (() => {
autoFetchingRef.current.delete(entry.attachmentId);
handleHistoryEntryClick(entry);
})();
}}
                >
                  {/* Preview thumbnail */}
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: 6,
                      backgroundColor: dividerColor,
                      flexShrink: 0,
                      overflow: 'hidden',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {entry.previewUrl ? (
                      <img
                        src={entry.previewUrl}
                        alt={entry.fileName}
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    ) : entry.status === 'error' ? (
                      <span style={{ fontSize: 20 }}>⚠️</span>
                    ) : (
                      <span style={{ fontSize: 20 }}>⏳</span>
                    )}
                  </div>

                  {/* Info */}
                  <div style={{ flex: 1, minWidth: 0, marginLeft: 12 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: textColor,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {entry.fileName}
                    </div>
                    <div style={{ fontSize: 12, color: secondaryTextColor, marginTop: 2 }}>
                      {entry.senderName} · {formatRelativeTime(entry.receivedAt)}
                    </div>
                    <div style={{ fontSize: 11, color: secondaryTextColor }}>
                      {formatFileSize(entry.previewSize)} → {formatFileSize(entry.originalSize)}
                    </div>
                  </div>

                  {/* Download button */}
                  {entry.status === 'error' && (
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--zterm-settings-danger)',
                        alignSelf: 'center',
                        maxWidth: 120,
                        flexShrink: 0,
                      }}
                    >
                      {entry.error || '接收失败'}
                    </div>
                  )}
                  {entry.status === 'complete' && entry.originalUrl && (
                    <AmbientButton
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDownloadOriginal(entry);
                      }}
                      style={{
                        background: downloading.has(entry.attachmentId) ? dividerColor : 'var(--zterm-skeu-material)',
                        border: '1px solid var(--zterm-settings-accent-border)',
                        borderRadius: 6,
                        color: 'var(--zterm-settings-accent)',
                        fontSize: 12,
                        fontWeight: 500,
                        padding: '4px 10px',
                        cursor: 'pointer',
                        alignSelf: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {downloading.has(entry.attachmentId) ? '保存中' : '保存'}
                    </AmbientButton>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* History */}
        {historyLoaded && historyItems.length > 0 && (
          <div style={{ borderTop: `1px solid ${dividerColor}` }}>
            <div
              style={{
                padding: '8px 16px',
                fontSize: 13,
                fontWeight: 600,
                color: secondaryTextColor,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <span>历史文件</span>
              <span style={{ fontSize: 11, fontWeight: 400 }}>{historyItems.length} 个</span>
            </div>
            <div style={{ padding: '0 0 8px' }}>
              {historyItems.map((entry) => (
                <div
                  key={entry.attachmentId}
                  style={{
                    display: 'flex',
                    padding: '10px 16px',
                    borderBottom: `1px solid ${dividerColor}`,
                    backgroundColor: selectedIds.has(entry.attachmentId)
                      ? 'var(--zterm-settings-accent-soft)'
                      : itemBg,
                    cursor: 'pointer',
                  }}
                  onClick={() =>
                    selectionMode
                      ? toggleSelected(entry.attachmentId)
                      : handleHistoryEntryClick(entry)
                  }
                >
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: 6,
                      backgroundColor: dividerColor,
                      flexShrink: 0,
                      overflow: 'hidden',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 24,
                    }}
                  >
                    {entry.previewUrl ? (
                      <img
                        src={entry.previewUrl}
                        alt={entry.fileName}
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    ) : autoFetchingRef.current.has(entry.attachmentId) ? (
                      <span style={{ fontSize: 20 }}>⏳</span>
                    ) : (
                      '🖼️'
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0, marginLeft: 12 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: textColor,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {entry.fileName}
                    </div>
                    <div style={{ fontSize: 12, color: secondaryTextColor, marginTop: 2 }}>
                      {entry.senderName} · {formatRelativeTime(entry.receivedAt)}
                    </div>
                    <div style={{ fontSize: 11, color: secondaryTextColor }}>
                      {entry.previewUrl ? '点击预览' : '点击重新下载'}
                    </div>
                  </div>
                  {entry.status === 'error' ? (
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--zterm-settings-danger)',
                        alignSelf: 'center',
                        maxWidth: 110,
                        flexShrink: 0,
                      }}
                    >
                      {entry.error || '接收失败'}
                    </span>
                  ) : entry.acknowledgedOriginal || Boolean(entry.originalUrl) ? (
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--zterm-settings-success)',
                        alignSelf: 'center',
                        flexShrink: 0,
                      }}
                    >
                      已接收
                    </span>
                  ) : receiveFeedback && receiveFeedback.attachmentId === entry.attachmentId ? (
                    <span
                      style={{
                        fontSize: 11,
                        color: receiveFeedback.kind === 'error'
                          ? 'var(--zterm-settings-danger)'
                          : accentColor,
                        alignSelf: 'center',
                        maxWidth: 110,
                        flexShrink: 0,
                      }}
                    >
                      {receiveFeedback.message}
                    </span>
                  ) : (
                    <AmbientButton
                      onClick={(e) => {
                        e.stopPropagation();
                        ((!fetchAttachmentAsset?.(entry.attachmentId, 'original')) ? (() => {
                          setReceiveFeedback({
                            attachmentId: entry.attachmentId,
                            message: '暂时无法接收原图，请检查连接后重试',
                            kind: 'error',
                          });
                        })() : (() => {
                          setReceiveFeedback({
                            attachmentId: entry.attachmentId,
                            message: '接收中…',
                            kind: 'pending',
                          });
                        })());
                      }}
                      style={{
                        background: 'var(--zterm-skeu-material)',
                        border: '1px solid var(--zterm-settings-accent-border)',
                        borderRadius: 6,
                        color: 'var(--zterm-settings-accent)',
                        fontSize: 12,
                        fontWeight: 500,
                        padding: '4px 10px',
                        cursor: 'pointer',
                        alignSelf: 'center',
                        flexShrink: 0,
                      }}
                    >
                      接收原图
                    </AmbientButton>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Footer */}
        <div
          style={{
            padding: '8px 16px',
            borderTop: `1px solid ${dividerColor}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          {!isEmpty && (
            <span style={{ fontSize: 11, color: secondaryTextColor }}>
              附件保留 48 小时后自动删除
            </span>
          )}
          {selectionMode && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: secondaryTextColor }}>
                {batchMessage || `已选 ${selectedIds.size} 项`}
              </span>
              <div style={{ flex: 1 }} />
              <AmbientButton
                onClick={selectAll}
                style={{
                  background: 'none',
                  border: `1px solid ${dividerColor}`,
                  borderRadius: 18,
                  color: textColor,
                  fontSize: 14,
                  cursor: 'pointer',
                  padding: '8px 16px',
                }}
              >
                全选
              </AmbientButton>
              <AmbientButton
                onClick={handleBatchDownload}
                disabled={selectedIds.size === 0 || batchMessage.startsWith('下载中')}
                style={{
                  background: 'var(--zterm-skeu-material)',
                  border: '1px solid var(--zterm-settings-accent-border)',
                  borderRadius: 18,
                  color: 'var(--zterm-settings-accent)',
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: '8px 18px',
                  opacity: selectedIds.size === 0 ? 0.5 : 1,
                }}
              >
                下载 ({selectedIds.size})
              </AmbientButton>
            </div>
          )}
        </div>
      </div>

      {/* Preview overlay */}
      {previewEntry && (
        <div
          onClick={handlePreviewClose}
          onTouchStart={(e) => {
            e.stopPropagation();
            const nextSession = resolveImageViewerTouchStart(e.touches, scale, pan, true);
            ((nextSession) ? (() => { gestureRef.current = nextSession; })() : undefined);
          }}
          onTouchMove={(e) => {
            e.stopPropagation();
            const effect = resolveImageViewerTouchMove(
              gestureRef.current,
              e.touches,
              Boolean(gestureRef.current && gestureRef.current.startScale > MIN_ZOOM),
            );
            ((effect.kind === 'zoom') ? (() => { applyZoom(effect.rawScale); })() : undefined);
            ((effect.kind === 'pan') ? (() => { setPan(clampPanForScale(effect.nextPan, effect.scale)); })() : undefined);
          }}
          onTouchEnd={() => {
            gestureRef.current = null;
          }}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.92)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            touchAction: 'none',
          }}
        >
          <AmbientButton
            data-testid="attachment-preview-close"
            onClick={handlePreviewClose}
            style={{
              position: 'absolute',
              top: 16,
              right: 16,
              background: 'rgba(255,255,255,0.1)',
              border: 'none',
              borderRadius: 20,
              color: '#fff',
              fontSize: 20,
              width: 40,
              height: 40,
              cursor: 'pointer',
              zIndex: 1001,
            }}
          >
            ×
          </AmbientButton>
          {previewEntry.previewUrl ? (
            <PreviewScaler
              scale={scale}
              pan={pan}
              onDoubleClick={() => applyZoom(scale > MIN_ZOOM ? MIN_ZOOM : 2.5)}
              src={previewEntry.previewUrl}
              fileName={previewEntry.fileName}
            />
          ) : (
            <span style={{ color: '#fff', fontSize: 16 }}>预览加载中...</span>
          )}
          {previewEntry.status === 'complete' && previewEntry.originalUrl && (
            <AmbientButton
              onClick={(e) => {
                e.stopPropagation();
                handleDownloadOriginal(previewEntry);
              }}
              style={{
                position: 'absolute',
                bottom: 24,
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'var(--zterm-skeu-material)',
                border: '1px solid var(--zterm-settings-accent-border)',
                borderRadius: 22,
                color: 'var(--zterm-settings-accent)',
                fontSize: 15,
                fontWeight: 600,
                padding: '12px 28px',
                cursor: 'pointer',
              }}
            >
              {downloading.has(previewEntry.attachmentId) ? '保存中...' : '保存到本地'}
            </AmbientButton>
          )}
          {/* 缩放控制（移动端 pinch 的补充入口） */}
          <div
            style={{
              position: 'absolute',
              bottom: 90,
              right: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <AmbientButton
              onClick={(e) => {
                e.stopPropagation();
                applyZoom(scale + 0.5);
              }}
              style={zoomButtonStyle}
            >
              ＋
            </AmbientButton>
            <AmbientButton
              onClick={(e) => {
                e.stopPropagation();
                applyZoom(scale - 0.5);
              }}
              style={zoomButtonStyle}
            >
              －
            </AmbientButton>
          </div>
        </div>
      )}
    </>
  );
})();
}

export const AttachmentDrawer = memo(AttachmentDrawerComponent);
