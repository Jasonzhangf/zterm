import { MinimalIcon } from '../ambient';
import { HubTargetCapsuleBar, type HubTargetOption } from './HubTargetCapsuleBar';
import {
  decideSuperHubDropRoute,
  hasActiveRemoteWindowDropTarget,
  remoteWindowDirectDropChannel,
  type ResolvedSuperHubDropItem,
} from '../../lib/harmony-drop-bridge';
import { writeLastHubTarget } from '../../lib/quick-hub-client';
import {
  uploadItemsToFileHubTarget,
  uploadItemsToRemoteInboxAndGetPaths,
  uploadItemsToRemoteInboxAndOpen,
} from '../../lib/quick-drop-executor';
import type { FileHubTransportPort } from '../../pages/FileHubDrawer';
import type { Host } from '../../lib/types';

export interface PendingQuickDropState {
  readonly items: ResolvedSuperHubDropItem[];
  readonly forceHubOnly: boolean;
  readonly showHubPicker: boolean;
}

export interface QuickDropChoiceModalProps {
  readonly state: PendingQuickDropState;
  readonly activeRemoteSessionId: string | null;
  readonly hosts: readonly Host[];
  readonly targetOptions: readonly HubTargetOption[];
  readonly lastTargetId: string;
  readonly busy: boolean;
  readonly sourceDevice: string;
  readonly transport: FileHubTransportPort;
  readonly onUpdateState: (next: PendingQuickDropState | null) => void;
  readonly onUpdateLastTarget: (targetId: string) => void;
  readonly onSetBusy: (busy: boolean) => void;
  readonly onShowToast: (message: string, tone: 'info' | 'success' | 'error', autoHideMs?: number) => void;
  readonly onSendTerminalText: (sessionId: string, text: string) => void;
}

function revokePreviewUrls(items: readonly ResolvedSuperHubDropItem[]): void {
  items.forEach((item) => {
    if (item.previewUrl) {
      try {
        URL.revokeObjectURL(item.previewUrl);
      } catch {
        // ignore revoke failures
      }
    }
  });
}

