// @policy-table
import {
  REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS,
  REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS,
  REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS,
} from '@zterm/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AmbientButton, AmbientInput, MinimalIcon as RemoteWindowIcon, type MinimalIconName as RemoteWindowIconName } from '../ambient';
import type { RemoteWindowShortcutAction } from '../../lib/remote-window-shortcut-actions';
import { REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE } from '../../lib/mobile-ui';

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
  onRemoteClipboard?: (direction: 'pull' | 'paste') => Promise<void>;
  shortcutsOnly?: boolean;
  pcKeyboardOpen?: boolean;
  onTogglePcKeyboard?: () => void;
  onStageRelayout?: () => void;
}

const KEY_SYMBOL_DISPLAY_TABLE: Readonly<Record<string, {
  readonly display?: string;
  readonly iconName?: RemoteWindowIconName;
  readonly shortLabel?: string;
  readonly ariaLabel: string;
  readonly title: string;
}>> = Object.freeze({
  'rw-preset-esc': { iconName: 'kbd-esc', shortLabel: 'Esc', ariaLabel: 'Esc', title: 'Esc' },
  'rw-preset-bksp': { iconName: 'kbd-backspace', ariaLabel: 'Bksp', title: 'Backspace' },
  'rw-preset-enter': { iconName: 'kbd-enter', ariaLabel: 'Enter', title: 'Enter' },
  'rw-preset-tab': { iconName: 'kbd-tab', shortLabel: 'Tab', ariaLabel: 'Tab', title: 'Tab' },
  'rw-preset-space': { iconName: 'kbd-space', ariaLabel: 'Space', title: 'Space' },
  'rw-preset-arrow-up': { iconName: 'kbd-arrow-up', ariaLabel: '↑', title: '上' },
  'rw-preset-arrow-down': { iconName: 'kbd-arrow-down', ariaLabel: '↓', title: '下' },
  'rw-preset-arrow-left': { iconName: 'kbd-arrow-left', ariaLabel: '←', title: '左' },
  'rw-preset-arrow-right': { iconName: 'kbd-arrow-right', ariaLabel: '→', title: '右' },
  'rw-preset-cmd-c': { display: '⌘C', ariaLabel: '远端复制', title: '远端复制 (⌘C)' },
  'rw-preset-cmd-v': { display: '⌘V', ariaLabel: '远端粘贴', title: '远端粘贴 (⌘V)' },
});

const ARROW_KEY_IDS = new Set([
  'rw-preset-arrow-up',
  'rw-preset-arrow-down',
  'rw-preset-arrow-left',
  'rw-preset-arrow-right',
]);

const SIX_KEY_CLUSTER_IDS = new Set([
  'rw-preset-esc',
  'rw-preset-bksp',
  'rw-preset-arrow-up',
  'rw-preset-arrow-down',
  'rw-preset-arrow-left',
  'rw-preset-arrow-right',
]);

const UTILITY_KEY_IDS = new Set([
  'rw-preset-tab',
  'rw-preset-space',
  'rw-preset-enter',
]);

const GRID_CELL_BTN_STYLE = {
  minWidth: 0,
  width: '100%',
  padding: '0 6px',
  fontSize: 12,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
} as const;

const KEYPAD_KEY_BTN_STYLE = {
  minWidth: 0,
  width: '100%',
  padding: 0,
  fontSize: 15,
} as const;

const REMOTE_WINDOW_BUTTON_STYLE = {
  minWidth: 'var(--rw-key-min, 44px)',
  height: 'var(--rw-key-height, 44px)',
  padding: '0 var(--rw-key-inset, 13px)',
  minHeight: 0,
  fontSize: 'var(--rw-key-font, 14px)',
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
  onRemoteClipboard,
  shortcutsOnly = false,
}: RemoteWindowQuickBarBodyProps) {
const [collapsed, setCollapsed] = useState(false);
const [inputFocused, setInputFocused] = useState(false);
const [draft, setDraft] = useState<string>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.quickbarDraft.read(),
  );
