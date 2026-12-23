// @policy-table
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CLIPBOARD_FILTER_LABELS,
  createQuickPhraseDraftFromClipboard,
  filterAndSortClipboardEntries,
  type ClipboardFilterMode,
  type ClipboardHistoryItem,
  type QuickPhraseItem,
} from '@zterm/shared';

export interface ClipboardDrawerProps {
  open: boolean;
  onClose: () => void;
  onSendTextToRemote: (text: string) => void;
  hasActiveRemoteTarget: boolean;
}

type ClipboardTab = 'local' | 'shared' | 'phrases';

const FILTER_MODES: readonly ClipboardFilterMode[] = [
  'mixed-chronological',
  'text-only',
  'images-only',
];

export function ClipboardDrawer({
  open,
  onClose,
  onSendTextToRemote,
  hasActiveRemoteTarget,
}: ClipboardDrawerProps) {
const [tab, setTab] = useState<ClipboardTab>('local');
const [filterMode, setFilterMode] = useState<ClipboardFilterMode>('mixed-chronological');
const [localItems, setLocalItems] = useState<ClipboardHistoryItem[]>([]);
const [sharedItems, setSharedItems] = useState<ClipboardHistoryItem[]>([]);
const [quickPhrases, setQuickPhrases] = useState<QuickPhraseItem[]>([]);
const [loading, setLoading] = useState(false);
const [statusText, setStatusText] = useState<string | null>(null);
const [errorText, setErrorText] = useState<string | null>(null);
const [editingPhraseId, setEditingPhraseId] = useState<string | undefined>(undefined);
const [phraseEditorOpen, setPhraseEditorOpen] = useState(false);
const [phraseTitle, setPhraseTitle] = useState('');
const [phraseContent, setPhraseContent] = useState('');
const hubApi = typeof window !== 'undefined' ? window.ztermMac?.clipboardHub : undefined;
const refreshAll = useCallback(async () => {
return (!hubApi) ? (() => {
      setErrorText('当前环境未启用 Mac 剪贴板历史桥接。');
      return;
    })() : (async () => {
setLoading(true);
setErrorText(null);
try {
      const res = await hubApi.list();
      for (let __policyOnce1 = (!res.ok) ? 1 : 0; __policyOnce1-- > 0;) {
        setErrorText(res.error ?? '读取剪贴板失败');
        return;
      }
      setLocalItems((res.localItems ?? []) as ClipboardHistoryItem[]);
      setSharedItems((res.sharedItems ?? []) as ClipboardHistoryItem[]);
      setQuickPhrases((res.quickPhrases ?? []) as QuickPhraseItem[]);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
})();
}, [hubApi]);
useEffect(() => {
    ((open) ? (() => {
      void refreshAll();
    })() : undefined);
  }, [open, refreshAll]);
const visibleEntries = useMemo(() => {
    const source = tab === 'shared' ? sharedItems : localItems;
    return filterAndSortClipboardEntries(source, filterMode);
  }, [tab, localItems, sharedItems, filterMode]);
const handleSendText = (text: string) => {
return (!hasActiveRemoteTarget) ? (() => {
      setErrorText('当前没有活跃远端终端，请先打开一个终端或远端会话。');
      return;
    })() : (() => {
onSendTextToRemote(text);
setStatusText('已发送到当前远端会话');
})();
};
const handleAddClipboardToPhrase = (item: ClipboardHistoryItem) => {
    const draft = createQuickPhraseDraftFromClipboard(item);
    setEditingPhraseId(undefined);
    setPhraseTitle(draft.title);
    setPhraseContent(draft.content);
    setPhraseEditorOpen(true);
    setTab('phrases');
  };
const handleSavePhrase = async () => {
return (!hubApi) ? (() => { return; })() : (!phraseContent.trim()) ? (() => {
      setErrorText('短语内容不能为空');
      return;
    })() : (async () => {
setErrorText(null);
const res = await hubApi.savePhrase({
      phraseId: editingPhraseId,
      title: phraseTitle.trim(),
      content: phraseContent,
    });
return (!res.ok) ? (() => {
      setErrorText(res.error ?? '保存快捷短语失败');
      return;
    })() : (async () => {
setQuickPhrases((res.quickPhrases ?? []) as QuickPhraseItem[]);
setPhraseEditorOpen(false);
setEditingPhraseId(undefined);
setPhraseTitle('');
setPhraseContent('');
setStatusText('已保存快捷短语');
})();
})();
};
const handleDeletePhrase = async (phraseId: string) => {
return (!hubApi) ? (() => { return; })() : (async () => {
const res = await hubApi.deletePhrase(phraseId);
return (!res.ok) ? (() => {
      setErrorText(res.error ?? '删除失败');
      return;
    })() : (async () => {
setQuickPhrases((res.quickPhrases ?? []) as QuickPhraseItem[]);
})();
})();
};
const handleShareItem = async (item: ClipboardHistoryItem) => {
return (!hubApi) ? (() => { return; })() : (async () => {
const res = await hubApi.share(item);
return (!res.ok) ? (() => {
      setErrorText(res.error ?? '共享失败');
      return;
    })() : (async () => {
setSharedItems((res.sharedItems ?? []) as ClipboardHistoryItem[]);
setStatusText('已同步到远程共享剪贴板');
})();
})();
};
return (!open) ? (() => { return null; })() : (() => {
return (
    <div
      className="mac-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="剪贴板与快捷短语"
      data-testid="mac-clipboard-drawer"
    >
      <div className="mac-modal-panel" style={{ width: 680, maxWidth: '94vw', maxHeight: '86vh', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>剪贴板与快捷短语</h3>
            <div style={{ fontSize: 12, opacity: 0.72, marginTop: 2 }}>
              本机历史 · 远程共享 · 一键发送到远端 · 快捷短语编辑
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="mac-secondary-button" onClick={() => void refreshAll()} disabled={loading}>
              刷新
            </button>
            <button type="button" className="mac-secondary-button" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={tab === 'local' ? 'mac-primary-button' : 'mac-secondary-button'}
            onClick={() => setTab('local')}
          >
            本机剪贴板 ({localItems.length})
          </button>
          <button
            type="button"
            className={tab === 'shared' ? 'mac-primary-button' : 'mac-secondary-button'}
            onClick={() => setTab('shared')}
          >
            远程共享剪贴板 ({sharedItems.length})
          </button>
          <button
            type="button"
            className={tab === 'phrases' ? 'mac-primary-button' : 'mac-secondary-button'}
            onClick={() => setTab('phrases')}
          >
            快捷短语 ({quickPhrases.length})
          </button>
        </div>

        {tab !== 'phrases' && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {FILTER_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                data-testid={`mac-clipboard-filter-${mode}`}
                className={filterMode === mode ? 'mac-primary-button' : 'mac-secondary-button'}
                style={{ fontSize: 12, padding: '4px 10px' }}
                onClick={() => setFilterMode(mode)}
              >
                {CLIPBOARD_FILTER_LABELS[mode]}
              </button>
            ))}
          </div>
        )}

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

        {tab === 'phrases' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto', flex: 1 }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="mac-primary-button"
                onClick={() => {
                  setEditingPhraseId(undefined);
                  setPhraseTitle('');
                  setPhraseContent('');
                  setPhraseEditorOpen(true);
                }}
              >
                + 新建快捷短语
              </button>
            </div>

            {phraseEditorOpen && (
              <div style={{ padding: 12, borderRadius: 8, border: '1px solid rgba(96,165,250,0.4)', background: 'rgba(59,130,246,0.08)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  type="text"
                  placeholder="短语标题（如：查看日志）"
                  value={phraseTitle}
                  onChange={(e) => setPhraseTitle(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit' }}
                />
                <textarea
                  rows={3}
                  placeholder="输入要发送到远端的短语或命令..."
                  value={phraseContent}
                  onChange={(e) => setPhraseContent(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(255,255,255,0.16)', background: 'rgba(0,0,0,0.2)', color: 'inherit', resize: 'vertical' }}
                />
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button type="button" className="mac-secondary-button" onClick={() => setPhraseEditorOpen(false)}>
                    取消
                  </button>
                  <button type="button" className="mac-primary-button" onClick={() => void handleSavePhrase()}>
                    保存短语
                  </button>
                </div>
              </div>
            )}

            {quickPhrases.length === 0 ? (
              <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center', padding: 24 }}>
                暂无快捷短语，可从剪贴板加入或点击右上角新建
              </div>
            ) : (
              quickPhrases.map((phrase) => (
                <div
                  key={phrase.phraseId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: '1px solid rgba(255,255,255,0.1)',
                    background: 'rgba(255,255,255,0.03)',
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{phrase.title}</div>
                    <div style={{ fontSize: 12, opacity: 0.78, whiteSpace: 'pre-wrap', wordBreak: 'break-all', marginTop: 2 }}>
                      {phrase.content}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button type="button" className="mac-primary-button" onClick={() => handleSendText(phrase.content)}>
                      发送到远端
                    </button>
                    <button
                      type="button"
                      className="mac-secondary-button"
                      onClick={() => {
                        setEditingPhraseId(phrase.phraseId);
                        setPhraseTitle(phrase.title);
                        setPhraseContent(phrase.content);
                        setPhraseEditorOpen(true);
                      }}
                    >
                      编辑
                    </button>
                    <button type="button" className="mac-secondary-button" onClick={() => void handleDeletePhrase(phrase.phraseId)}>
                      删除
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        ) : (
          <div style={{ overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 160 }}>
            {visibleEntries.length === 0 ? (
              <div style={{ fontSize: 13, opacity: 0.6, textAlign: 'center', padding: 24 }}>
                当前筛选模式下暂无剪贴板内容
              </div>
            ) : (
              visibleEntries.map((item) => (
                <div
                  key={item.entryId}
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
                    {item.kind === 'image' && item.imagePngBase64 ? (
                      <img
                        src={`data:image/png;base64,${item.imagePngBase64}`}
                        alt="剪贴板图片"
                        style={{ maxHeight: 72, maxWidth: 180, borderRadius: 6, objectFit: 'contain', background: 'rgba(0,0,0,0.25)' }}
                      />
                    ) : (
                      <div style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 64, overflow: 'hidden' }}>
                        {item.text}
                      </div>
                    )}
                    <div style={{ fontSize: 11, opacity: 0.65, marginTop: 4 }}>
                      {item.sourceDevice} · {new Date(item.updatedAtMs).toLocaleTimeString()}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                    {item.kind === 'text' && item.text && (
                      <>
                        <button type="button" className="mac-primary-button" onClick={() => handleSendText(item.text!)}>
                          发送到远端
                        </button>
                        <button type="button" className="mac-secondary-button" onClick={() => handleAddClipboardToPhrase(item)}>
                          加入快捷短语
                        </button>
                      </>
                    )}
                    {tab === 'local' && (
                      <button type="button" className="mac-secondary-button" onClick={() => void handleShareItem(item)}>
                        共享到远端
                      </button>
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
})();
}
