import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CLIPBOARD_FILTER_LABELS,
  computeClipboardContentHash,
  createQuickPhraseDraftFromClipboard,
  filterAndSortClipboardEntries,
  ZTERM_CLIPBOARD_PUSH_TOPIC,
  ZTERM_QUICK_PHRASES_PUSH_TOPIC,
  mergeQuickPhrases,
  normalizeQuickPhraseItems,
  removeQuickPhrase,
  upsertClipboardHistoryEntry,
  upsertQuickPhrase,
  visibleQuickPhrases,
  type ClipboardFilterMode,
  type ClipboardHistoryItem,
  type QuickPhraseItem,
} from '@zterm/shared';
import { getBrowserStorage } from '../lib/browser-storage';
import { AmbientButton } from '../components/ambient';
import {
  appendLocalClipboardStack,
  clearLocalClipboardStack,
  evaluateLocalClipboardSync,
  fetchClipboardHubItems,
  publishClipboardHubItem,
  pushQuickPhrases,
  readLocalClipboardStack,
  recordAppliedFromHubHash,
} from '../lib/clipboard-hub-sync-client';
import type { Host } from '../lib/types';
import {
  getLatestAppTopicPush,
  subscribeAppTopicPush,
  type AppTopicPushMessage,
} from '../lib/traversal-relay-client';
import {
  DeviceClipboardPlugin,
  isNativeClipboardSupported,
  setLocalClipboardWriteRecorder,
} from '../plugins/DeviceClipboardPlugin';

export interface ClipboardHubDrawerProps {
  open: boolean;
  onClose: () => void;
  onSendTextToRemote: (text: string) => void;
  hasActiveRemoteTarget: boolean;
  hubHost?: Host | null;
  hubHosts?: readonly Host[];
  embedded?: boolean;
  defaultTab?: ClipboardTab;
  onOpenFiles?: () => void;
}

export type ClipboardTab = 'local' | 'shared' | 'phrases';

const SHARED_CLIPBOARD_KEY = 'zterm:android:shared-clipboard:v1';
const QUICK_PHRASES_KEY = 'zterm:android:quick-phrases:v1';

setLocalClipboardWriteRecorder((text) => {
  appendLocalClipboardStack({ kind: 'text', text, sourceDevice: '本机' });
});

