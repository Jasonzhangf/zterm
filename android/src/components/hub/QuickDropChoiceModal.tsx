import { useState } from 'react';
import { AmbientButton, MinimalIcon } from '../ambient';
import { HubTargetCapsuleBar, type HubTargetOption } from './HubTargetCapsuleBar';
import {
  decideSuperHubDropRoute,
  hasActiveRemoteWindowDropTarget,
  remoteWindowDirectDropChannel,
  type ResolvedSuperHubDropItem,
} from '../../lib/harmony-drop-bridge';
import {
  readQuickShareAutoHub,
  writeLastHubTarget,
  writeQuickShareAutoHub,
} from '../../lib/quick-hub-client';
import {
  REMOTE_DROP_INBOX_DIR,
  dispatchQuickDropToTarget,
  uploadItemsToRemoteInboxAndGetPaths,
  uploadItemsToRemoteInboxAndOpen,
} from '../../lib/quick-drop-executor';
import type { FileHubTransportPort } from '../../pages/FileHubDrawer';
import type { Host } from '../../lib/types';

export interface PendingQuickDropState {
  readonly items: ResolvedSuperHubDropItem[];
  readonly forceHubOnly: boolean;
  readonly showHubPicker: boolean;
  readonly origin?: 'drop' | 'os-share' | 'orb-drop';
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
  const [autoHubEnabled, setAutoHubEnabled] = useState<boolean>(() => readQuickShareAutoHub());
  const isOsShare = state.origin === 'os-share';
  const headingText = isOsShare
    ? `准备发送 ${state.items.length} 项内容`
    : `已拖入 ${state.items.length} 项内容`;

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
          maxWidth: '100%',
          maxHeight: '85vh',
          overflow: 'hidden',
          boxSizing: 'border-box',
          borderRadius: 10,
          border: '1px solid var(--design-outline, var(--zterm-panel-border))',
          background: 'var(--design-surface, var(--zterm-panel-surface))',
          color: 'var(--design-text, var(--zterm-panel-text))',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>
          {headingText}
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
          <>
            <HubTargetCapsuleBar
              testId="superhub-drop-hub-capsule-bar"
              targets={targetOptions}
              lastTargetId={lastTargetId}
              busy={busy}
              title="选择目标（点一下立即发送）"
              onSelectTarget={(targetId) => {
                const items = state.items;
                writeLastHubTarget(targetId);
                onUpdateLastTarget(targetId);
                onUpdateState(null);
                onSetBusy(true);
                const targetLabel = targetOptions.find((t) => t.id === targetId)?.label ?? targetId;
                onShowToast(`正在发送至 ${targetLabel}...`, 'info', 0);
                void dispatchQuickDropToTarget({
                  transport,
                  hosts,
                  targetOptions,
                  items,
                  targetId,
                  sourceDevice,
                  onProgress: (text) => onShowToast(text, 'info', 0),
                }).then((res) => {
                  const toastText = res.mode === 'direct-peer-host'
                    ? `已直传 ${res.count} 项至 ${res.targetLabel}（${REMOTE_DROP_INBOX_DIR}）`
                    : res.mode === 'hub-shared'
                      ? `已发 ${res.count} 项到中转站（任意设备可拉取）`
                      : res.mode === 'hub-targeted-push'
                        ? `已发 ${res.count} 项给 ${res.targetLabel}（对方浮窗可一键保存）`
                        : res.fallbackFromDirectError
                          ? `${res.targetLabel} 直传未通，已暂存中转站（上线可拉取）`
                          : `${res.targetLabel} 当前离线，已暂存中转站（上线可拉取）`;
                  onShowToast(toastText, 'success');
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
            {isOsShare ? (
              <label
                data-testid="os-share-auto-hub-toggle"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  color: 'var(--zterm-panel-muted, #9aa1aa)',
                  cursor: 'pointer',
                  userSelect: 'none',
                  padding: '2px 2px 0',
                }}
              >
                <input
                  type="checkbox"
                  checked={autoHubEnabled}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoHubEnabled(next);
                    writeQuickShareAutoHub(next);
                  }}
                />
                <span>下次系统分享直接发中转站</span>
              </label>
            ) : null}
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <AmbientButton
              type="button"
              variant="option"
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
              style={{
                width: '100%',
                minHeight: 40,
                padding: '10px 12px',
                borderRadius: 8,
                fontWeight: 600,
                backgroundColor: 'var(--design-selected-strong, var(--zterm-panel-active))',
                color: 'var(--design-text, var(--zterm-panel-text))',
                border: '1px solid var(--design-outline-strong, var(--zterm-panel-border))',
              }}
            >
              发过去直接打开
            </AmbientButton>
            <AmbientButton
              type="button"
              variant="option"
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
              style={{
                width: '100%',
                minHeight: 40,
                padding: '10px 12px',
                borderRadius: 8,
                fontWeight: 600,
                backgroundColor: 'var(--design-surface-raised, var(--zterm-panel-surface))',
                color: 'var(--design-text, var(--zterm-panel-text))',
                border: '1px solid var(--design-outline, var(--zterm-panel-border))',
              }}
            >
              发过去并贴路径
            </AmbientButton>
            <AmbientButton
              type="button"
              variant="option"
              data-testid="superhub-drop-to-file-hub"
              onClick={() => {
                const items = state.items;
                decideSuperHubDropRoute(hasRemotePanel, 'send-hub');
                onUpdateState({ items, forceHubOnly: state.forceHubOnly, showHubPicker: true });
              }}
              style={{
                width: '100%',
                minHeight: 40,
                padding: '10px 12px',
                borderRadius: 8,
                fontWeight: 600,
                backgroundColor: 'var(--design-surface-raised, var(--zterm-panel-surface))',
                color: 'var(--design-text, var(--zterm-panel-text))',
                border: '1px solid var(--design-outline, var(--zterm-panel-border))',
              }}
            >
              传到中转站
            </AmbientButton>
            <AmbientButton
              type="button"
              variant="option"
              data-testid="superhub-drop-cancel"
              onClick={() => {
                decideSuperHubDropRoute(hasRemotePanel, 'cancel');
                revokePreviewUrls(state.items);
                onUpdateState(null);
              }}
              style={{
                width: '100%',
                minHeight: 36,
                padding: '8px 12px',
                borderRadius: 8,
                backgroundColor: 'transparent',
                color: 'var(--design-text-muted, var(--zterm-panel-muted))',
                border: '1px solid var(--design-outline, var(--zterm-panel-border))',
              }}
            >
              取消
            </AmbientButton>
          </div>
        )}
      </div>
    </div>
  );
}
