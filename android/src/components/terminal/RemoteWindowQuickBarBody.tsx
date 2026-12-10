import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
  REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS,
  REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS,
} from '@zterm/shared';
import { MINIMAL_ICON_SPECS } from '@zterm/shared/ui/minimal-icons';
import { AmbientButton, AmbientInput } from '../ambient';
import type { RemoteWindowShortcutAction } from '../../lib/remote-window-shortcut-actions';

export interface RemoteWindowQuickBarBodyProps {
  activeSessionId?: string | null;
  onMeasuredHeightChange?: (heightPx: number) => void;
  onSendSequence?: (sequence: string) => void;
  onSendRemoteKeyboardInput?: (input: NonNullable<RemoteWindowShortcutAction['keyInput']>) => void;
  onSessionDraftSend?: (text: string) => void;
  onToggleKeyboard?: () => void;
  keyboardVisible?: boolean;
  keyboardInsetPx?: number;
  onImagePaste?: (
    sessionId: string,
    file: File,
    options?: { clipboardOnly?: boolean },
  ) => Promise<void> | void;
  onFileAttach?: (
    sessionId: string,
    file: File,
    options?: { pasteTarget?: { kind: 'downloads-reveal' } },
  ) => Promise<void> | void;
  fileTransferSupported?: boolean;
  imagePasteSupported?: boolean;
  shortcutItems?: RemoteWindowShortcutAction[];
  onShortcutUse?: (id: string) => void;
  onOpenShortcutEditor?: () => void;
  onPastePhoneClipboard?: () => void;
  shortcutsOnly?: boolean;
  pcKeyboardOpen?: boolean;
  onTogglePcKeyboard?: () => void;
}

const REMOTE_WINDOW_BUTTON_STYLE = {
  minWidth: 42,
  height: 40,
  padding: '0 13px',
  border: '1px solid var(--zterm-settings-border)',
  borderRadius: 10,
  background: 'var(--zterm-settings-field)',
  color: 'var(--zterm-settings-text)',
  fontSize: 14,
  fontWeight: 700,
  whiteSpace: 'nowrap' as const,
  flexShrink: 0,
  touchAction: 'manipulation' as const,
};

