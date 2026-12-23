// @policy-table
import type {
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamTargetManifest,
} from '../../lib/types';
import {
  buildRemoteWindowAppTargetGroups,
  formatRemoteWindowAppName,
  formatTargetKind,
  formatTargetSubtitle,
  isRemoteWindowChromeTarget,
  safeRemoteWindowGroupId,
} from './remote-window-overlay-helpers';
import { styles } from './remote-window-overlay-styles';
import { AmbientButton } from '../ambient';

export interface RemoteWindowTargetPickerProps {
  phase: 'targetEnumerating' | 'pickerOpen';
  targets: RemoteWindowStreamTargetManifest[];
  errors: RemoteWindowStreamErrorPayload[];
  errorMessage: string | null;
  catalogRefreshing: boolean;
  itermPaneTargetsExpanded: boolean;
  onToggleItermPaneTargets: () => void;
  onSelectTarget: (target: RemoteWindowStreamTargetManifest) => void;
  onRefresh: () => void;
  onClose: () => void;
  browserOnly?: boolean;
  embedded?: boolean;
}

function RemoteWindowPickerErrors({ errors }: { errors: RemoteWindowStreamErrorPayload[] }) {
return (errors.length === 0) ? (() => {
    return null;
  })() : (() => {
return (
    <div data-testid="remote-window-partial-errors" style={styles.errorStrip}>
      {errors.map((error) => (
        <div key={`${error.requestId}:${error.code}:${error.message}`}>
          {error.code}: {error.message}
        </div>
      ))}
    </div>
  );
})();
}

const REMOTE_WINDOW_PICKER_PHASE_UI_TABLE: Readonly<
  Record<
    RemoteWindowTargetPickerProps['phase'],
    {
      showTargets: boolean;
      showLoading: boolean;
      showErrors: boolean;
      formatSubtitle: (count: number, refreshing: boolean) => string;
    }
  >
> = {
  targetEnumerating: {
    showTargets: false,
    showLoading: true,
    showErrors: false,
    formatSubtitle: () => '读取中...',
  },
  pickerOpen: {
    showTargets: true,
    showLoading: false,
    showErrors: true,
    formatSubtitle: (count, refreshing) => `${count} 个目标${refreshing ? ' · 更新中' : ''}`,
  },
};

export function RemoteWindowTargetPicker({
  phase,
  targets,
  errors,
  errorMessage,
  catalogRefreshing,
  itermPaneTargetsExpanded,
  onToggleItermPaneTargets,
  onSelectTarget,
  onRefresh,
  onClose,
  browserOnly = false,
  embedded = false,
}: RemoteWindowTargetPickerProps) {
  const phaseView = REMOTE_WINDOW_PICKER_PHASE_UI_TABLE[phase];
  const visibleTargets = browserOnly ? targets.filter(isRemoteWindowChromeTarget) : targets;
  const appGroups = phaseView.showTargets ? buildRemoteWindowAppTargetGroups(visibleTargets) : [];
  const itermPaneTargets = phaseView.showTargets
    ? visibleTargets.filter((target) => target.videoTarget.kind === 'iterm2-pane')
    : [];
  const subtitle = phaseView.formatSubtitle(visibleTargets.length, catalogRefreshing);
  return (
    <div data-testid="remote-window-picker" style={{
      ...styles.pickerPanel,
      ...(embedded ? {
        position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
        maxHeight: 'none', height: 'auto', border: 0, borderRadius: 0,
        boxShadow: 'none', backdropFilter: 'none',
      } : {}),
    }}>
      {embedded ? <div data-testid="remote-window-embedded-picker-header" style={{ ...styles.panelHeader, padding: '8px 12px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
          <div style={styles.panelTitle}>{browserOnly ? '浏览器窗口' : '远程窗口'}</div>
          <div style={styles.panelSubtitle}>{subtitle}</div>
        </div>
        <AmbientButton type="button" aria-label="关闭远程窗口选择" onClick={onClose} style={styles.headerIconButton}>×</AmbientButton>
      </div> : <div style={{ ...styles.panelHeader, padding: '8px 12px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
          <div style={styles.panelTitle}>{browserOnly ? '浏览器窗口' : '远程窗口'}</div>
          <div style={styles.panelSubtitle}>{subtitle}</div>
        </div>
        <div style={styles.panelActions}>
          <AmbientButton
            type="button"
            aria-label="刷新远程窗口列表"
            onClick={onRefresh}
            style={styles.headerButton}
          >
            刷新
          </AmbientButton>
          <AmbientButton type="button" aria-label="关闭远程窗口选择" onClick={onClose} style={styles.headerIconButton}>
            ×
          </AmbientButton>
        </div>
      </div>}
      {phaseView.showErrors && errorMessage ? (
        <div data-testid="remote-window-picker-error" style={styles.errorBox}>{errorMessage}</div>
      ) : null}
      {phaseView.showErrors && visibleTargets.length === 0 ? <RemoteWindowPickerErrors errors={errors} /> : null}
      <div style={{ ...styles.targetList, padding: 8, gap: 6, ...(embedded ? { flex: 1, maxHeight: 'none' } : {}) }}>
        {phaseView.showLoading ? (
          <div data-testid="remote-window-picker-loading" style={styles.emptyState}>读取中</div>
        ) : visibleTargets.length === 0 ? (
          <div data-testid="remote-window-picker-empty" style={styles.emptyState}>{browserOnly ? '没有可用的 Chrome 窗口' : '没有可选窗口'}</div>
        ) : (
          <>
            {appGroups.map((group) => {
              const primary = group.targets[0];
              return (
                <AmbientButton
                  type="button"
                  key={group.groupId}
                  data-testid={`remote-window-app-group-${safeRemoteWindowGroupId(group.groupId)}`}
                  data-primary-target-id={primary.streamTargetId}
                  onClick={() => onSelectTarget(primary)}
                  style={styles.targetGroupRow}
                >
                  <span style={styles.targetKind}>App</span>
                  <span style={styles.targetMain}>{group.title || group.appBundleId}</span>
                  <span data-testid={`remote-window-target-${primary.streamTargetId}`} style={styles.targetMeta}>
                    {group.targets.length} 个窗口 · 打开后在视频内切换 · {formatTargetSubtitle(primary)}
                  </span>
                </AmbientButton>
              );
            })}
            {itermPaneTargets.length > 0 ? (
              <AmbientButton
                type="button"
                data-testid="remote-window-iterm-pane-group"
                aria-expanded={itermPaneTargetsExpanded}
                onClick={onToggleItermPaneTargets}
                style={styles.targetGroupRow}
              >
                <span style={styles.targetKind}>iTerm2</span>
                <span style={styles.targetMain}>iTerm2 Panes</span>
                <span style={styles.targetMeta}>
                  {itermPaneTargetsExpanded ? `${itermPaneTargets.length} 个 pane` : `${itermPaneTargets.length} 个 pane · 已折叠`}
                </span>
              </AmbientButton>
            ) : null}
            {itermPaneTargetsExpanded ? itermPaneTargets.map((target) => (
              <AmbientButton
                key={target.streamTargetId}
                type="button"
                data-testid={`remote-window-target-${target.streamTargetId}`}
                onClick={() => onSelectTarget(target)}
                style={styles.targetRow}
              >
                <span style={styles.targetKind}>{formatTargetKind(target)}</span>
                <span style={styles.targetMain}>{formatRemoteWindowAppName(target)}</span>
                <span style={styles.targetMeta}>{formatTargetSubtitle(target)}</span>
              </AmbientButton>
            )) : null}
          </>
        )}
      </div>
    </div>
  );
}