export function QuickDropChoiceModal({
  state,
  activeRemoteSessionId,
  hosts,
  targetOptions,
  lastTargetId,
  busy,
  sourceDevice,
  transport,
  onUpdateState,
  onUpdateLastTarget,
  onSetBusy,
  onShowToast,
  onSendTerminalText,
}: QuickDropChoiceModalProps) {
  const hasRemotePanel = !state.forceHubOnly
    && (hasActiveRemoteWindowDropTarget() || Boolean(activeRemoteSessionId));
  const showCapsulePicker = state.showHubPicker || !hasRemotePanel;

  return (
    <div
      data-testid="superhub-drop-choice-modal"
      role="dialog"
      aria-modal="true"
      aria-label="选择文件发送去向"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 960,
        background: 'rgba(6, 10, 18, 0.72)',
        display: 'grid',
        placeItems: 'center',
        padding: 16,
      }}
    >
      <div
        style={{
          width: 'min(100%, 380px)',
          borderRadius: 10,
          border: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.16))',
          background: 'var(--zterm-panel-surface, #111827)',
          color: 'var(--zterm-panel-text, #f8fafc)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>
          {`已拖入 ${state.items.length} 项内容`}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 150, overflowY: 'auto' }}>
          {state.items.map((item) => (
            <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
              {item.previewUrl ? (
                <img src={item.previewUrl} alt={item.label} style={{ width: 28, height: 28, borderRadius: 6, objectFit: 'cover' }} />
              ) : (
                <MinimalIcon name={item.kind === 'text' ? 'file-text' : 'file'} size={15} style={{ flexShrink: 0, color: 'var(--zterm-panel-muted)' }} />
              )}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
            </div>
          ))}
        </div>
        {showCapsulePicker ? (
          <HubTargetCapsuleBar
            testId="superhub-drop-hub-capsule-bar"
            targets={targetOptions}
            lastTargetId={lastTargetId}
            busy={busy}
            title="选择中转站目标（点一下立即发送）"
            onSelectTarget={(targetId) => {
              const items = state.items;
              writeLastHubTarget(targetId);
              onUpdateLastTarget(targetId);
              onUpdateState(null);
              onSetBusy(true);
              const targetLabel = targetOptions.find((t) => t.id === targetId)?.label ?? targetId;
              onShowToast(`正在发送到中转站（${targetLabel}）...`, 'info', 0);
              void uploadItemsToFileHubTarget({
                transport,
                hosts,
                items,
                targetId,
                sourceDevice,
                onProgress: (text) => onShowToast(text, 'info', 0),
              }).then(({ count }) => {
                onShowToast(`已发送 ${count} 个文件到中转站（${targetLabel}）`, 'success');
              }).catch((err: unknown) => {
                onShowToast(`发送失败：${err instanceof Error ? err.message : String(err)}`, 'error', 6000);
              }).finally(() => {
                revokePreviewUrls(items);
                onSetBusy(false);
              });
            }}
            onCancel={() => {
              revokePreviewUrls(state.items);
              onUpdateState(null);
            }}
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              type="button"
              data-testid="superhub-drop-open-remote"
              onClick={() => {
                const items = state.items;
                const outcome = decideSuperHubDropRoute(hasRemotePanel, 'open-remote');
                if (outcome !== 'upload-and-open-remote' || !activeRemoteSessionId) {
                  onUpdateState({ items, forceHubOnly: true, showHubPicker: true });
                  return;
                }
                onUpdateState(null);
                onShowToast('正在发送到远端并打开...', 'info', 0);
                void uploadItemsToRemoteInboxAndOpen({
                  transport,
                  sessionId: activeRemoteSessionId,
                  items,
                  onProgress: (text) => onShowToast(text, 'info', 0),
                }).then(({ opened, revealed, errors }) => {
                  const msg = errors.length > 0
                    ? `部分失败：${errors[0]}`
                    : (revealed > 0 && opened === 0
                        ? `已发送 ${revealed} 项（可执行文件已在管理器定位）`
                        : `已发送并在远端打开 ${opened + revealed} 项`);
                  onShowToast(msg, errors.length > 0 ? 'error' : 'success');
                }).finally(() => revokePreviewUrls(items));
              }}
              style={{ padding: '11px 12px', borderRadius: 10, fontWeight: 600, background: 'var(--zterm-panel-active-text)', color: 'var(--zterm-panel-active)', border: 'none' }}
            >
              发过去直接打开
            </button>
            <button
              type="button"
              data-testid="superhub-drop-paste-path-remote"
              onClick={() => {
                const items = state.items;
                const outcome = decideSuperHubDropRoute(hasRemotePanel, 'paste-path-remote');
                if (outcome !== 'upload-and-paste-path' || !activeRemoteSessionId) {
                  onUpdateState({ items, forceHubOnly: true, showHubPicker: true });
                  return;
                }
                onUpdateState(null);
                onShowToast('正在上传并贴入远端路径...', 'info', 0);
                void uploadItemsToRemoteInboxAndGetPaths({
                  transport,
                  sessionId: activeRemoteSessionId,
                  items,
                  onProgress: (text) => onShowToast(text, 'info', 0),
                }).then(({ paths, errors }) => {
                  const joined = paths.join(' ');
                  if (joined) {
                    if (hasActiveRemoteWindowDropTarget()) {
                      remoteWindowDirectDropChannel.publish([{
                        id: `drop-path-${Date.now()}`,
                        kind: 'text',
                        label: joined,
                        text: joined,
                        mimeType: 'text/plain;charset=utf-8',
                        size: joined.length,
                      }]);
                    } else {
                      onSendTerminalText(activeRemoteSessionId, joined);
                    }
                  }
                  onShowToast(
                    errors.length > 0 ? `部分失败：${errors[0]}` : `已上传并贴入 ${paths.length} 个远端路径`,
                    errors.length > 0 ? 'error' : 'success',
                  );
                }).finally(() => revokePreviewUrls(items));
              }}
              style={{ padding: '11px 12px', borderRadius: 10, fontWeight: 600 }}
            >
              发过去并贴路径
            </button>
            <button
              type="button"
              data-testid="superhub-drop-to-file-hub"
              onClick={() => {
                const items = state.items;
                decideSuperHubDropRoute(hasRemotePanel, 'send-hub');
                onUpdateState({ items, forceHubOnly: state.forceHubOnly, showHubPicker: true });
              }}
              style={{ padding: '11px 12px', borderRadius: 10, fontWeight: 600 }}
            >
              传到中转站
            </button>
            <button
              type="button"
              data-testid="superhub-drop-cancel"
              onClick={() => {
                decideSuperHubDropRoute(hasRemotePanel, 'cancel');
                revokePreviewUrls(state.items);
                onUpdateState(null);
              }}
              style={{ padding: '8px 12px', borderRadius: 10 }}
            >
              取消
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