useEffect(() => {
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.quickbarDraft.write(draft);
  }, [draft]);
const [transferStatus, setTransferStatus] = useState<string | null>(null);
const [clipboardBusy, setClipboardBusy] = useState(false);
const [clipboardNotice, setClipboardNotice] = useState('');
useEffect(() => {
return (!clipboardNotice) ? (() => { return; })() : (() => {
const timer = window.setTimeout(() => setClipboardNotice(''), 2500);
return () => window.clearTimeout(timer);
})();
}, [clipboardNotice]);
const transferClipboard = async (direction: 'pull' | 'paste') => {
return (!onRemoteClipboard || clipboardBusy) ? (() => { return; })() : (async () => {
setClipboardBusy(true);
setClipboardNotice('');
try {
      await onRemoteClipboard(direction);
      ((direction === 'pull') ? (() => { setClipboardNotice('已复制到手机剪贴板'); })() : undefined);
    } catch (error) {
      setClipboardNotice(error instanceof Error ? error.message : String(error));
    } finally { setClipboardBusy(false); }
})();
};
const clipboardButtons = <>
    <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-phone-paste" aria-label="手机贴入"
      title="将手机剪贴板文本输入到远程窗口" disabled={!onRemoteClipboard || clipboardBusy}
      onClick={() => void transferClipboard('paste')} style={REMOTE_WINDOW_BUTTON_STYLE}>贴入</AmbientButton>
    <AmbientButton variant="quickbar" type="button" aria-label="取回主机剪贴板文字"
      title="将主机剪贴板文字复制到手机" disabled={!onRemoteClipboard || clipboardBusy}
      onClick={() => void transferClipboard('pull')} style={REMOTE_WINDOW_BUTTON_STYLE}>取回</AmbientButton>
  </>;
const isComboShortcut = useCallback((action: RemoteWindowShortcutAction) => (
    Boolean(action.keyInput && (action.keyInput.metaKey || action.keyInput.ctrlKey || action.keyInput.altKey || action.keyInput.shiftKey))
    || /⌘|Ctrl|Alt|Shift|\+/i.test(action.label)
  ), []);
const singleShortcutItems = useMemo(() => shortcutItems.filter((a) => !isComboShortcut(a)), [isComboShortcut, shortcutItems]);
const comboShortcutItems = useMemo(() => shortcutItems.filter((a) => isComboShortcut(a)), [isComboShortcut, shortcutItems]);
const streamUtilityKeys = useMemo(() => {
    const map = new Map<string, RemoteWindowShortcutAction>();
    for (const action of singleShortcutItems) {
      ((UTILITY_KEY_IDS.has(action.id)) ? (() => { map.set(action.id, action); })() : undefined);
    }
    return map;
  }, [singleShortcutItems]);
const streamSixKeys = useMemo(() => {
    const map = new Map<string, RemoteWindowShortcutAction>();
    for (const action of singleShortcutItems) {
      ((SIX_KEY_CLUSTER_IDS.has(action.id)) ? (() => { map.set(action.id, action); })() : undefined);
    }
    return map;
  }, [singleShortcutItems]);
const nonClusterSingleShortcutItems = useMemo(
    () => singleShortcutItems.filter((a) => !SIX_KEY_CLUSTER_IDS.has(a.id)),
    [singleShortcutItems],
  );
const extraBuiltInKeyItems = useMemo(
    () => singleShortcutItems.filter((a) => Boolean(a.builtIn && a.keyInput && !SIX_KEY_CLUSTER_IDS.has(a.id) && !UTILITY_KEY_IDS.has(a.id))),
    [singleShortcutItems],
  );
