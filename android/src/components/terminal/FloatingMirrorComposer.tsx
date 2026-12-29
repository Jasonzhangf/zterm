import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { FloatingLiveSurfaceSessionContext } from '../../lib/floating-live-surface-registry';
import { decideRemoteWindowComposerEnterAction } from './remote-window-bottom-docks-policy';

export type FloatingMirrorImagePasteFn = (
  sessionId: string,
  file: File,
  options?: {
    clipboardOnly?: boolean;
    pasteTarget?: {
      kind: 'remote-window';
      streamId: string;
      targetId: string;
      pasteShortcut: 'cmd+v' | 'ctrl+v';
    };
  },
) => Promise<void> | void;

export type FloatingMirrorFileAttachFn = (
  sessionId: string,
  file: File,
  options?: {
    pasteTarget?:
      | { kind: 'remote-window'; streamId: string; targetId: string }
      | { kind: 'downloads-reveal' };
  },
) => Promise<void> | void;

export interface FloatingMirrorUploadPreview {
  readonly id: string;
  readonly url: string;
  readonly name: string;
  readonly kind: 'image' | 'file';
  readonly status: 'uploading' | 'done' | 'error';
  readonly error?: string;
}

const FLOATING_COMPOSER_MIN_HEIGHT_PX = 44;
const FLOATING_COMPOSER_MAX_HEIGHT_PX = 120;
const FLOATING_DONE_PREVIEW_TTL_MS = 6000;
const FLOATING_MULTI_TRANSFER_GAP_MS = 260;

function revokeObjectUrlSafe(url: string) {
  if (!url || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') {
    return;
  }
  try {
    URL.revokeObjectURL(url);
  } catch {
    // ignore revoke errors on detached object URLs
  }
}

