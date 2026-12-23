// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import { useCallback, useEffect, useState } from 'react';
import {
  RelayLayoutSyncClient,
  SYNCED_LAYOUT_DELETE_CLOUD_CHIP,
  SYNCED_LAYOUT_DOWNLOAD_CHIP,
  SYNCED_LAYOUT_DOWNLOAD_ROWS,
  SYNCED_LAYOUT_RENAME_CLOUD_CHIP,
  SYNCED_LAYOUT_STATUS_ROWS,
  SYNCED_LAYOUT_UPLOAD_CHIP,
  SYNCED_LAYOUT_UPLOAD_ROWS,
  computeSyncedLayoutContentHash,
  type SyncedLayoutSyncStatus,
  type SyncedWindowGroup,
} from '@zterm/shared/workspace/synced-layout';
import type { AndroidWorkspaceState, Host } from '../lib/types';
import {
  deleteWorkspaceLayout,
  listWorkspaceLayouts,
  loadWorkspaceLayout,
  readWorkspaceLayoutSyncBindings,
  renameWorkspaceLayout,
  saveWorkspaceLayout,
  upsertWorkspaceLayoutSyncBinding,
  deleteWorkspaceLayoutSyncBinding,
} from '../lib/workspace-persistence';
import {
  androidLayoutToSyncedDraft,
  getAndroidLayoutSyncStatus,
  syncedGroupToAndroidLayout,
} from '../lib/workspace-layout-sync';
import './WorkspaceLayoutLibrary.css';

type Props = {
  layout: AndroidWorkspaceState;
  onLoad: (layout: AndroidWorkspaceState) => void;
  disabled?: boolean;
  hosts?: readonly Host[];
  relayBaseUrl?: string;
  relayAccessToken?: string;
  deviceId?: string;
};

type ConflictPrompt = {
  message: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
};

const SYNC_STATUS_BADGES: Record<SyncedLayoutSyncStatus, string> = {
  'local-only': '仅本地',
  synced: '已同步',
  'ahead-local': '本地较新',
  'behind-cloud': '云端较新',
  diverged: '冲突',
  'cloud-deleted': '云端已删',
};

// @table:decisions object=WorkspaceLayoutSave module=workspace_layout_editor
const SAVE_ROWS = [
  { exists: false, action: 'save' },
  { exists: true, action: 'confirm' },
] as const;