const hasSixKeyCluster = Array.from(ARROW_KEY_IDS).some((id) => streamSixKeys.has(id));
const streamTopComboItems = useMemo(() => {
const sidebarIdx = comboShortcutItems.findIndex((a) => a.id === 'rw-preset-sidebar-toggle' || a.label.includes('边栏'));
return (sidebarIdx <= 0) ? (() => { return comboShortcutItems; })() : (() => {
const next = comboShortcutItems.slice();
const [sidebar] = next.splice(sidebarIdx, 1);
next.unshift(sidebar);
return next;
})();
}, [comboShortcutItems]);
const [repeatingId, setRepeatingId] = useState<string | null>(null);
const longPressTimerRef = useRef<number | null>(null);
const repeatIntervalRef = useRef<number | null>(null);
const longPressTriggeredRef = useRef(false);
const stopRepeating = useCallback(() => {
    ((repeatIntervalRef.current !== null) ? (() => {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    })() : undefined);
    setRepeatingId(null);
  }, []);
const clearLongPressTimer = useCallback(() => {
    ((longPressTimerRef.current !== null) ? (() => {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    })() : undefined);
  }, []);
useEffect(() => () => {
    clearLongPressTimer();
    ((repeatIntervalRef.current !== null) ? (() => {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    })() : undefined);
  }, [clearLongPressTimer]);
const fireShortcutAction = useCallback((action: RemoteWindowShortcutAction) => {
    ((action.keyInput) ? (() => {
      onSendRemoteKeyboardInput?.(action.keyInput);
    })() : (() => { ((action.sequence) ? (() => {
      onSendSequence?.(action.sequence);
    })() : undefined); })());
    onShortcutUse?.(action.id);
  }, [onSendRemoteKeyboardInput, onSendSequence, onShortcutUse]);
const renderShortcutBtn = (action: RemoteWindowShortcutAction, extraStyle?: Record<string, string | number>) => {
    const isRepeating = repeatingId === action.id;
    const symbolSpec = KEY_SYMBOL_DISPLAY_TABLE[action.id];
    const displayLabel = symbolSpec?.display ?? action.label;
    const ariaLabel = symbolSpec?.ariaLabel ?? (action.label === '远端⌘C' ? '远端复制' : action.label === '远端⌘V' ? '远端粘贴' : action.label);
    return (
      <AmbientButton variant="quickbar"
        key={action.id}
        type="button"
        data-testid={action.builtIn ? undefined : 'remote-window-quickbar-custom-shortcut'}
        aria-label={ariaLabel}
        title={symbolSpec?.title}
        onPointerDown={(event) => {
return (event.button !== 0) ? (() => { return; })() : (() => {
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
})();
}}
        onPointerUp={clearLongPressTimer}
        onPointerCancel={clearLongPressTimer}
        onPointerLeave={clearLongPressTimer}
        onClick={() => {
return (longPressTriggeredRef.current) ? (() => {
            longPressTriggeredRef.current = false;
            return;
          })() : (repeatingId === action.id) ? (() => {
            stopRepeating();
            return;
          })() : (() => {
fireShortcutAction(action);
})();
}}
        style={{
          ...REMOTE_WINDOW_BUTTON_STYLE,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 3,
          ...(extraStyle ?? {}),
          ...(isRepeating
            ? {
              background: 'var(--zterm-settings-warning-soft)',
              color: 'var(--zterm-settings-warning)',
              borderColor: 'currentColor',
            }
            : {}),
        }}
      >
        {isRepeating ? <RemoteWindowIcon name="kbd-repeat" size={13} /> : null}
        {symbolSpec?.iconName ? (
          <>
            <RemoteWindowIcon name={symbolSpec.iconName} size={symbolSpec.shortLabel ? 15 : 16} />
            {symbolSpec.shortLabel ? <span style={{ fontSize: 11, fontWeight: 700, lineHeight: 1 }}>{symbolSpec.shortLabel}</span> : null}
          </>
        ) : displayLabel}
      </AmbientButton>
    );
  };