export function useFloatingMirrorTransfers(options: {
  readonly getSessionContext: () => FloatingLiveSurfaceSessionContext | null;
  readonly onImagePaste?: FloatingMirrorImagePasteFn;
  readonly onFileAttach?: FloatingMirrorFileAttachFn;
}) {
  const { getSessionContext, onImagePaste, onFileAttach } = options;
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewsRef = useRef<FloatingMirrorUploadPreview[]>([]);
  const timersRef = useRef<number[]>([]);
  const [uploadPreviews, setUploadPreviews] = useState<FloatingMirrorUploadPreview[]>([]);
  const [transferStatus, setTransferStatus] = useState<string | null>(null);

  previewsRef.current = uploadPreviews;

  useEffect(() => {
    return () => {
      for (const timerId of timersRef.current) {
        window.clearTimeout(timerId);
      }
      timersRef.current = [];
      for (const item of previewsRef.current) {
        revokeObjectUrlSafe(item.url);
      }
    };
  }, []);

  const scheduleDoneCleanup = useCallback((id: string, doneStatus: string) => {
    const timerId = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((item) => item !== timerId);
      setUploadPreviews((prev) => {
        prev.filter((p) => p.id === id && p.status === 'done').forEach((p) => revokeObjectUrlSafe(p.url));
        return prev.filter((p) => !(p.id === id && p.status === 'done'));
      });
      setTransferStatus((cur) => (cur === doneStatus ? null : cur));
    }, FLOATING_DONE_PREVIEW_TTL_MS);
    timersRef.current.push(timerId);
  }, []);

  const dismissPreview = useCallback((id: string) => {
    setUploadPreviews((prev) => {
      const hit = prev.find((p) => p.id === id);
      if (hit) {
        revokeObjectUrlSafe(hit.url);
      }
      return prev.filter((p) => p.id !== id);
    });
  }, []);

  const transferSingleImage = useCallback(async (file: File) => {
    const sessionCtx = getSessionContext();
    if (!sessionCtx || !onImagePaste) {
      return;
    }
    const id = `flt-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
      ? URL.createObjectURL(file)
      : '';
    const name = file.name || 'image.png';
    setUploadPreviews((prev) => [...prev, { id, url, name, kind: 'image', status: 'uploading' }]);
    setTransferStatus('传图中…');
    try {
      await onImagePaste(sessionCtx.sessionId, file, {
        pasteTarget: {
          kind: 'remote-window',
          streamId: sessionCtx.streamId,
          targetId: sessionCtx.targetId,
          pasteShortcut: sessionCtx.pasteShortcut ?? 'cmd+v',
        },
      });
      setUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'done' } : p)));
      setTransferStatus('图片已粘贴');
      scheduleDoneCleanup(id, '图片已粘贴');
    } catch (error) {
      const msg = error instanceof Error ? error.message : '传图失败';
      setUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'error', error: msg } : p)));
      setTransferStatus(`传图失败：${msg}`);
      throw error;
    }
  }, [getSessionContext, onImagePaste, scheduleDoneCleanup]);

  const transferSingleFile = useCallback(async (file: File) => {
    const sessionCtx = getSessionContext();
    if (!sessionCtx || !onFileAttach) {
      return;
    }
    const id = `flt-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const name = file.name || 'attachment';
    setUploadPreviews((prev) => [...prev, { id, url: '', name, kind: 'file', status: 'uploading' }]);
    setTransferStatus(`发文件中：${name}…`);
    try {
      await onFileAttach(sessionCtx.sessionId, file, {
        pasteTarget: {
          kind: 'remote-window',
          streamId: sessionCtx.streamId,
          targetId: sessionCtx.targetId,
        },
      });
      const doneText = `文件路径已粘贴：${name}`;
      setUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'done' } : p)));
      setTransferStatus(doneText);
      scheduleDoneCleanup(id, doneText);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '发文件失败';
      setUploadPreviews((prev) => prev.map((p) => (p.id === id ? { ...p, status: 'error', error: msg } : p)));
      setTransferStatus(`发文件失败：${msg}`);
      throw error;
    }
  }, [getSessionContext, onFileAttach, scheduleDoneCleanup]);

  const runSequential = useCallback(async (files: File[], transferOne: (file: File) => Promise<void>) => {
    for (let i = 0; i < files.length; i += 1) {
      try {
        await transferOne(files[i]!);
      } catch {
        // Error surfaced in upload preview / transferStatus.
      }
      if (i + 1 < files.length) {
        await new Promise((resolve) => window.setTimeout(resolve, FLOATING_MULTI_TRANSFER_GAP_MS));
      }
    }
  }, []);

  const handlePickImages = useCallback((files: File[]) => {
    if (files.length === 0) {
      return;
    }
    void runSequential(files, transferSingleImage);
  }, [runSequential, transferSingleImage]);

  const handlePickFiles = useCallback((files: File[]) => {
    if (files.length === 0) {
      return;
    }
    void runSequential(files, transferSingleFile);
  }, [runSequential, transferSingleFile]);

  const triggerImagePicker = useCallback(() => {
    imageInputRef.current?.click();
  }, []);

  const triggerFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  return {
    imageInputRef,
    fileInputRef,
    uploadPreviews,
    transferStatus,
    handlePickImages,
    handlePickFiles,
    dismissPreview,
    triggerImagePicker,
    triggerFilePicker,
  };
}

export function FloatingMirrorHiddenPickers(props: {
  readonly imageInputRef: RefObject<HTMLInputElement | null>;
  readonly fileInputRef: RefObject<HTMLInputElement | null>;
  readonly onPickImages: (files: File[]) => void;
  readonly onPickFiles: (files: File[]) => void;
}) {
  const { imageInputRef, fileInputRef, onPickImages, onPickFiles } = props;
  return (
    <>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        data-testid="floating-mirror-image-input"
        style={{ display: 'none' }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          onPickImages(files);
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        data-testid="floating-mirror-file-input"
        style={{ display: 'none' }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          onPickFiles(files);
        }}
      />
    </>
  );
}

