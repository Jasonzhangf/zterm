import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CLIPBOARD_FILTER_LABELS,
  createQuickPhraseDraftFromClipboard,
  filterAndSortClipboardEntries,
  removeQuickPhrase,
  upsertClipboardHistoryEntry,
  upsertQuickPhrase,
  type ClipboardFilterMode,
  type ClipboardHistoryItem,
  type QuickPhraseItem,
} from '@zterm/shared';
import { getBrowserStorage } from '../lib/browser-storage';
import { DeviceClipboardPlugin, isNativeClipboardSupported } from '../plugins/DeviceClipboardPlugin';

export interface ClipboardHubDrawerProps {
  open: boolean;
  onClose: () => void;
  onSendTextToRemote: (text: string) => void;
  hasActiveRemoteTarget: boolean;
}

type ClipboardTab = 'local' | 'shared' | 'phrases';

const LOCAL_CLIPBOARD_KEY = 'zterm:android:clipboard-history:v1';
const SHARED_CLIPBOARD_KEY = 'zterm:android:shared-clipboard:v1';
const QUICK_PHRASES_KEY = 'zterm:android:quick-phrases:v1';

const FILTER_MODES: readonly ClipboardFilterMode[] = [
  'mixed-chronological',
  'text-only',
  'images-only',
];