const renderUtilityKeypad = () => {
const tab = streamUtilityKeys.get('rw-preset-tab');
const space = streamUtilityKeys.get('rw-preset-space');
const enter = streamUtilityKeys.get('rw-preset-enter');
return (!tab && !space && !enter) ? (() => { return null; })() : (() => {
return (
      <div
        data-testid="remote-window-utility-keypad"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(2, var(--rw-key-height, 36px))',
          gap: 5,
          padding: 4,
          borderRadius: 12,
          border: 'none',
          background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
          boxSizing: 'border-box',
        }}
      >
        {tab ? renderShortcutBtn(tab, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '1 / 2', gridRow: '1 / 2' }) : null}
        {space ? renderShortcutBtn(space, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '2 / 3', gridRow: '1 / 2' }) : null}
        {enter ? renderShortcutBtn(enter, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '1 / 3', gridRow: '2 / 3' }) : null}
      </div>
    );
})();
};
const renderSixKeyCluster = () => {
return (!hasSixKeyCluster) ? (() => { return null; })() : (() => {
const esc = streamSixKeys.get('rw-preset-esc');
const up = streamSixKeys.get('rw-preset-arrow-up');
const bksp = streamSixKeys.get('rw-preset-bksp');
const left = streamSixKeys.get('rw-preset-arrow-left');
const down = streamSixKeys.get('rw-preset-arrow-down');
const right = streamSixKeys.get('rw-preset-arrow-right');
return (
      <div
        data-testid="remote-window-arrow-cluster"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(2, var(--rw-key-height, 36px))',
          gap: 5,
          padding: 4,
          borderRadius: 12,
          border: 'none',
          background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
          boxSizing: 'border-box',
        }}
      >
        {esc ? renderShortcutBtn(esc, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '1 / 2', gridRow: '1 / 2' }) : null}
        {up ? renderShortcutBtn(up, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '2 / 3', gridRow: '1 / 2' }) : null}
        {bksp ? renderShortcutBtn(bksp, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '3 / 4', gridRow: '1 / 2' }) : null}
        {left ? renderShortcutBtn(left, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '1 / 2', gridRow: '2 / 3' }) : null}
        {down ? renderShortcutBtn(down, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '2 / 3', gridRow: '2 / 3' }) : null}
        {right ? renderShortcutBtn(right, { ...KEYPAD_KEY_BTN_STYLE, border: 'none', gridColumn: '3 / 4', gridRow: '2 / 3' }) : null}
      </div>
    );
})();
};
const imageInputRef = useRef<HTMLInputElement | null>(null);
const clipboardImageInputRef = useRef<HTMLInputElement | null>(null);
const fileInputRef = useRef<HTMLInputElement | null>(null);
const sendFileRevealInputRef = useRef<HTMLInputElement | null>(null);
const draftInputRef = useRef<HTMLInputElement | null>(null);
const pendingEnterTimerRef = useRef<number | null>(null);
useEffect(() => () => {
    ((pendingEnterTimerRef.current !== null) ? (() => {
      window.clearTimeout(pendingEnterTimerRef.current);
      pendingEnterTimerRef.current = null;
    })() : undefined);
  }, []);