const DEFAULT_QUICK_PHRASE_UPDATED_AT_MS = Date.parse('2026-12-20T00:00:00.000Z');
const DEFAULT_QUICK_PHRASES: readonly QuickPhraseItem[] = [
  { phraseId: 'default-continue', title: '继续执行', content: '继续执行', createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', updatedAtMs: DEFAULT_QUICK_PHRASE_UPDATED_AT_MS },
  { phraseId: 'default-approve', title: '同意', content: '同意', createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', updatedAtMs: DEFAULT_QUICK_PHRASE_UPDATED_AT_MS },
  { phraseId: 'default-ok', title: '批准', content: '批准', createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', updatedAtMs: DEFAULT_QUICK_PHRASE_UPDATED_AT_MS },
  { phraseId: 'default-reject', title: '用户拒绝', content: '用户拒绝', createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', updatedAtMs: DEFAULT_QUICK_PHRASE_UPDATED_AT_MS },
];

const FILTER_MODES: readonly ClipboardFilterMode[] = [
  'mixed-chronological',
  'text-only',
  'images-only',
];

function readStoredList<T>(key: string): T[] {
const storage = getBrowserStorage();
if ((!storage)) return [];
try {
    const raw = storage.getItem(key);
    if ((!raw)) { return []; }
    const parsed = JSON.parse(raw!);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeStoredList<T>(key: string, items: readonly T[]): void {
const storage = getBrowserStorage();
if ((!storage)) return undefined;
try {
    storage.setItem(key, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
return undefined;
}

export function ClipboardHubDrawer({
  open,
  onClose,
  onSendTextToRemote,
  hasActiveRemoteTarget,
  hubHost,
  hubHosts,
  embedded = false,
  defaultTab = 'local',
  onOpenFiles,
}: ClipboardHubDrawerProps) {
const [tab, setTab] = useState<ClipboardTab>(defaultTab);
const [filterMode, setFilterMode] = useState<ClipboardFilterMode>('mixed-chronological');
const [localItems, setLocalItems] = useState<ClipboardHistoryItem[]>(() => readLocalClipboardStack());
const [sharedItems, setSharedItems] = useState<ClipboardHistoryItem[]>(() => readStoredList(SHARED_CLIPBOARD_KEY));
const [quickPhrases, setQuickPhrases] = useState<QuickPhraseItem[]>(() => {
    const stored = normalizeQuickPhraseItems(readStoredList<QuickPhraseItem>(QUICK_PHRASES_KEY));
    return stored.length > 0 ? visibleQuickPhrases(stored) : (onOpenFiles ? [...DEFAULT_QUICK_PHRASES] : []);
  });
const [statusText, setStatusText] = useState<string | null>(null);
const [errorText, setErrorText] = useState<string | null>(null);
const [phraseEditorOpen, setPhraseEditorOpen] = useState(false);
const [editingPhraseId, setEditingPhraseId] = useState<string | undefined>(undefined);
const [phraseTitle, setPhraseTitle] = useState('');
const [phraseContent, setPhraseContent] = useState('');
const captureLocalClipboard = useCallback(async () => {
    try {
      setErrorText(null);
      let text = '';
      if (isNativeClipboardSupported()) {
        const res = await DeviceClipboardPlugin.readText();
        text = res.value ?? '';
      } else if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') {
        text = await navigator.clipboard.readText().catch(() => '');
      }
      if ((!text)) {
        setStatusText('本机剪贴板暂无文本内容');
        return;
      }
      const syncDecision = evaluateLocalClipboardSync('text', text);
      const next = appendLocalClipboardStack({
        kind: 'text',
        text,
        contentHash: syncDecision.contentHash,
        sourceDevice: '本机',
      });
      setLocalItems(next);
      setStatusText('已读取本机剪贴板并加入历史栈');
      if ((syncDecision.action === 'ignore-hub-echo')) return;
            if ((hubHost && syncDecision.action === 'publish-to-hub')) {
        void publishClipboardHubItem(hubHost, {
          kind: 'text',
          text,
          sourceDevice: 'Android',
          contentHash: syncDecision.contentHash,
        })
          .then((remoteItems) => {
                        if ((remoteItems.length > 0)) {
              setSharedItems(remoteItems);
              writeStoredList(SHARED_CLIPBOARD_KEY, remoteItems);
            }
          })
          .catch(() => {
            // keep local item even if remote push fails
          });
      }
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : '读取本机剪贴板失败');
    }
  }, [hubHost]);
const candidateHosts = useMemo(() => {
    const list: Host[] = [];
    const seen = new Set<string>();
    for (const h of [hubHost, ...(hubHosts ?? [])]) {
      if (!h) continue;
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      list.push(h);
    }
    return list;
  }, [hubHost, hubHosts]);
const refreshSharedClipboard = useCallback(async () => {
return (candidateHosts.length === 0) ? undefined : (async () => {
try {
      const results = await Promise.allSettled(
        candidateHosts.map((host) => fetchClipboardHubItems(host)),
      );
      let merged: ClipboardHistoryItem[] = [];
      let anySuccess = false;
      for (const res of results) if ((res.status === 'fulfilled')) {
          anySuccess = true;
          for (const item of res.value) merged = [...upsertClipboardHistoryEntry(merged, item)];
        }
            if ((anySuccess)) {
        merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
        setSharedItems(merged);
        writeStoredList(SHARED_CLIPBOARD_KEY, merged);
      }
    } catch {
      // retain cached shared items if hub nodes are temporarily unreachable
    }
})();
}, [candidateHosts]);
const applyHubPush = useCallback((push: AppTopicPushMessage) => {
    const handlers: Record<string, (message: AppTopicPushMessage) => void> = {
      [ZTERM_QUICK_PHRASES_PUSH_TOPIC]: (message) => {
        const incoming = normalizeQuickPhraseItems(message.body.phrases);
        const merged = mergeQuickPhrases(normalizeQuickPhraseItems(readStoredList<QuickPhraseItem>(QUICK_PHRASES_KEY)), incoming);
        writeStoredList(QUICK_PHRASES_KEY, merged);
        setQuickPhrases(visibleQuickPhrases(merged));
      },
      [ZTERM_CLIPBOARD_PUSH_TOPIC]: (message) => {
        const incoming = Array.isArray(message.body.items) ? message.body.items as ClipboardHistoryItem[] : [];
        setSharedItems((previous) => {
          const merged = incoming.reduce<ClipboardHistoryItem[]>((acc, item) => [...upsertClipboardHistoryEntry(acc, item)], previous);
          merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
          writeStoredList(SHARED_CLIPBOARD_KEY, merged);
          return merged;
        });
      },
    };
    handlers[push.topic]?.(push);
  }, []);
useEffect(() => {
if ((!open)) return undefined;
setLocalItems(readLocalClipboardStack());
void refreshSharedClipboard();
const unsubscribe = subscribeAppTopicPush(applyHubPush);
[ZTERM_QUICK_PHRASES_PUSH_TOPIC, ZTERM_CLIPBOARD_PUSH_TOPIC].forEach((topic) => {
      const latest = getLatestAppTopicPush(topic);
      latest && applyHubPush(latest);
    });
return unsubscribe;
}, [open, refreshSharedClipboard, applyHubPush]);
const visibleEntries = useMemo(() => {
    const source = tab === 'shared' ? sharedItems : localItems;
    return filterAndSortClipboardEntries(source, filterMode);
  }, [tab, localItems, sharedItems, filterMode]);
const handleSendText = (text: string) => {
if ((!hasActiveRemoteTarget)) {
setErrorText('当前没有活跃终端会话，请先打开一个终端。');
return;
}
onSendTextToRemote(text);
setStatusText('已发送到当前远端终端');
return undefined;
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
if ((!phraseContent.trim())) {
setErrorText('短语内容不能为空');
return;
}
setErrorText(null);
const records = mergeQuickPhrases(normalizeQuickPhraseItems(readStoredList<QuickPhraseItem>(QUICK_PHRASES_KEY)), quickPhrases);
const next = [...upsertQuickPhrase(records, {
      phraseId: editingPhraseId,
      title: phraseTitle.trim(),
      content: phraseContent,
    })];
setQuickPhrases(visibleQuickPhrases(next));
writeStoredList(QUICK_PHRASES_KEY, next);
hubHost && void pushQuickPhrases(hubHost, next).catch(() => undefined);
setPhraseEditorOpen(false);
setEditingPhraseId(undefined);
setPhraseTitle('');
setPhraseContent('');
setStatusText('已保存快捷短语');
return undefined;
};
const handleDeletePhrase = (phraseId: string) => {
    const records = mergeQuickPhrases(normalizeQuickPhraseItems(readStoredList<QuickPhraseItem>(QUICK_PHRASES_KEY)), quickPhrases);
    const next = [...removeQuickPhrase(records, phraseId)];
    setQuickPhrases(visibleQuickPhrases(next));
    writeStoredList(QUICK_PHRASES_KEY, next);
    hubHost && void pushQuickPhrases(hubHost, next).catch(() => undefined);
  };
const handleShareItem = (item: ClipboardHistoryItem) => {
    const contentHash = item.contentHash || computeClipboardContentHash(item.kind, item.text, item.imagePngBase64);
    const next = [...upsertClipboardHistoryEntry(sharedItems, {
      ...item,
      contentHash,
      shared: true,
      updatedAtMs: Date.now(),
    })];
    setSharedItems(next);
    writeStoredList(SHARED_CLIPBOARD_KEY, next);
        if ((hubHost)) {
      void publishClipboardHubItem(hubHost, {
        kind: item.kind,
        text: item.text,
        imagePngBase64: item.imagePngBase64,
        sourceDevice: item.sourceDevice || 'Android',
        contentHash,
      })
        .then((remoteItems) => {
                    if ((remoteItems.length > 0)) {
            setSharedItems(remoteItems);
            writeStoredList(SHARED_CLIPBOARD_KEY, remoteItems);
          }
        })
        .catch(() => {
          // keep local shared cache
        });
    }
    setStatusText('已加入远程共享剪贴板');
  };
const handleCopyItemToSystemClipboard = async (item: ClipboardHistoryItem) => {
    const hash = item.contentHash || computeClipboardContentHash(item.kind, item.text, item.imagePngBase64);
    recordAppliedFromHubHash(hash);
    try {
      setErrorText(null);
      if ((item.kind === 'text' && item.text !== undefined)) {
        const liveText = item.text!;
        if (isNativeClipboardSupported()) {
          await DeviceClipboardPlugin.writeText({ value: liveText });
        } else if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
          await navigator.clipboard.writeText(liveText);
        }
        setLocalItems(
          appendLocalClipboardStack({
            kind: 'text',
            text: liveText,
            contentHash: hash,
            sourceDevice: item.sourceDevice || '本机',
          }),
        );
        setStatusText('已拷贝文本到系统剪贴板（幂等）');
        return;
      }
      if ((item.kind === 'image' && item.imagePngBase64 && typeof navigator !== 'undefined' && typeof navigator.clipboard?.write === 'function' && typeof ClipboardItem !== 'undefined')) {
        const liveImage = item.imagePngBase64!;
        const binary = atob(liveImage);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'image/png' });
        await navigator.clipboard!.write!([new ClipboardItem({ 'image/png': blob })]);
        setLocalItems(
          appendLocalClipboardStack({
            kind: 'image',
            imagePngBase64: liveImage,
            contentHash: hash,
            sourceDevice: item.sourceDevice || '本机',
          }),
        );
        setStatusText('已拷贝图片到系统剪贴板（幂等）');
        return;
      }
      setErrorText('当前环境不支持写入该剪贴板格式');
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : '写入系统剪贴板失败');
    }
  };
if ((!open)) return null;
const headerBtnStyle = { padding: '6px 10px', borderRadius: 10, fontSize: 12 } as const;
const panelBody = (
      <div
        style={{
          boxSizing: 'border-box',
          width: '100%',
          maxWidth: '100%',
          overflow: 'hidden',
          background: 'var(--design-background, var(--zterm-panel-bg))',
          color: 'var(--design-text, var(--zterm-panel-text))',
          ...(embedded
            ? { flex: 1, minHeight: 0, padding: 14 }
            : {
                borderTopLeftRadius: 14,
                borderTopRightRadius: 14,
                borderTop: '1px solid var(--design-outline, var(--zterm-panel-border))',
                padding: 16,
                maxHeight: '86vh',
              }),
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 16, fontWeight: 600, whiteSpace: 'nowrap' }}>{onOpenFiles ? '中转站' : '剪贴板与快捷短语'}</div>
            {onOpenFiles && (
              <div
                style={{
                  display: 'inline-flex',
                  background: 'var(--design-surface, var(--zterm-panel-surface))',
                  border: '1px solid var(--design-outline, var(--zterm-panel-border))',
                  borderRadius: 10,
                  padding: 2,
                  gap: 2,
                }}
              >
                <AmbientButton
                  type="button"
                  variant="option"
                  data-testid="android-clipboard-open-files"
                  onClick={() => {
                    onClose();
                    onOpenFiles();
                  }}
                  style={{ padding: '4px 10px', borderRadius: 8, fontSize: 12, border: 'none', background: 'transparent' }}
                >
                  文件
                </AmbientButton>
                <span
                  style={{
                    padding: '4px 10px',
                    borderRadius: 8,
                    background: 'var(--design-selected-strong, var(--zterm-panel-active))',
                    color: 'var(--design-text, var(--zterm-panel-text))',
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  剪贴板
                </span>
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <AmbientButton type="button" variant="option" onClick={onClose} style={headerBtnStyle}>
              关闭
            </AmbientButton>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <AmbientButton
            type="button"
            variant="option"
            data-testid="android-clipboard-tab-local"
            aria-pressed={tab === 'local'}
            onClick={() => setTab('local')}
            style={{ ...headerBtnStyle, fontWeight: tab === 'local' ? 700 : 500 }}
          >
            本机 ({localItems.length})
          </AmbientButton>
          <AmbientButton
            type="button"
            variant="option"
            data-testid="android-clipboard-tab-shared"
            aria-pressed={tab === 'shared'}
            onClick={() => setTab('shared')}
            style={{ ...headerBtnStyle, fontWeight: tab === 'shared' ? 700 : 500 }}
          >
            {onOpenFiles ? `远端共享 (${sharedItems.length})` : `共享 (${sharedItems.length})`}
          </AmbientButton>
          <AmbientButton
            type="button"
            variant="option"
            data-testid="android-clipboard-tab-phrases"
            aria-pressed={tab === 'phrases'}
            onClick={() => setTab('phrases')}
            style={{ ...headerBtnStyle, fontWeight: tab === 'phrases' ? 700 : 500 }}
          >
            快捷短语 ({quickPhrases.length})
          </AmbientButton>
        </div>

        {tab !== 'phrases' && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {FILTER_MODES.map((mode) => (
              <AmbientButton
                key={mode}
                type="button"
                variant="option"
                data-testid={`android-clipboard-filter-${mode}`}
                aria-pressed={filterMode === mode}
                onClick={() => setFilterMode(mode)}
                style={{ padding: '4px 10px', borderRadius: 8, fontSize: 12, fontWeight: filterMode === mode ? 700 : 400 }}
              >
                {CLIPBOARD_FILTER_LABELS[mode]}
              </AmbientButton>
            ))}
          </div>
        )}

        {statusText && (
          <div style={{ fontSize: 12, color: 'var(--design-success, var(--zterm-settings-success))', background: 'var(--zterm-settings-success-soft)', padding: '6px 10px', borderRadius: 8, wordBreak: 'break-word' }}>
            {statusText}
          </div>
        )}
        {errorText && (
          <div style={{ fontSize: 12, color: 'var(--design-danger, var(--zterm-settings-danger))', background: 'var(--zterm-settings-danger-soft)', padding: '6px 10px', borderRadius: 8, wordBreak: 'break-word' }}>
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
              style={{
                minHeight: 36,
                padding: '6px 12px',
                borderRadius: 6,
                border: '1px solid var(--zterm-panel-border)',
                background: 'var(--zterm-panel-surface)',
                color: 'var(--zterm-panel-text)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              + 新建快捷短语
            </button>

            {phraseEditorOpen && (
              <div
                data-no-drag="true"
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  padding: 10,
                  borderRadius: 7,
                  border: '1px solid var(--zterm-panel-border)',
                  background: 'var(--zterm-panel-surface)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <input
                  type="text"
                  placeholder="短语标题"
                  value={phraseTitle}
                  onChange={(e) => setPhraseTitle(e.target.value)}
                  style={{
                    minHeight: 34,
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--zterm-panel-border)',
                    background: 'var(--zterm-panel-bg)',
                    color: 'var(--zterm-panel-text)',
                    fontSize: 14,
                  }}
                />
                <textarea
                  rows={3}
                  placeholder="短语内容"
                  value={phraseContent}
                  onChange={(e) => setPhraseContent(e.target.value)}
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--zterm-panel-border)',
                    background: 'var(--zterm-panel-bg)',
                    color: 'var(--zterm-panel-text)',
                    fontSize: 14,
                  }}
                />
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={() => setPhraseEditorOpen(false)}
                    style={{
                      minHeight: 32,
                      padding: '0 10px',
                      borderRadius: 6,
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-bg)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleSavePhrase}
                    style={{
                      minHeight: 32,
                      padding: '0 10px',
                      borderRadius: 6,
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-active)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    保存短语
                  </button>
                </div>
              </div>
            )}

            {quickPhrases.map((p) => (
              <div
                key={p.phraseId}
                style={{
                  padding: '8px 10px',
                  borderRadius: 7,
                  border: '1px solid var(--zterm-panel-border)',
                  background: 'var(--zterm-panel-surface)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  alignItems: 'center',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>{p.title}</div>
                  <div style={{ fontSize: 12, opacity: 0.78, wordBreak: 'break-all' }}>{p.content}</div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    onClick={() => handleSendText(p.content)}
                    style={{
                      minHeight: 32,
                      padding: '0 10px',
                      borderRadius: 6,
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-bg)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: 12.5,
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    发送
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeletePhrase(p.phraseId)}
                    style={{
                      minHeight: 32,
                      padding: '0 10px',
                      borderRadius: 6,
                      border: '1px solid var(--zterm-panel-border)',
                      background: 'var(--zterm-panel-bg)',
                      color: 'var(--zterm-panel-text)',
                      fontSize: 12.5,
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    删
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 120 }}>
            {tab === 'local' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <AmbientButton
                  type="button"
                  variant="option"
                  data-testid="android-clipboard-capture-local"
                  onClick={() => void captureLocalClipboard()}
                  style={{ padding: '6px 12px', borderRadius: 10, fontSize: 12, fontWeight: 600 }}
                >
                  读取本机
                </AmbientButton>
                {localItems.length > 0 && (
                  <AmbientButton
                    type="button"
                    variant="option"
                    onClick={() => {
                      setLocalItems(clearLocalClipboardStack());
                      setStatusText('已清空本机剪贴板历史');
                    }}
                    style={{ padding: '6px 10px', borderRadius: 10, fontSize: 12, opacity: 0.8 }}
                  >
                    清空历史
                  </AmbientButton>
                )}
              </div>
            )}
            {tab === 'shared' && sharedItems[0] && (
              <div
                data-testid="android-clipboard-latest-card"
                style={{
                  padding: 10,
                  borderRadius: 10,
                  background: 'var(--design-surface-raised, var(--zterm-panel-surface))',
                  border: '1px solid var(--design-outline-strong, var(--zterm-panel-border))',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.85 }}>
                    中转站最新 · {sharedItems[0].sourceDevice || '远端'}
                  </div>
                  {sharedItems[0].kind === 'image' && sharedItems[0].imagePngBase64 ? (
                    <img src={`data:image/png;base64,${sharedItems[0].imagePngBase64}`} alt="最新剪贴板图片" style={{ maxHeight: 48, borderRadius: 6, marginTop: 4 }} />
                  ) : (
                    <div style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
                      {sharedItems[0].text}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="android-clipboard-use-latest"
                  onClick={() => void handleCopyItemToSystemClipboard(sharedItems[0]!)}
                  style={{ padding: '6px 10px', borderRadius: 8, fontWeight: 600, flexShrink: 0 }}
                >
                  使用最新版
                </button>
              </div>
            )}
            {visibleEntries.length === 0 ? (
              <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center', padding: 20 }}>
                当前筛选模式下暂无剪贴板内容
              </div>
            ) : (
              visibleEntries.map((item) => (
                <div
                  key={item.entryId}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.12))',
                    background: 'color-mix(in srgb, var(--zterm-panel-text, #f8fafc) 5%, transparent)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 8,
                    alignItems: 'center',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 11, opacity: 0.68, marginBottom: 2 }}>
                      {item.sourceDevice || '本机'} · {item.kind === 'image' ? '图片' : '文本'}
                    </div>
                    {item.kind === 'image' && item.imagePngBase64 ? (
                      <img src={`data:image/png;base64,${item.imagePngBase64}`} alt="剪贴板图片" style={{ maxHeight: 60, borderRadius: 6 }} />
                    ) : (
                      <div style={{ fontSize: 12, wordBreak: 'break-all' }}>{item.text}</div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <AmbientButton type="button" variant="option" onClick={() => void handleCopyItemToSystemClipboard(item)} style={{ padding: '4px 8px', borderRadius: 8, fontSize: 12 }}>
                      拷贝到本机
                    </AmbientButton>
                    {item.kind === 'text' && item.text && (
                      <>
                        <AmbientButton type="button" variant="option" onClick={() => handleSendText(item.text!)} style={{ padding: '4px 8px', borderRadius: 8, fontSize: 12 }}>
                          发送
                        </AmbientButton>
                        <AmbientButton type="button" variant="option" onClick={() => handleAddClipboardToPhrase(item)} style={{ padding: '4px 8px', borderRadius: 8, fontSize: 12 }}>
                          存短语
                        </AmbientButton>
                      </>
                    )}
                    {tab === 'local' && (
                      <AmbientButton type="button" variant="option" onClick={() => handleShareItem(item)} style={{ padding: '4px 8px', borderRadius: 8, fontSize: 12 }}>
                        共享
                      </AmbientButton>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
  );
return (embedded) ? (panelBody) : ((
    <div
      data-testid="android-clipboard-hub-drawer"
      data-no-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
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
      {panelBody}
    </div>
  ));
}