function readStoredList<T>(key: string): T[] {
  const storage = getBrowserStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeStoredList<T>(key: string, items: readonly T[]): void {
  const storage = getBrowserStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export function ClipboardHubDrawer({
  open,
  onClose,
  onSendTextToRemote,
  hasActiveRemoteTarget,
}: ClipboardHubDrawerProps) {
  const [tab, setTab] = useState<ClipboardTab>('local');
  const [filterMode, setFilterMode] = useState<ClipboardFilterMode>('mixed-chronological');
  const [localItems, setLocalItems] = useState<ClipboardHistoryItem[]>(() => readStoredList(LOCAL_CLIPBOARD_KEY));
  const [sharedItems, setSharedItems] = useState<ClipboardHistoryItem[]>(() => readStoredList(SHARED_CLIPBOARD_KEY));
  const [quickPhrases, setQuickPhrases] = useState<QuickPhraseItem[]>(() => readStoredList(QUICK_PHRASES_KEY));
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [phraseEditorOpen, setPhraseEditorOpen] = useState(false);
  const [editingPhraseId, setEditingPhraseId] = useState<string | undefined>(undefined);
  const [phraseTitle, setPhraseTitle] = useState('');
  const [phraseContent, setPhraseContent] = useState('');

  const captureLocalClipboard = useCallback(async () => {
    try {
      let text = '';
      if (isNativeClipboardSupported()) {
        const res = await DeviceClipboardPlugin.readText();
        text = res.value ?? '';
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        text = await navigator.clipboard.readText().catch(() => '');
      }
      if (!text) return;
      const nowMs = Date.now();
      setLocalItems((prev) => {
        const next = [...upsertClipboardHistoryEntry(prev, {
          entryId: `clip-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          kind: 'text',
          text,
          sourceDevice: 'Android',
          createdAt: new Date(nowMs).toISOString(),
          updatedAtMs: nowMs,
        })];
        writeStoredList(LOCAL_CLIPBOARD_KEY, next);
        return next;
      });
    } catch {
      // ignore clipboard read permission errors
    }
  }, []);

  useEffect(() => {
    if (open) {
      void captureLocalClipboard();
    }
  }, [open, captureLocalClipboard]);

  const visibleEntries = useMemo(() => {
    const source = tab === 'shared' ? sharedItems : localItems;
    return filterAndSortClipboardEntries(source, filterMode);
  }, [tab, localItems, sharedItems, filterMode]);

  const handleSendText = (text: string) => {
    if (!hasActiveRemoteTarget) {
      setErrorText('当前没有活跃终端会话，请先打开一个终端。');
      return;
    }
    onSendTextToRemote(text);
    setStatusText('已发送到当前远端终端');
  };

  const handleAddClipboardToPhrase = (item: ClipboardHistoryItem) => {
    const draft = createQuickPhraseDraftFromClipboard(item);
    setEditingPhraseId(undefined);
    setPhraseTitle(draft.title);
    setPhraseContent(draft.content);
    setPhraseEditorOpen(true);
    setTab('phrases');
  };

  const handleSavePhrase = () => {
    if (!phraseContent.trim()) {
      setErrorText('短语内容不能为空');
      return;
    }
    setErrorText(null);
    const next = [...upsertQuickPhrase(quickPhrases, {
      phraseId: editingPhraseId,
      title: phraseTitle.trim(),
      content: phraseContent,
    })];
    setQuickPhrases(next);
    writeStoredList(QUICK_PHRASES_KEY, next);
    setPhraseEditorOpen(false);
    setEditingPhraseId(undefined);
    setPhraseTitle('');
    setPhraseContent('');
    setStatusText('已保存快捷短语');
  };

  const handleDeletePhrase = (phraseId: string) => {
    const next = [...removeQuickPhrase(quickPhrases, phraseId)];
    setQuickPhrases(next);
    writeStoredList(QUICK_PHRASES_KEY, next);
  };

  const handleShareItem = (item: ClipboardHistoryItem) => {
    const next = [...upsertClipboardHistoryEntry(sharedItems, {
      ...item,
      shared: true,
      updatedAtMs: Date.now(),
    })];
    setSharedItems(next);
    writeStoredList(SHARED_CLIPBOARD_KEY, next);
    setStatusText('已加入远程共享剪贴板');
  };

  if (!open) return null;

  return (
    <div
      data-testid="android-clipboard-hub-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="剪贴板与快捷短语"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 960,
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
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>剪贴板与快捷短语</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => void captureLocalClipboard()} style={{ padding: '6px 10px', borderRadius: 8 }}>
              读取本机
            </button>
            <button type="button" onClick={onClose} style={{ padding: '6px 10px', borderRadius: 8 }}>
              关闭
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" onClick={() => setTab('local')} style={{ padding: '6px 10px', borderRadius: 8, fontWeight: tab === 'local' ? 700 : 400 }}>
            本机 ({localItems.length})
          </button>
          <button type="button" onClick={() => setTab('shared')} style={{ padding: '6px 10px', borderRadius: 8, fontWeight: tab === 'shared' ? 700 : 400 }}>
            共享 ({sharedItems.length})
          </button>
          <button type="button" onClick={() => setTab('phrases')} style={{ padding: '6px 10px', borderRadius: 8, fontWeight: tab === 'phrases' ? 700 : 400 }}>
            快捷短语 ({quickPhrases.length})
          </button>
        </div>

        {tab !== 'phrases' && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {FILTER_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                data-testid={`android-clipboard-filter-${mode}`}
                onClick={() => setFilterMode(mode)}
                style={{ padding: '4px 8px', borderRadius: 8, fontSize: 12, fontWeight: filterMode === mode ? 700 : 400 }}
              >
                {CLIPBOARD_FILTER_LABELS[mode]}
              </button>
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

        {tab === 'phrases' ? (
          <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              onClick={() => {
                setEditingPhraseId(undefined);
                setPhraseTitle('');
                setPhraseContent('');
                setPhraseEditorOpen(true);
              }}
              style={{ padding: '8px 12px', borderRadius: 8, fontWeight: 600 }}
            >
              + 新建快捷短语
            </button>

            {phraseEditorOpen && (
              <div style={{ padding: 10, borderRadius: 10, background: 'rgba(59,130,246,0.1)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  type="text"
                  placeholder="短语标题"
                  value={phraseTitle}
                  onChange={(e) => setPhraseTitle(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 8 }}
                />
                <textarea
                  rows={3}
                  placeholder="短语内容"
                  value={phraseContent}
                  onChange={(e) => setPhraseContent(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 8 }}
                />
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button type="button" onClick={() => setPhraseEditorOpen(false)}>取消</button>
                  <button type="button" onClick={handleSavePhrase}>保存短语</button>
                </div>
              </div>
            )}

            {quickPhrases.map((p) => (
              <div key={p.phraseId} style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.04)', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{p.title}</div>
                  <div style={{ fontSize: 12, opacity: 0.78, wordBreak: 'break-all' }}>{p.content}</div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" onClick={() => handleSendText(p.content)}>发送</button>
                  <button type="button" onClick={() => handleDeletePhrase(p.phraseId)}>删</button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 120 }}>
            {visibleEntries.length === 0 ? (
              <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center', padding: 20 }}>
                当前筛选模式下暂无剪贴板内容
              </div>
            ) : (
              visibleEntries.map((item) => (
                <div key={item.entryId} style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.04)', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    {item.kind === 'image' && item.imagePngBase64 ? (
                      <img src={`data:image/png;base64,${item.imagePngBase64}`} alt="剪贴板图片" style={{ maxHeight: 60, borderRadius: 6 }} />
                    ) : (
                      <div style={{ fontSize: 12, wordBreak: 'break-all' }}>{item.text}</div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {item.kind === 'text' && item.text && (
                      <>
                        <button type="button" onClick={() => handleSendText(item.text!)}>发送</button>
                        <button type="button" onClick={() => handleAddClipboardToPhrase(item)}>存短语</button>
                      </>
                    )}
                    {tab === 'local' && (
                      <button type="button" onClick={() => handleShareItem(item)}>共享</button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