const submitDraft = useCallback(() => {
const text = draftInputRef.current?.value ?? draft;
return (!text) ? (() => { return; })() : (() => {
onSessionDraftSend?.(text);
setDraft('');
((draftInputRef.current) ? (() => {
      draftInputRef.current.value = '';
    })() : undefined);
((!text.endsWith('\r') && !text.endsWith('\n')) ? (() => {
      ((pendingEnterTimerRef.current !== null) ? (() => {
        window.clearTimeout(pendingEnterTimerRef.current);
      })() : undefined);
      pendingEnterTimerRef.current = window.setTimeout(() => {
        pendingEnterTimerRef.current = null;
        onSessionDraftSend?.('\r');
      }, 2000);
    })() : undefined);
})();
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
return (files.length === 0 || !targetSessionId) ? (() => { return; })() : (async () => {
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
        for (let __policyOnce11 = (i + 1 < files.length) ? 1 : 0; __policyOnce11-- > 0;) {
          await new Promise((resolve) => window.setTimeout(resolve, 260));
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : '传图失败';
        setUploadPreviews((prev) => prev.map((p) => (p.id === entry.id ? { ...p, status: 'error', error: msg } : p)));
        setTransferStatus(`传图失败：${msg}`);
      }
    }
((okCount === files.length) ? (() => {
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
    })() : undefined);
})();
}, [activeSessionId, onImagePaste]);
const handlePickedFile = useCallback(async (file: File | undefined) => {
const targetSessionId = activeSessionId?.trim();
return (!file || !targetSessionId) ? (() => { return; })() : (async () => {
setTransferStatus('正在传文件并粘贴路径…');
try {
      await onFileAttach?.(targetSessionId, file);
      setTransferStatus('文件已传输并粘贴路径');
    } catch (error) {
      setTransferStatus(error instanceof Error ? `传文件失败：${error.message}` : '传文件失败');
    }
})();
}, [activeSessionId, onFileAttach]);
const handlePickedSendFileReveal = useCallback(async (file: File | undefined) => {
const targetSessionId = activeSessionId?.trim();
return (!file || !targetSessionId) ? (() => { return; })() : (async () => {
setTransferStatus('正在发文件到远端下载目录…');
try {
      await onFileAttach?.(targetSessionId, file, { pasteTarget: { kind: 'downloads-reveal' } });
      setTransferStatus('已发到远端下载目录并打开定位');
    } catch (error) {
      setTransferStatus(error instanceof Error ? `发文件失败：${error.message}` : '发文件失败');
    }
})();
}, [activeSessionId, onFileAttach]);
return (collapsed) ? (() => {
    return (
      <AmbientButton variant="quickbar"
        type="button"
        data-testid="remote-window-quickbar-collapsed"
        aria-label="展开串流快捷栏"
        onClick={() => setCollapsed(false)}
        style={{ ...REMOTE_WINDOW_BUTTON_STYLE, minWidth: 48, borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
      >
        <RemoteWindowIcon name="keyboard" size={16} />
      </AmbientButton>
    );
  })() : (() => {
return (
    <div
      data-testid="remote-window-quickbar"
      ref={(node) => {
        ((node) ? (() => { onMeasuredHeightChange?.(node.getBoundingClientRect().height); })() : undefined);
      }}
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0, padding: '7px 8px', border: '1px solid var(--zterm-panel-border)', borderRadius: 16, background: 'var(--zterm-panel-bg)', color: 'var(--zterm-panel-text)', boxSizing: 'border-box' }}
    >
      {clipboardNotice && <span role="status" style={{ fontSize: 12 }}>{clipboardNotice}</span>}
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
            background: 'var(--zterm-panel-bg)',
            color: 'var(--zterm-panel-text)',
            boxShadow: 'var(--zterm-settings-shadow)',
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
                  className="stream-upload"
                  data-status={item.status}
                  style={{
                    position: 'relative',
                    flex: '0 0 auto',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 8px 3px 4px',
                    borderRadius: 10,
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
                    <span style={{ fontSize: 10, maxWidth: 92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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
                    style={{ background: 'transparent', border: 'none', color: 'inherit', fontSize: 12, padding: '0 2px', cursor: 'pointer' }}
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
          <div data-testid="remote-window-quickbar-row-1" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, width: '100%' }}>
            <div data-testid="remote-window-quickbar-scroll-row-1" style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, width: '100%' }}>
              <div
                data-testid="remote-window-quickbar-transfer-grid"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: 6,
                  width: '100%',
                }}
              >
                <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-phone-paste" aria-label="手机贴入"
                  title="将手机剪贴板文本输入到远程窗口" disabled={!onRemoteClipboard || clipboardBusy}
                  onClick={() => void transferClipboard('paste')} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, ...GRID_CELL_BTN_STYLE }}>贴入</AmbientButton>
                <AmbientButton variant="quickbar" type="button" aria-label="取回主机剪贴板文字"
                  title="将主机剪贴板文字复制到手机" disabled={!onRemoteClipboard || clipboardBusy}
                  onClick={() => void transferClipboard('pull')} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, ...GRID_CELL_BTN_STYLE }}>取回</AmbientButton>
                <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-image" aria-label="图片"
                  title="选择图片并粘贴到远程窗口" disabled={!imagePasteSupported}
                  onClick={() => imageInputRef.current?.click()} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, ...GRID_CELL_BTN_STYLE }}>传图</AmbientButton>
                <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-send-file" aria-label="发文件并定位"
                  title="传输文件到远端下载目录并弹窗定位" disabled={!fileTransferSupported}
                  onClick={() => sendFileRevealInputRef.current?.click()} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, ...GRID_CELL_BTN_STYLE }}>发文件</AmbientButton>
              </div>
              <div
                data-testid="remote-window-quickbar-keypad-grid"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)',
                  gap: 8,
                  alignItems: 'stretch',
                  width: '100%',
                }}
              >
                {renderUtilityKeypad()}
                {renderSixKeyCluster()}
              </div>
              {extraBuiltInKeyItems.length > 0 ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, width: '100%' }}>
                  {extraBuiltInKeyItems.map((action) => renderShortcutBtn(action, GRID_CELL_BTN_STYLE))}
                </div>
              ) : null}
            </div>
          </div>
          <details
            data-testid="remote-window-quickbar-advanced"
            style={{
              width: '100%',
              padding: '6px 8px',
              borderRadius: 10,
              border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 65%, transparent)',
              background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
              boxSizing: 'border-box',
            }}
          >
            <summary style={{ fontSize: 11, fontWeight: 700, color: 'var(--zterm-panel-muted)', cursor: 'pointer', listStylePosition: 'inside' }}>
              更多组合键与扩展传输
            </summary>
            <div data-testid="remote-window-quickbar-row-2" style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, width: '100%', paddingTop: 6 }}>
              <div
                data-testid="remote-window-quickbar-scroll-row-2"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: 6,
                  width: '100%',
                  minWidth: 0,
                }}
              >
                {streamTopComboItems.map((action) => renderShortcutBtn(action, GRID_CELL_BTN_STYLE))}
                <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-file" aria-label="文件" title="选择文件传输并粘贴路径" disabled={!fileTransferSupported} onClick={() => fileInputRef.current?.click()} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, ...GRID_CELL_BTN_STYLE }}>传文件</AmbientButton>
                <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-clipboard" aria-label="剪贴板" title="选择图片写入远程剪贴板（不自动粘贴）" disabled={!imagePasteSupported} onClick={() => clipboardImageInputRef.current?.click()} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, ...GRID_CELL_BTN_STYLE }}>写剪贴板</AmbientButton>
                <AmbientButton variant="quickbar"
                  type="button"
                  data-testid="remote-window-quickbar-shortcut-edit"
                  aria-label="编辑快捷键"
                  onClick={() => onOpenShortcutEditor?.()}
                  style={{
                    ...REMOTE_WINDOW_BUTTON_STYLE,
                    ...GRID_CELL_BTN_STYLE,
                    borderStyle: 'dashed',
                  }}
                >
                  + 快捷键
                </AmbientButton>
              </div>
            </div>
          </details>
        </>
      ) : !inputFocused ? (
        <>
          <div data-testid="remote-window-quickbar-row-1" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div data-testid="remote-window-quickbar-fixed-row-1" style={{ flexShrink: 0, display: 'flex', gap: 5, paddingRight: 6, borderRight: '1px solid var(--zterm-settings-border)' }}>
              <AmbientButton variant="quickbar" type="button" aria-label={keyboardVisible ? '隐藏键盘' : '显示键盘'} aria-pressed={keyboardVisible} onClick={() => onToggleKeyboard?.()} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><RemoteWindowIcon name="keyboard" size={16} /></AmbientButton>
              {clipboardButtons}
            </div>
            <div data-testid="remote-window-quickbar-scroll-row-1" style={{ flex: 1, minWidth: 0, display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
              {nonClusterSingleShortcutItems.map((action) => renderShortcutBtn(action))}
              {renderSixKeyCluster()}
            </div>
            <AmbientButton variant="quickbar" type="button" aria-label="收起串流快捷栏" onClick={() => setCollapsed(true)} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, flexShrink: 0, minWidth: 32, width: 32, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><RemoteWindowIcon name="minus" size={15} /></AmbientButton>
          </div>
          <div data-testid="remote-window-quickbar-row-2" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div data-testid="remote-window-quickbar-fixed-row-2" style={{ flexShrink: 0, display: 'flex', gap: 5, paddingRight: 6, borderRight: '1px solid var(--zterm-settings-border)' }}>
              <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-image" aria-label="图片" title="选择图片并粘贴到远程窗口" disabled={!imagePasteSupported} onClick={() => imageInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>传图</AmbientButton>
              <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-file" aria-label="文件" title="选择文件传输并粘贴路径" disabled={!fileTransferSupported} onClick={() => fileInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>传文件</AmbientButton>
            </div>
            <div data-testid="remote-window-quickbar-scroll-row-2" style={{ flex: 1, minWidth: 0, display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
              {comboShortcutItems.map((action) => renderShortcutBtn(action))}
              <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-send-file" aria-label="发文件并定位" title="传输文件到远端下载目录并弹窗定位" disabled={!fileTransferSupported} onClick={() => sendFileRevealInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>发文件</AmbientButton>
              <AmbientButton variant="quickbar" type="button" data-testid="remote-window-quickbar-clipboard" aria-label="剪贴板" title="选择图片写入远程剪贴板（不自动粘贴）" disabled={!imagePasteSupported} onClick={() => clipboardImageInputRef.current?.click()} style={REMOTE_WINDOW_BUTTON_STYLE}>写剪贴板</AmbientButton>
              <AmbientButton variant="quickbar"
                type="button"
                data-testid="remote-window-quickbar-shortcut-edit"
                aria-label="编辑快捷键"
                onClick={() => onOpenShortcutEditor?.()}
                style={REMOTE_WINDOW_BUTTON_STYLE}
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
            ((files.length > 0) ? (() => {
              void handlePickedImages(files, false);
            })() : undefined);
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
            ((files.length > 0) ? (() => {
              void handlePickedImages(files, true);
            })() : undefined);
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
            <AmbientButton variant="quickbar" type="button" aria-label="展开快捷按键" onPointerDown={(e) => e.preventDefault()} onClick={() => setInputFocused(false)} style={{ ...REMOTE_WINDOW_BUTTON_STYLE, minWidth: 36, padding: '0 8px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              <RemoteWindowIcon name="keyboard" size={16} />
            </AmbientButton>
          ) : null}
          <AmbientInput ref={draftInputRef} aria-label="发送到串流窗口" value={draft} onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { ((event.key === 'Enter') ? (() => { event.preventDefault(); submitDraft(); })() : undefined); }} placeholder="输入并发送到远程窗口" style={{ flex: 1, minWidth: 0, height: 44, padding: '0 11px', border: '1px solid var(--zterm-settings-border)', borderRadius: 14, background: 'var(--zterm-settings-field)', color: 'var(--zterm-panel-text)', outline: 'none', boxSizing: 'border-box' }} />
          <AmbientButton variant="quickbar" className="stream-send" type="button" aria-label="发送文本" onPointerDown={(event) => event.preventDefault()} onClick={submitDraft} style={REMOTE_WINDOW_BUTTON_STYLE}>发送</AmbientButton>
        </div>
      ) : null}
      <span style={{ fontSize: 10, opacity: 0.45, textAlign: 'right', display: 'none' }}>inset {Math.round(keyboardInsetPx)}px</span>
    </div>
  );
})();
}