export function FloatingMirrorCollapsedTriggers(props: {
  readonly hasImagePaste: boolean;
  readonly transferStatus: string | null;
  readonly onOpenInput: () => void;
  readonly onQuickImage: () => void;
}) {
  const { hasImagePaste, transferStatus, onOpenInput, onQuickImage } = props;
  const pillStyle = {
    height: 28,
    padding: '0 10px',
    borderRadius: 6,
    border: '1px solid var(--zterm-panel-border)',
    background: 'var(--zterm-panel-surface)',
    color: 'var(--zterm-panel-text)',
    fontSize: 11,
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap' as const,
  };
  return (
    <div
      style={{
        position: 'absolute',
        left: 8,
        bottom: 8,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 4,
        zIndex: 5,
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {transferStatus ? (
        <span
          data-testid="floating-mirror-collapsed-transfer-status"
          style={{
            padding: '2px 8px',
            borderRadius: 6,
            border: '1px solid var(--zterm-panel-border)',
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            fontSize: 11,
            fontWeight: 500,
          }}
        >
          {transferStatus}
        </span>
      ) : null}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button
          type="button"
          data-testid="floating-mirror-input-toggle"
          aria-label="输入到浮窗"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpenInput();
          }}
          style={pillStyle}
        >
          输入
        </button>
        {hasImagePaste ? (
          <button
            type="button"
            data-testid="floating-mirror-quick-image-btn"
            aria-label="浮窗传图"
            title="选择图片并粘贴到远端窗口"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onQuickImage();
            }}
            style={pillStyle}
          >
            传图
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface FloatingMirrorComposerProps {
  readonly mode: 'window' | 'expanded';
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly onSubmitDraft: () => void;
  readonly onSendEscape: () => void;
  readonly onClose: () => void;
  readonly canSendDirectEnter: boolean;
  readonly hasImagePaste: boolean;
  readonly hasFileAttach: boolean;
  readonly onTriggerImagePicker: () => void;
  readonly onTriggerFilePicker: () => void;
  readonly uploadPreviews: readonly FloatingMirrorUploadPreview[];
  readonly transferStatus: string | null;
  readonly onDismissPreview: (id: string) => void;
}

export function FloatingMirrorComposer({
  mode,
  inputRef,
  draft,
  onDraftChange,
  onSubmitDraft,
  onSendEscape,
  onClose,
  canSendDirectEnter,
  hasImagePaste,
  hasFileAttach,
  onTriggerImagePicker,
  onTriggerFilePicker,
  uploadPreviews,
  transferStatus,
  onDismissPreview,
}: FloatingMirrorComposerProps) {
  const composingRef = useRef(false);

  const resetHeight = () => {
    if (inputRef.current) {
      inputRef.current.style.height = `${FLOATING_COMPOSER_MIN_HEIGHT_PX}px`;
    }
  };

  return (
    <div
      data-testid="floating-mirror-input-bar"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      style={{
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: mode === 'expanded' ? '8px' : '8px 34px 8px 8px',
        borderTop: '1px solid var(--zterm-panel-border)',
        background: 'var(--zterm-panel-bg)',
        color: 'var(--zterm-panel-text)',
        zIndex: 6,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--zterm-panel-text)' }}>
          输入与发送
        </span>
        <button
          type="button"
          data-testid="floating-mirror-input-close"
          aria-label="收起浮窗输入"
          className="stream-action"
          onClick={onClose}
          style={{ minHeight: 28, padding: '0 10px', borderRadius: 6, fontSize: 11 }}
        >
          收起
        </button>
      </div>
      {uploadPreviews.length > 0 || transferStatus ? (
        <div
          data-testid="floating-mirror-upload-preview"
          style={{
            flex: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            paddingBottom: 4,
            borderBottom: '1px solid var(--zterm-panel-border)',
          }}
        >
          {uploadPreviews.length > 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflowX: 'auto', scrollbarWidth: 'none' }}>
              {uploadPreviews.map((item) => (
                <div
                  key={item.id}
                  className="stream-upload"
                  data-status={item.status}
                  style={{
                    flex: '0 0 auto',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3px 6px 3px 3px',
                    borderRadius: 6,
                  }}
                >
                  {item.url ? (
                    <img
                      src={item.url}
                      alt={item.name}
                      style={{ width: 24, height: 24, borderRadius: 4, objectFit: 'cover', display: 'block' }}
                    />
                  ) : null}
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      whiteSpace: 'nowrap',
                      maxWidth: 130,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.kind === 'file'
                      ? (item.status === 'uploading' ? `${item.name}…` : item.status === 'done' ? `✓ ${item.name}` : `失败 ${item.name}`)
                      : (item.status === 'uploading' ? '传图中…' : item.status === 'done' ? '✓ 已粘贴' : '失败')}
                  </span>
                  <button
                    type="button"
                    aria-label="关闭图片预览"
                    onClick={() => onDismissPreview(item.id)}
                    style={{ background: 'transparent', border: 'none', color: 'inherit', fontSize: 14, padding: '0 4px', cursor: 'pointer' }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {transferStatus ? (
            <span
              data-testid="floating-mirror-transfer-status"
              style={{ fontSize: 11, color: 'var(--zterm-panel-muted)' }}
            >
              {transferStatus}
            </span>
          ) : null}
        </div>
      ) : null}
      <textarea
        ref={inputRef}
        rows={2}
        className="stream-compose-input"
        data-testid="floating-mirror-text-input"
        aria-label="输入到浮窗"
        placeholder="输入文本发送到远端（自动换行）..."
        enterKeyHint="send"
        value={draft}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onChange={(e) => {
          onDraftChange(e.target.value);
          const el = e.currentTarget;
          el.style.height = 'auto';
          el.style.height = `${Math.min(FLOATING_COMPOSER_MAX_HEIGHT_PX, Math.max(FLOATING_COMPOSER_MIN_HEIGHT_PX, el.scrollHeight))}px`;
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          const composing = Boolean(e.nativeEvent.isComposing || composingRef.current);
          if (e.key === 'Escape' && !composing) {
            e.preventDefault();
            onSendEscape();
            return;
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            const action = decideRemoteWindowComposerEnterAction({
              inputBlocked: false,
              isComposing: composing,
              hasNonEmptyDraft: Boolean(draft.trim()),
              canSendDirectEnter,
            });
            if (action === 'submit-draft' || action === 'send-remote-enter') {
              e.preventDefault();
              onSubmitDraft();
              resetHeight();
            }
          }
        }}
        style={{
          width: '100%',
          minWidth: 0,
          minHeight: FLOATING_COMPOSER_MIN_HEIGHT_PX,
          maxHeight: FLOATING_COMPOSER_MAX_HEIGHT_PX,
          borderRadius: 6,
          border: '1px solid var(--zterm-panel-border)',
          background: 'var(--zterm-panel-surface)',
          color: 'var(--zterm-panel-text)',
          padding: '8px 10px',
          fontSize: 13.5,
          lineHeight: 1.45,
          resize: 'none',
          overflowY: 'auto',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          boxSizing: 'border-box',
          outline: 'none',
        }}
      />
      <div className="stream-compose-actions">
        {hasImagePaste ? (
          <button
            type="button"
            data-testid="floating-mirror-image-btn"
            aria-label="选择图片并粘贴"
            title="多选图片并粘贴到远端窗口"
            onPointerDown={(e) => e.preventDefault()}
            onClick={onTriggerImagePicker}
            className="stream-action"
            style={{ minHeight: 32, borderRadius: 6, fontSize: 12 }}
          >
            传图
          </button>
        ) : null}
        {hasFileAttach ? (
          <button
            type="button"
            data-testid="floating-mirror-file-btn"
            aria-label="发送文件"
            title="选择本地文件发送到目标主机"
            onPointerDown={(e) => e.preventDefault()}
            onClick={onTriggerFilePicker}
            className="stream-action"
            style={{ minHeight: 32, borderRadius: 6, fontSize: 12 }}
          >
            文件
          </button>
        ) : null}
        <button
          type="button"
          data-testid="floating-mirror-send-btn"
          aria-label="发送到浮窗"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            onSubmitDraft();
            resetHeight();
          }}
          className="stream-action stream-send"
          style={{ minHeight: 32, borderRadius: 6, fontSize: 12 }}
        >
          发送
        </button>
      </div>
    </div>
  );
}