export function WorkspaceLayoutLibrary({
  layout,
  onLoad,
  disabled = false,
  hosts = [],
  relayBaseUrl,
  relayAccessToken,
  deviceId = 'android-client',
}: Props) {
  const [names, setNames] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  const [renamingLocal, setRenamingLocal] = useState<string | null>(null);
  const [localRenameDraft, setLocalRenameDraft] = useState('');

  const [cloudLayouts, setCloudLayouts] = useState<SyncedWindowGroup[]>([]);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncStatusMessage, setSyncStatusMessage] = useState('');
  const [syncConflict, setSyncConflict] = useState<ConflictPrompt | null>(null);
  const [renamingCloudId, setRenamingCloudId] = useState<string | null>(null);
  const [cloudRenameDraft, setCloudRenameDraft] = useState('');

  const relaySignedIn = Boolean(relayBaseUrl?.trim() && relayAccessToken?.trim());
  const createClient = useCallback(() => {
return (!relayBaseUrl?.trim() || !relayAccessToken?.trim()) ? (() => { return null; })() : (() => {
return new RelayLayoutSyncClient({
      relayBaseUrl: relayBaseUrl.trim(),
      accessToken: relayAccessToken.trim(),
    });
})();
}, [relayBaseUrl, relayAccessToken]);

  function run(action: () => void) {
    setError('');
    setSaved('');
    setSyncStatusMessage('');
    try {
      action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const refreshCloud = useCallback(async (quiet = false) => {
const client = createClient();
return (!client) ? (() => { return; })() : (async () => {
setSyncBusy(true);
try {
      const list = await client.listLayouts();
      setCloudLayouts(list);
      ((!quiet) ? (() => {
        setSyncStatusMessage(`已同步云端布局列表（${list.length} 个）`);
      })() : undefined);
    } catch (cause) {
      ((!quiet) ? (() => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })() : undefined);
    } finally {
      setSyncBusy(false);
    }
})();
}, [createClient]);

  useEffect(() => { run(() => setNames(listWorkspaceLayouts())); }, []);
  useEffect(() => { setPending(null); }, [layout]);
  useEffect(() => {
    ((relaySignedIn) ? (() => {
      void refreshCloud(true);
    })() : (() => {
      setCloudLayouts([]);
    })());
  }, [relaySignedIn, refreshCloud]);

  function save(key: string) {
    saveWorkspaceLayout(key, layout);
    setNames(listWorkspaceLayouts());
    setName('');
    setPending(null);
    setSaved(key);
  }

  function load(key: string) {
const next = loadWorkspaceLayout(key);
return (!next) ? (() => {
      setNames(listWorkspaceLayouts());
      throw new Error('此布局已不存在，请重新选择');
    })() : (() => {
onLoad(next);
})();
}

  async function uploadLocal(key: string, forceOverwrite = false) {
const client = createClient();
return (!client) ? (() => {
      setError('请先在设置中登录 ZTerm 账号');
      return;
    })() : (async () => {
const localSnapshot = loadWorkspaceLayout(key);
return (!localSnapshot) ? (() => {
      setError(`本地布局「${key}」不存在`);
      return;
    })() : (async () => {
setError('');
setSyncStatusMessage('');
setSyncConflict(null);
setSyncBusy(true);
try {
      const draft = androidLayoutToSyncedDraft(key, localSnapshot, hosts);
      const binding = readWorkspaceLayoutSyncBindings()[key];
      const outcome = await SYNCED_LAYOUT_UPLOAD_CHIP.run(
        {
          client,
          statusRows: SYNCED_LAYOUT_STATUS_ROWS,
          uploadRows: SYNCED_LAYOUT_UPLOAD_ROWS,
          deviceId,
        },
        { draft, binding, forceOverwrite },
      );
      setCloudLayouts(outcome.cloudLayouts);
      for (let __policyOnce4 = (outcome.kind === 'conflict') ? 1 : 0; __policyOnce4-- > 0;) {
        setSyncConflict({
          message: (outcome as Extract<typeof outcome, { kind: 'conflict' }>).message,
          confirmLabel: (outcome as Extract<typeof outcome, { kind: 'conflict' }>).actionLabel,
          onConfirm: () => uploadLocal(key, true),
        });
        return;
      }
      upsertWorkspaceLayoutSyncBinding(key, (outcome as Exclude<typeof outcome, { kind: 'conflict' }>).binding);
      setSyncStatusMessage(`已上传「${(outcome as Exclude<typeof outcome, { kind: 'conflict' }>).cloud.name}」（v${(outcome as Exclude<typeof outcome, { kind: 'conflict' }>).cloud.version}）`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSyncBusy(false);
    }
})();
})();
}

  async function downloadCloud(cloudId: string, forceOverwrite = false) {
const client = createClient();
return (!client) ? (() => { return; })() : (async () => {
setError('');
setSyncStatusMessage('');
setSyncConflict(null);
setSyncBusy(true);
try {
      const outcome = await SYNCED_LAYOUT_DOWNLOAD_CHIP.run(
        { client, downloadRows: SYNCED_LAYOUT_DOWNLOAD_ROWS },
        {
          cloudId,
          forceOverwrite,
          matchLocal: (cloud) => {
const bindings = readWorkspaceLayoutSyncBindings();
const matchedNameById = Object.entries(bindings).find(([, b]) => b.cloudId === cloud.id)?.[0];
const existingName =
              (matchedNameById && loadWorkspaceLayout(matchedNameById) ? matchedNameById : undefined)
              ?? (loadWorkspaceLayout(cloud.name) ? cloud.name : undefined);
return (!existingName) ? (() => { return null; })() : (() => {
const localLayout = loadWorkspaceLayout(existingName);
let localHash: string | undefined;
((localLayout) ? (() => {
              try {
                localHash = computeSyncedLayoutContentHash(
                  androidLayoutToSyncedDraft(existingName, localLayout, hosts),
                );
              } catch {
                localHash = undefined;
              }
            })() : undefined);
return { existingName, localHash, binding: bindings[existingName] };
})();
},
        },
      );
      for (let __policyOnce6 = (outcome.kind === 'conflict') ? 1 : 0; __policyOnce6-- > 0;) {
        setSyncConflict({
          message: (outcome as Extract<typeof outcome, { kind: 'conflict' }>).message,
          confirmLabel: (outcome as Extract<typeof outcome, { kind: 'conflict' }>).actionLabel,
          onConfirm: () => downloadCloud(cloudId, true),
        });
        return;
      }
      const readyOutcome = outcome as Exclude<typeof outcome, { kind: 'conflict' }>;
      const converted = syncedGroupToAndroidLayout(readyOutcome.cloud, hosts);
      saveWorkspaceLayout(readyOutcome.cloud.name, converted);
      ((readyOutcome.existingName && readyOutcome.existingName !== readyOutcome.cloud.name) ? (() => {
        deleteWorkspaceLayout(readyOutcome.existingName);
      })() : undefined);
      upsertWorkspaceLayoutSyncBinding(readyOutcome.cloud.name, readyOutcome.binding);
      setNames(listWorkspaceLayouts());
      onLoad(converted);
      setSyncStatusMessage(`已下载并加载「${readyOutcome.cloud.name}」（v${readyOutcome.cloud.version}）`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSyncBusy(false);
    }
})();
}

  async function renameCloud(cloud: SyncedWindowGroup, nextName: string) {
const client = createClient();
const trimmed = nextName.trim();
return (!client || !trimmed) ? (() => { return; })() : (async () => {
setError('');
setSyncBusy(true);
try {
      const updated = await SYNCED_LAYOUT_RENAME_CLOUD_CHIP.run(
        { client, deviceId },
        { cloud, nextName: trimmed },
      );
      setCloudLayouts((prev) => prev.map((item) => (item.id === cloud.id ? updated : item)));
      const boundName = Object.entries(readWorkspaceLayoutSyncBindings()).find(
        ([, b]) => b.cloudId === cloud.id,
      )?.[0];
      ((boundName && loadWorkspaceLayout(boundName)) ? (() => {
        ((boundName !== updated.name) ? (() => {
          renameWorkspaceLayout(boundName, updated.name);
        })() : undefined);
        upsertWorkspaceLayoutSyncBinding(updated.name, {
          cloudId: updated.id,
          lastSyncedVersion: updated.version,
          lastSyncedHash: updated.contentHash,
          syncedAt: Date.now(),
        });
        setNames(listWorkspaceLayouts());
      })() : undefined);
      setRenamingCloudId(null);
      setSyncStatusMessage(`已重命名云端布局为「${updated.name}」`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSyncBusy(false);
    }
})();
}

  async function removeCloud(cloud: SyncedWindowGroup) {
const client = createClient();
return (!client) ? (() => { return; })() : (async () => {
setError('');
setSyncBusy(true);
try {
      await SYNCED_LAYOUT_DELETE_CLOUD_CHIP.run(
        { client },
        { cloudId: cloud.id, expectedVersion: cloud.version },
      );
      setCloudLayouts((prev) => prev.filter((item) => item.id !== cloud.id));
      for (const [localName, b] of Object.entries(readWorkspaceLayoutSyncBindings())) {
        ((b.cloudId === cloud.id) ? (() => { deleteWorkspaceLayoutSyncBinding(localName); })() : undefined);
      }
      setSyncStatusMessage(`已删除云端布局「${cloud.name}」`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSyncBusy(false);
    }
})();
}

  const bindings = readWorkspaceLayoutSyncBindings();

  return <div className="workspace-library" role="group" aria-label="保存和加载布局">
    {pending ? <div className="workspace-library-confirm">
      <span>已存在“{pending}”。要用当前布局覆盖它吗？</span>
      <button type="button" disabled={disabled} onClick={() => run(() => setPending(null))}>取消覆盖</button>
      <button type="button" disabled={disabled} onClick={() => run(() => save(pending))}>确认覆盖</button>
    </div> : <>
      <form onSubmit={event => {
event.preventDefault();
return (disabled) ? (() => { return; })() : (() => {
run(() => {
          const key = name.trim();
          const exists = listWorkspaceLayouts().includes(key);
          const plan = decideWorkspaceExact(SAVE_ROWS, { exists });
          ((plan.action === 'confirm') ? (() => { setPending(key); })() : (() => { save(key); })());
        });
})();
}}>
        <input aria-label="布局名称" placeholder="布局名称" autoComplete="off" disabled={disabled}
          value={name} onChange={event => { setName(event.currentTarget.value); setSaved(''); }} />
        <button type="submit" disabled={disabled || !name.trim()}>保存布局</button>
      </form>
      {names.length > 0 && <div className="workspace-library-presets">
        <span>一键应用</span>
        <div className="workspace-library-preset-list" role="group" aria-label="已保存的布局">
          {names.map((key) => {
            const localLayout = loadWorkspaceLayout(key);
            const syncMeta = localLayout && relaySignedIn
              ? getAndroidLayoutSyncStatus(key, localLayout, hosts, bindings[key], cloudLayouts)
              : null;
            const isRenaming = renamingLocal === key;
            return (
              <div key={key} className="workspace-library-preset-card">
                {isRenaming ? (
                  <div className="workspace-library-preset-rename">
                    <input
                      aria-label={`重命名 ${key}`}
                      value={localRenameDraft}
                      onChange={(e) => setLocalRenameDraft(e.currentTarget.value)}
                    />
                    <div className="workspace-library-preset-actions">
                      <button
                        type="button"
                        disabled={disabled || !localRenameDraft.trim()}
                        onClick={() => run(() => {
                          renameWorkspaceLayout(key, localRenameDraft);
                          setRenamingLocal(null);
                          setNames(listWorkspaceLayouts());
                        })}
                      >
                        保存名称
                      </button>
                      <button type="button" disabled={disabled} onClick={() => setRenamingLocal(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="workspace-library-preset-head">
                      <button type="button" className="workspace-library-preset-apply" title={key} disabled={disabled}
                        onClick={() => run(() => load(key))}>{key}</button>
                      {localLayout && (
                        <small className="workspace-library-pane-count">
                          {`${localLayout.panes.length}窗`}
                        </small>
                      )}
                      {syncMeta && (
                        <small className="workspace-library-sync-badge">
                          {SYNC_STATUS_BADGES[syncMeta.status]}
                        </small>
                      )}
                    </div>
                    <div className="workspace-library-preset-actions">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`更新本地布局 ${key}`}
                        onClick={() => run(() => save(key))}
                      >
                        更新
                      </button>
                      {relaySignedIn && (
                        <button
                          type="button"
                          disabled={disabled || syncBusy}
                          aria-label={`上传 ${key}`}
                          onClick={() => { void uploadLocal(key); }}
                        >
                          上传
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`重命名 ${key}`}
                        onClick={() => {
                          setRenamingLocal(key);
                          setLocalRenameDraft(key);
                        }}
                      >
                        改名
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`删除本地布局 ${key}`}
                        onClick={() => run(() => {
                          deleteWorkspaceLayout(key);
                          setNames(listWorkspaceLayouts());
                        })}
                      >
                        ×
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>}
      {relaySignedIn && (
        <div className="workspace-library-cloud" role="group" aria-label="云端同步布局">
          <div className="workspace-library-cloud-head">
            <span>云端同步布局</span>
            <button
              type="button"
              disabled={disabled || syncBusy}
              onClick={() => { void refreshCloud(false); }}
            >
              {syncBusy ? '同步中…' : '刷新云端'}
            </button>
          </div>
          {cloudLayouts.length === 0 ? (
            <small className="workspace-library-cloud-empty">云端暂无布局，可将本地布局点击“上传”。</small>
          ) : (
            <div className="workspace-library-cloud-list">
              {cloudLayouts.map((cloud) => (
                <div key={cloud.id} className="workspace-library-cloud-item">
                  {renamingCloudId === cloud.id ? (
                    <>
                      <input
                        aria-label={`云端重命名 ${cloud.name}`}
                        value={cloudRenameDraft}
                        onChange={(e) => setCloudRenameDraft(e.currentTarget.value)}
                      />
                      <button
                        type="button"
                        disabled={disabled || syncBusy || !cloudRenameDraft.trim()}
                        onClick={() => { void renameCloud(cloud, cloudRenameDraft); }}
                      >
                        确定
                      </button>
                      <button type="button" disabled={disabled} onClick={() => setRenamingCloudId(null)}>
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="workspace-library-cloud-name">
                        {cloud.name}（{cloud.items.length}窗 · v{cloud.version}）
                      </span>
                      <button
                        type="button"
                        disabled={disabled || syncBusy}
                        aria-label={`下载 ${cloud.name}`}
                        onClick={() => { void downloadCloud(cloud.id); }}
                      >
                        下载
                      </button>
                      <button
                        type="button"
                        disabled={disabled || syncBusy}
                        aria-label={`云端重命名 ${cloud.name}`}
                        onClick={() => {
                          setRenamingCloudId(cloud.id);
                          setCloudRenameDraft(cloud.name);
                        }}
                      >
                        重命名
                      </button>
                      <button
                        type="button"
                        disabled={disabled || syncBusy}
                        aria-label={`删除云端 ${cloud.name}`}
                        onClick={() => { void removeCloud(cloud); }}
                      >
                        删除云端
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>}
    {syncConflict && (
      <div className="workspace-library-confirm" role="alert">
        <span>{syncConflict.message}</span>
        <button type="button" disabled={disabled || syncBusy} onClick={() => setSyncConflict(null)}>
          取消
        </button>
        <button
          type="button"
          disabled={disabled || syncBusy}
          onClick={() => { void syncConflict.onConfirm(); }}
        >
          {syncConflict.confirmLabel}
        </button>
      </div>
    )}
    {saved && <span role="status">已保存“{saved}”</span>}
    {syncStatusMessage && <span role="status">{syncStatusMessage}</span>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

export type WorkspaceHomeCloudLayoutsProps = {
  hosts?: readonly Host[];
  relayBaseUrl?: string;
  relayAccessToken?: string;
  onApplyLayout: (layout: AndroidWorkspaceState, name: string) => void;
  onOpenSettings: () => void;
};

export function WorkspaceHomeCloudLayouts({
  hosts = [],
  relayBaseUrl,
  relayAccessToken,
  onApplyLayout,
  onOpenSettings,
}: WorkspaceHomeCloudLayoutsProps) {
  const [localNames, setLocalNames] = useState<string[]>(() => {
    try {
      return listWorkspaceLayouts();
    } catch {
      return [];
    }
  });
  const [cloudLayouts, setCloudLayouts] = useState<SyncedWindowGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const relaySignedIn = Boolean(relayBaseUrl?.trim() && relayAccessToken?.trim());
  const createClient = useCallback(() => {
return (!relayBaseUrl?.trim() || !relayAccessToken?.trim()) ? (() => { return null; })() : (() => {
return new RelayLayoutSyncClient({
      relayBaseUrl: relayBaseUrl.trim(),
      accessToken: relayAccessToken.trim(),
    });
})();
}, [relayBaseUrl, relayAccessToken]);

  const refreshCloud = useCallback(async () => {
const client = createClient();
return (!client) ? (() => { return; })() : (async () => {
setLoading(true);
setError('');
try {
      const list = await client.listLayouts();
      setCloudLayouts(list);
      try {
        setLocalNames(listWorkspaceLayouts());
      } catch {
        // Keep existing local list if storage read fails.
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
})();
}, [createClient]);

  useEffect(() => {
    ((relaySignedIn) ? (() => {
      void refreshCloud();
    })() : (() => {
      setCloudLayouts([]);
      setError('');
      setLoading(false);
    })());
  }, [relaySignedIn, refreshCloud]);

  const applyCloud = async (cloud: SyncedWindowGroup) => {
const client = createClient();
return (!client || applyingId) ? (() => { return; })() : (async () => {
setApplyingId(cloud.id);
setError('');
try {
      const outcome = await SYNCED_LAYOUT_DOWNLOAD_CHIP.run(
        { client, downloadRows: SYNCED_LAYOUT_DOWNLOAD_ROWS },
        {
          cloudId: cloud.id,
          forceOverwrite: true,
          matchLocal: () => null,
        },
      );
      for (let __policyOnce12 = (outcome.kind !== 'ready') ? 1 : 0; __policyOnce12-- > 0;) { return; }
      const readyOutcome = outcome as Extract<typeof outcome, { kind: 'ready' }>;
      const converted = syncedGroupToAndroidLayout(readyOutcome.cloud, hosts);
      saveWorkspaceLayout(readyOutcome.cloud.name, converted);
      upsertWorkspaceLayoutSyncBinding(readyOutcome.cloud.name, readyOutcome.binding);
      setLocalNames(listWorkspaceLayouts());
      onApplyLayout(converted, readyOutcome.cloud.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setApplyingId(null);
    }
})();
};

  const applyLocal = (key: string) => {
    setError('');
    try {
      const next = loadWorkspaceLayout(key);
      for (let __policyOnce13 = (!next) ? 1 : 0; __policyOnce13-- > 0;) {
        setLocalNames(listWorkspaceLayouts());
        setError('此布局已不存在');
        return;
      }
      onApplyLayout(next!, key);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const cloudNames = new Set(cloudLayouts.map((item) => item.name.trim().toLowerCase()));
  const localOnlyNames = localNames.filter((key) => !cloudNames.has(key.trim().toLowerCase()));

  return (
    <section
      className="workspace-home-cloud"
      data-testid="workspace-home-cloud-layouts"
      aria-label="可用布局"
    >
      <div className="workspace-home-cloud-head">
        <span>{relaySignedIn ? `云端可用布局${cloudLayouts.length > 0 ? ` (${cloudLayouts.length})` : ''}` : '常用布局'}</span>
        {relaySignedIn ? (
          <button
            type="button"
            className="workspace-home-cloud-refresh"
            disabled={loading || Boolean(applyingId)}
            onClick={() => { void refreshCloud(); }}
          >
            {loading ? '同步中…' : '刷新'}
          </button>
        ) : null}
      </div>

      {!relaySignedIn ? (
        <div className="workspace-home-cloud-prompt">
          <span>登录账号即可查看并使用云端布局</span>
          <button type="button" onClick={onOpenSettings}>去登录</button>
        </div>
      ) : null}

      {error ? (
        <div className="workspace-home-cloud-status" role="alert">{error}</div>
      ) : null}

      {relaySignedIn && loading && cloudLayouts.length === 0 ? (
        <div className="workspace-home-cloud-status" role="status">正在加载云端布局…</div>
      ) : null}

      {relaySignedIn && !loading && !error && cloudLayouts.length === 0 && localOnlyNames.length === 0 ? (
        <div className="workspace-home-cloud-status" role="status">云端暂无布局，可在分区布局中保存并上传</div>
      ) : null}

      {(cloudLayouts.length > 0 || localOnlyNames.length > 0) ? (
        <div className="workspace-home-cloud-grid">
          {cloudLayouts.map((cloud) => {
            const preview = cloud.items
              .slice(0, 2)
              .map((item) => (
                item.target.kind === 'terminal'
                  ? item.target.sessionName || '终端'
                  : item.target.kind === 'display'
                    ? item.target.displayName
                    : item.target.appName
              ))
              .join(' · ');
            return (
              <button
                key={cloud.id}
                type="button"
                className="workspace-home-cloud-card"
                data-source="cloud"
                data-testid={`workspace-home-cloud-card-${cloud.id}`}
                disabled={Boolean(applyingId)}
                onClick={() => { void applyCloud(cloud); }}
              >
                <span className="workspace-home-cloud-title">
                  <span>{cloud.name}</span>
                  <span className="workspace-home-cloud-badge">云端</span>
                </span>
                <span className="workspace-home-cloud-meta">
                  {applyingId === cloud.id
                    ? '正在加载…'
                    : `${cloud.items.length} 项 · v${cloud.version}${preview ? ` · ${preview}` : ''}`}
                </span>
              </button>
            );
          })}
          {localOnlyNames.map((key) => (
            <button
              key={`local-${key}`}
              type="button"
              className="workspace-home-cloud-card"
              data-source="local"
              data-testid={`workspace-home-local-card-${key}`}
              disabled={Boolean(applyingId)}
              onClick={() => applyLocal(key)}
            >
              <span className="workspace-home-cloud-title">
                <span>{key}</span>
                <span className="workspace-home-cloud-badge">本地</span>
              </span>
              <span className="workspace-home-cloud-meta">点击直接使用</span>
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