export function RemoteWindowQuickBarBody({
  activeSessionId = null,
  onMeasuredHeightChange,
  onSendSequence,
  onSendRemoteKeyboardInput,
  onSessionDraftSend,
  onToggleKeyboard,
  keyboardVisible = false,
  keyboardInsetPx = 0,
  onImagePaste,
  onFileAttach,
  fileTransferSupported = true,
  imagePasteSupported = true,
  shortcutItems = [],
  onShortcutUse,
  onOpenShortcutEditor,
  onPastePhoneClipboard,
  shortcutsOnly = false,
  pcKeyboardOpen = false,
  onTogglePcKeyboard,
}: RemoteWindowQuickBarBodyProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [directImeInput, setDirectImeInput] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('zterm:remote-window-direct-ime:v1') === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const syncDirectIme = () => {
      try {
        setDirectImeInput(window.localStorage.getItem('zterm:remote-window-direct-ime:v1') === '1');
      } catch { /* ignore */ }
    };
    window.addEventListener('zterm-rw-direct-ime-change', syncDirectIme);
    return () => window.removeEventListener('zterm-rw-direct-ime-change', syncDirectIme);
  }, []);
  const handleToggleDirectIme = () => {
    const next = !directImeInput;
    setDirectImeInput(next);
    try {
      window.localStorage.setItem('zterm:remote-window-direct-ime:v1', next ? '1' : '0');
    } catch { /* ignore */ }
    window.dispatchEvent(new Event('zterm-rw-direct-ime-change'));
    if (next && !keyboardVisible) {
      onToggleKeyboard?.();
    }
  };
  const [inputFocused, setInputFocused] = useState(false);
  const QUICKBAR_DRAFT_STORAGE_KEY = 'zterm:remote-window-quickbar-draft:v1';
  const [draft, setDraft] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem(QUICKBAR_DRAFT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (draft) {
        window.localStorage.setItem(QUICKBAR_DRAFT_STORAGE_KEY, draft);
      } else {
        window.localStorage.removeItem(QUICKBAR_DRAFT_STORAGE_KEY);
      }
    } catch { /* ignore */ }
  }, [draft]);
  const [transferStatus, setTransferStatus] = useState<string | null>(null);
  const isComboShortcut = useCallback((action: RemoteWindowShortcutAction) => (
    Boolean(action.keyInput && (action.keyInput.metaKey || action.keyInput.ctrlKey || action.keyInput.altKey || action.keyInput.shiftKey))
    || /⌘|Ctrl|Alt|Shift|\+/i.test(action.label)
  ), []);
  const singleShortcutItems = useMemo(() => shortcutItems.filter((a) => !isComboShortcut(a)), [isComboShortcut, shortcutItems]);
  const comboShortcutItems = useMemo(() => shortcutItems.filter((a) => isComboShortcut(a)), [isComboShortcut, shortcutItems]);
  // In streaming `shortcutsOnly` mode:
  // Row 1 fixed left: 贴入 / 传图 / 发文件 (always visible without scrolling).
  // Row 1 scrollable right: special keys (Esc / Bksp / Enter / Tab / ↑ ↓ ← → / Space),
  // then 传文件, 边栏⌘B, 远端⌘C, 远端⌘V, 写剪贴板, + 快捷键.
  // Row 2: phrase & custom shortcuts (继续 / 同意 / 批准 / custom).
  const streamSpecialKeyItems = useMemo(() => {
    const preferredOrder = [
      'rw-preset-esc',
      'rw-preset-bksp',
      'rw-preset-enter',
      'rw-preset-tab',
      'rw-preset-arrow-up',
      'rw-preset-arrow-down',
      'rw-preset-arrow-left',
      'rw-preset-arrow-right',
      'rw-preset-space',
    ];
    const items = singleShortcutItems.filter((a) => Boolean(a.builtIn && a.keyInput));
    return items.slice().sort((left, right) => {
      const li = preferredOrder.indexOf(left.id);
      const ri = preferredOrder.indexOf(right.id);
      return (li === -1 ? 999 : li) - (ri === -1 ? 999 : ri);
    });
  }, [singleShortcutItems]);
  const streamPhraseItems = useMemo(
    () => singleShortcutItems.filter((a) => !(a.builtIn && a.keyInput)),
    [singleShortcutItems],
  );
  const streamTopComboItems = useMemo(() => {
    const sidebarIdx = comboShortcutItems.findIndex((a) => a.id === 'rw-preset-sidebar-toggle' || a.label.includes('边栏'));
    if (sidebarIdx <= 0) return comboShortcutItems;
    const next = comboShortcutItems.slice();
    const [sidebar] = next.splice(sidebarIdx, 1);
    next.unshift(sidebar);
    return next;
  }, [comboShortcutItems]);
  const [repeatingId, setRepeatingId] = useState<string | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const stopRepeating = useCallback(() => {
    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
    setRepeatingId(null);
  }, []);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    clearLongPressTimer();
    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, [clearLongPressTimer]);

  const fireShortcutAction = useCallback((action: RemoteWindowShortcutAction) => {
    if (action.keyInput) {
      onSendRemoteKeyboardInput?.(action.keyInput);
    } else if (action.sequence) {
      onSendSequence?.(action.sequence);
    }
    onShortcutUse?.(action.id);
  }, [onSendRemoteKeyboardInput, onSendSequence, onShortcutUse]);

  const renderShortcutBtn = (action: RemoteWindowShortcutAction) => {
    const isRepeating = repeatingId === action.id;
    return (
      <AmbientButton
        key={action.id}
        type="button"
        data-testid={action.builtIn ? undefined : 'remote-window-quickbar-custom-shortcut'}
        aria-label={action.label === '远端⌘C' ? '远端复制' : action.label === '远端⌘V' ? '远端粘贴' : action.label}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          longPressTriggeredRef.current = false;
          clearLongPressTimer();
          longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            longPressTriggeredRef.current = true;
            stopRepeating();
            setRepeatingId(action.id);
            fireShortcutAction(action);
            const intervalMs = action.sequence
              ? REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS
              : REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS;
            repeatIntervalRef.current = window.setInterval(() => {
              fireShortcutAction(action);
            }, intervalMs);
          }, REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS);
        }}
        onPointerUp={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onClick={() => {
          if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
          }
          if (repeatingId === action.id) {
            stopRepeating();
            return;
          }
          fireShortcutAction(action);
        }}
        style={{
          ...REMOTE_WINDOW_BUTTON_STYLE,
          ...(isRepeating
            ? {
              background: 'rgba(245, 158, 11, 0.22)',
              color: '#fde68a',
              borderColor: 'rgba(245, 158, 11, 0.72)',
            }
            : {}),
        }}
      >
        {isRepeating ? `⟳ ${action.label}` : action.label}
      </AmbientButton>
    );
  };
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const clipboardImageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sendFileRevealInputRef = useRef<HTMLInputElement | null>(null);
  const draftInputRef = useRef<HTMLInputElement | null>(null);
  const pendingEnterTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (pendingEnterTimerRef.current !== null) {
      window.clearTimeout(pendingEnterTimerRef.current);
      pendingEnterTimerRef.current = null;
    }
  }, []);

  const submitDraft = useCallback(() => {
    const text = draftInputRef.current?.value ?? draft;
    if (!text) return;
    onSessionDraftSend?.(text);
    setDraft('');
    if (draftInputRef.current) {
      draftInputRef.current.value = '';
    }
    if (!text.endsWith('\r') && !text.endsWith('\n')) {
      if (pendingEnterTimerRef.current !== null) {
        window.clearTimeout(pendingEnterTimerRef.current);
      }
      pendingEnterTimerRef.current = window.setTimeout(() => {
        pendingEnterTimerRef.current = null;
        onSessionDraftSend?.('\r');
      }, 2000);
    }
  }, [draft, onSessionDraftSend]);

  const [uploadPreviews, setUploadPreviews] = useState<Array<{
    id: string;
    url: string;
    name: string;
    status: 'uploading' | 'done' | 'error';
    error?: string;
  }>>([]);

  useEffect(() => () => {
    uploadPreviews.forEach((item) => {
      try { URL.revokeObjectURL(item.url); } catch { /* ignore */ }
    });
  }, []);

  const handlePickedImages = useCallback(async (files: File[], clipboardOnly: boolean) => {
    const targetSessionId = activeSessionId?.trim();
    if (files.length === 0 || !targetSessionId) return;
    const entries = files.map((file, idx) => ({
      id: `img-${Date.now()}-${idx}`,
      url: typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : '',
      name: file.name || `image-${idx + 1}.png`,
      status: 'uploading' as const,
    }));
    setUploadPreviews((prev) => [...prev, ...entries]);
    let okCount = 0;
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      const entry = entries[i]!;
      const progress = files.length > 1 ? ` (${i + 1}/${files.length})` : '';
      setTransferStatus(clipboardOnly ? `正在写入剪贴板并粘贴路径${progress}…` : `正在传图并粘贴${progress}…`);
      try {
        await onImagePaste?.(targetSessionId, file, clipboardOnly ? { clipboardOnly: true } : undefined);
        okCount += 1;
        setUploadPreviews((prev) => prev.map((p) => (p.id === entry.id ? { ...p, status: 'done' } : p)));
        if (i + 1 < files.length) {
          await new Promise((resolve) => window.setTimeout(resolve, 260));
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : '传图失败';
        setUploadPreviews((prev) => prev.map((p) => (p.id === entry.id ? { ...p, status: 'error', error: msg } : p)));
        setTransferStatus(`传图失败：${msg}`);
      }
    }
    if (okCount === files.length) {
      setTransferStatus(
        files.length > 1
          ? (clipboardOnly ? `已写入 ${files.length} 张图片路径` : `已粘贴 ${files.length} 张图片`)
          : (clipboardOnly ? '已写入剪贴板并粘贴路径' : '图片已粘贴'),
      );
      const doneIds = new Set(entries.map((e) => e.id));
      window.setTimeout(() => {
        setUploadPreviews((prev) => {
          prev.filter((p) => doneIds.has(p.id) && p.status === 'done').forEach((p) => {
            try { URL.revokeObjectURL(p.url); } catch { /* ignore */ }
          });
          return prev.filter((p) => !(doneIds.has(p.id) && p.status === 'done'));
        });
      }, 6000);
    }
  }, [activeSessionId, onImagePaste]);

  const handlePickedFile = useCallback(async (file: File | undefined) => {
    const targetSessionId = activeSessionId?.trim();
    if (!file || !targetSessionId) return;
    setTransferStatus('正在传文件并粘贴路径…');
    try {
      await onFileAttach?.(targetSessionId, file);
      setTransferStatus('文件已传输并粘贴路径');
    } catch (error) {
      setTransferStatus(error instanceof Error ? `传文件失败：${error.message}` : '传文件失败');
    }
  }, [activeSessionId, onFileAttach]);

  const handlePickedSendFileReveal = useCallback(async (file: File | undefined) => {
    const targetSessionId = activeSessionId?.trim();
    if (!file || !targetSessionId) return;
    setTransferStatus('正在发文件到远端下载目录…');
    try {
      await onFileAttach?.(targetSessionId, file, { pasteTarget: { kind: 'downloads-reveal' } });
      setTransferStatus('已发到远端下载目录并打开定位');
    } catch (error) {
      setTransferStatus(error instanceof Error ? `发文件失败：${error.message}` : '发文件失败');
    }
  }, [activeSessionId, onFileAttach]);

  if (collapsed) {
    return (
      <AmbientButton
        type="button"
        data-testid="remote-window-quickbar-collapsed"
        aria-label="展开串流快捷栏"
        onClick={() => setCollapsed(false)}
        style={{ ...REMOTE_WINDOW_BUTTON_STYLE, minWidth: 48, borderRadius: 999, background: 'var(--zterm-settings-surface)' }}
      >
        ⌨
      </AmbientButton>
    );
  }

  return (
    <div
      data-testid="remote-window-quickbar"
      ref={(node) => {
        if (node) onMeasuredHeightChange?.(node.getBoundingClientRect().height);
      }}
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 5, padding: '7px 8px', border: '1px solid var(--zterm-panel-border)', borderRadius: 14, background: 'var(--zterm-panel-bg)', boxShadow: 'var(--zterm-settings-shadow)', backdropFilter: 'blur(14px)', color: 'var(--zterm-settings-text)' }}
    >
      {!shortcutsOnly && (uploadPreviews.length > 0 || transferStatus) ? (
        <div
          data-testid="remote-window-upload-preview-overlay"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: '100%',
            marginBottom: 6,
            zIndex: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '6px 8px',
            borderRadius: 12,
            border: '1px solid var(--zterm-panel-border)',
            background: 'rgba(15, 23, 36, 0.92)',
            backdropFilter: 'blur(12px)',
            boxShadow: '0 6px 20px rgba(0,0,0,0.38)',
          }}
        >
          {uploadPreviews.length > 0 ? (
            <div
              data-testid="remote-window-upload-preview-strip"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                overflowX: 'auto',
              }}
            >
              {uploadPreviews.map((item) => (
                <div
                  key={item.id}
                  style={{
                    position: 'relative',
                    flex: '0 0 auto',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 8px 3px 4px',
                    borderRadius: 10,
                    background: item.status === 'error' ? 'rgba(220, 38, 38, 0.25)' : item.status === 'done' ? 'rgba(22, 163, 74, 0.22)' : 'rgba(59, 130, 246, 0.22)',
                    border: item.status === 'error' ? '1px solid rgba(248, 113, 113, 0.55)' : item.status === 'done' ? '1px solid rgba(74, 222, 128, 0.5)' : '1px solid rgba(96, 165, 250, 0.5)',
                  }}
                >
                  {item.url ? (
                    <img
                      src={item.url}
                      alt={item.name}
                      style={{ width: 32, height: 32, borderRadius: 6, objectFit: 'cover', display: 'block' }}
                    />
                  ) : null}
                  <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
                    <span style={{ fontSize: 11, fontWeight: 700, maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.status === 'uploading' ? '传图中…' : item.status === 'done' ? '✓ 已粘贴' : '失败'}
                    </span>
                    <span style={{ fontSize: 10, opacity: 0.75, maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.error || item.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭图片预览"
                    onClick={() => {
                      try { URL.revokeObjectURL(item.url); } catch { /* ignore */ }
                      setUploadPreviews((prev) => prev.filter((p) => p.id !== item.id));
                    }}
                    style={{ background: 'transparent', border: 'none', color: '#cbd5e1', fontSize: 12, padding: '0 2px', cursor: 'pointer' }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {transferStatus ? <span data-testid="remote-window-quickbar-transfer-status" style={{ fontSize: 11, color: 'var(--zterm-settings-accent)' }}>{transferStatus}</span> : null}
        </div>
      ) : null}
      {shortcutsOnly ? (
        <>
          <div data-testid="remote-window-quickbar-row-1" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div data-testid="remote-window-quickbar-fixed-row-1" style={{ flexShrink: 0, display: 'flex', gap: 5, paddingRight: 6, borderRight: '1px solid var(--zterm-settings-border)' }}>
              {onTogglePcKeyboard ? (
                <AmbientButton
                  type="button"
                  data-testid="remote-window-pc-keyboard-pill"
                  aria-label="电脑键盘"
                  aria-pressed={pcKeyboardOpen}
                  title="展开或收起电脑键盘与快捷键面板"
                  onClick={() => onTogglePcKeyboard()}
                  style={{
                    ...REMOTE_WINDOW_BUTTON_STYLE,
                    padding: '0 10px',
                    background: pcKeyboardOpen ? 'var(--zterm-skeu-material-active)' : REMOTE_WINDOW_BUTTON_STYLE.background,
                    borderColor: pcKeyboardOpen ? 'var(--zterm-panel-accent-border)' : 'var(--zterm-settings-border)',
                    color: pcKeyboardOpen ? 'var(--zterm-settings-accent)' : REMOTE_WINDOW_BUTTON_STYLE.color,
                  }}
                >
                  电脑键盘
                </AmbientButton>
              ) : null}
              <AmbientButton
                type="button"
                data-testid="remote-window-quickbar-direct-ime"
                aria-label="直输模式"
                aria-pressed={directImeInput}
                title="开启后隐藏悬浮输入框，点击直接弹出输入法直输远端"
                onClick={handleToggleDirectIme}
                style={{
                  ...REMOTE_WINDOW_BUTTON_STYLE,
                  padding: '0 10px',
                  background: directImeInput ? 'var(--zterm-skeu-material-active)' : REMOTE_WINDOW_BUTTON_STYLE.background,
                  borderColor: directImeInput ? 'var(--zterm-panel-accent-border)' : 'var(--zterm-settings-border)',
                  color: directImeInput ? 'var(--zterm-settings-accent)' : REMOTE_WINDOW_BUTTON_STYLE.color,
                }}
              >
                {directImeInput ? '直输✓' : '直输'}
              </AmbientButton>
              <AmbientButton type="button" data-testid="remote-window-quickbar-phone-paste" aria-label="手机贴入" title="将手机剪贴板文本输入到远程窗口" onClick={() => onPastePhoneClipboard?.()} style={REMOTE_WINDOW_BUTTON_STYLE}>贴入</AmbientButton>
              <AmbientButton type="button" data-testid="remote-window-quickbar-image" aria-label="图片" title="选择图片并粘贴到远程窗口" disabled={!imagePasteSupported} onClick={() => imageInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>传图</AmbientButton>
              <AmbientButton type="button" data-testid="remote-window-quickbar-send-file" aria-label="发文件并定位" title="传输文件到远端下载目录并弹窗定位" disabled={!fileTransferSupported} onClick={() => sendFileRevealInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>发文件</AmbientButton>
            </div>
            <div data-testid="remote-window-quickbar-scroll-row-1" style={{ flex: 1, minWidth: 0, display: 'flex', gap: 5, overflowX: 'auto', flexWrap: 'nowrap', scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
              {streamSpecialKeyItems.map(renderShortcutBtn)}
            </div>
          </div>
          <div data-testid="remote-window-quickbar-row-2" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div data-testid="remote-window-quickbar-scroll-row-2" style={{ flex: 1, minWidth: 0, display: 'flex', gap: 5, overflowX: 'auto', flexWrap: 'nowrap', scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
              {streamTopComboItems.map(renderShortcutBtn)}
              <AmbientButton type="button" data-testid="remote-window-quickbar-file" aria-label="文件" title="选择文件传输并粘贴路径" disabled={!fileTransferSupported} onClick={() => fileInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>传文件</AmbientButton>
              <AmbientButton type="button" data-testid="remote-window-quickbar-clipboard" aria-label="剪贴板" title="选择图片写入远程剪贴板（不自动粘贴）" disabled={!imagePasteSupported} onClick={() => clipboardImageInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>写剪贴板</AmbientButton>
              <AmbientButton
                type="button"
                data-testid="remote-window-quickbar-shortcut-edit"
                aria-label="编辑快捷键"
                onClick={() => onOpenShortcutEditor?.()}
                style={{ ...REMOTE_WINDOW_BUTTON_STYLE, color: 'var(--zterm-settings-accent)' }}
              >
                + 快捷键
              </AmbientButton>
              {streamPhraseItems.map(renderShortcutBtn)}
            </div>
          </div>
        </>
      ) : !inputFocused ? (
        <>
          <div data-testid="remote-window-quickbar-row-1" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div data-testid="remote-window-quickbar-fixed-row-1" style={{ flexShrink: 0, display: 'flex', gap: 5, paddingRight: 6, borderRight: '1px solid var(--zterm-settings-border)' }}>
              <AmbientButton type="button" aria-label={keyboardVisible ? '隐藏键盘' : '显示键盘'} aria-pressed={keyboardVisible} onClick={() => onToggleKeyboard?.()} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, background: keyboardVisible ? 'var(--zterm-skeu-material-active)' : REMOTE_WINDOW_BUTTON_STYLE.background, color: keyboardVisible ? 'var(--zterm-settings-accent)' : REMOTE_WINDOW_BUTTON_STYLE.color }}>键盘</AmbientButton>
              <AmbientButton type="button" data-testid="remote-window-quickbar-phone-paste" aria-label="手机贴入" title="将手机剪贴板文本输入到远程窗口" onClick={() => onPastePhoneClipboard?.()} style={REMOTE_WINDOW_BUTTON_STYLE}>贴入</AmbientButton>
            </div>
            <div data-testid="remote-window-quickbar-scroll-row-1" style={{ flex: 1, minWidth: 0, display: 'flex', gap: 5, overflowX: 'auto', flexWrap: 'nowrap', scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
              {singleShortcutItems.map(renderShortcutBtn)}
            </div>
            <AmbientButton type="button" aria-label="收起串流快捷栏" onClick={() => setCollapsed(true)} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, flexShrink: 0, minWidth: 32, width: 32, padding: 0 }}>−</AmbientButton>
          </div>
          <div data-testid="remote-window-quickbar-row-2" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div data-testid="remote-window-quickbar-fixed-row-2" style={{ flexShrink: 0, display: 'flex', gap: 5, paddingRight: 6, borderRight: '1px solid var(--zterm-settings-border)' }}>
              <AmbientButton type="button" data-testid="remote-window-quickbar-image" aria-label="图片" title="选择图片并粘贴到远程窗口" disabled={!imagePasteSupported} onClick={() => imageInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>传图</AmbientButton>
              <AmbientButton type="button" data-testid="remote-window-quickbar-file" aria-label="文件" title="选择文件传输并粘贴路径" disabled={!fileTransferSupported} onClick={() => fileInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>传文件</AmbientButton>
            </div>
            <div data-testid="remote-window-quickbar-scroll-row-2" style={{ flex: 1, minWidth: 0, display: 'flex', gap: 5, overflowX: 'auto', flexWrap: 'nowrap', scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
              {comboShortcutItems.map(renderShortcutBtn)}
              <AmbientButton type="button" data-testid="remote-window-quickbar-send-file" aria-label="发文件并定位" title="传输文件到远端下载目录并弹窗定位" disabled={!fileTransferSupported} onClick={() => sendFileRevealInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>发文件</AmbientButton>
              <AmbientButton type="button" data-testid="remote-window-quickbar-clipboard" aria-label="剪贴板" title="选择图片写入远程剪贴板（不自动粘贴）" disabled={!imagePasteSupported} onClick={() => clipboardImageInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>写剪贴板</AmbientButton>
              <AmbientButton
                type="button"
                data-testid="remote-window-quickbar-shortcut-edit"
                aria-label="编辑快捷键"
                onClick={() => onOpenShortcutEditor?.()}
                style={{ ...REMOTE_WINDOW_BUTTON_STYLE, color: 'var(--zterm-settings-accent)' }}
              >
                + 快捷键
              </AmbientButton>
            </div>
          </div>
        </>
      ) : null}
      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <AmbientInput
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          data-testid="remote-window-quickbar-image-input"
          style={{ display: 'none' }}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            if (files.length > 0) {
              void handlePickedImages(files, false);
            }
          }}
        />
        <AmbientInput
          ref={clipboardImageInputRef}
          type="file"
          accept="image/*"
          multiple
          data-testid="remote-window-quickbar-clipboard-input"
          style={{ display: 'none' }}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            if (files.length > 0) {
              void handlePickedImages(files, true);
            }
          }}
        />
        <AmbientInput
          ref={fileInputRef}
          type="file"
          data-testid="remote-window-quickbar-file-input"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            void handlePickedFile(file);
          }}
        />
        <AmbientInput
          ref={sendFileRevealInputRef}
          type="file"
          data-testid="remote-window-quickbar-send-file-input"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            void handlePickedSendFileReveal(file);
          }}
        />
      </div>
      {!shortcutsOnly ? (
        <div style={{ display: 'flex', gap: 6 }}>
          {inputFocused ? (
            <AmbientButton type="button" aria-label="展开快捷按键" onPointerDown={(e) => e.preventDefault()} onClick={() => setInputFocused(false)} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, minWidth: 36, padding: '0 8px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 16, height: 16 }}>
                {MINIMAL_ICON_SPECS.keyboard.rects?.map((r, i) => <rect key={i} x={r.x} y={r.y} width={r.width} height={r.height} rx={r.rx} />)}
                {MINIMAL_ICON_SPECS.keyboard.paths.map((d, i) => <path key={i} d={d} />)}
              </svg>
            </AmbientButton>
          ) : null}
          <AmbientInput ref={draftInputRef} aria-label="发送到串流窗口" value={draft} onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); submitDraft(); } }} placeholder="输入并发送到远程窗口" style={{ flex: 1, minWidth: 0, height: 36, padding: '0 11px', border: '1px solid var(--zterm-settings-border)', borderRadius: 10, background: 'var(--zterm-settings-field)', color: 'inherit', outline: 'none' }} />
          <AmbientButton type="button" aria-label="发送文本" onPointerDown={(event) => event.preventDefault()} onClick={submitDraft} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, background: 'var(--zterm-skeu-material)', color: 'var(--zterm-settings-accent)' }}>发送</AmbientButton>
        </div>
      ) : null}
      <span style={{ fontSize: 10, opacity: 0.45, textAlign: 'right', display: 'none' }}>inset {Math.round(keyboardInsetPx)}px</span>
    </div>
  );
}
