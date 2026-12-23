// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import {
  buildRemoteWindowAppTargetGroups,
  formatRemoteWindowAppName,
  formatTargetSubtitle,
  readRemoteWindowFavoriteApps,
  safeRemoteWindowGroupId,
  sortRemoteWindowAppGroupsByFavorite,
  writeRemoteWindowFavoriteApps,
  type RemoteWindowFavoriteAppEntry,
} from './remote-window-overlay-helpers';
import { styles } from './remote-window-overlay-styles';
import { AmbientButton, AmbientInput } from '../ambient';
import { RemoteWindowIcon } from './remote-window-icons';

export interface RemoteWindowAppSwitchProps {
  targets: RemoteWindowStreamTargetManifest[];
  activeTargetId: string;
  catalogSyncError: string | null;
  onSelectTarget: (target: RemoteWindowStreamTargetManifest) => void;
  onDismiss: () => void;
  onChangeHostOrTarget?: () => void;
  onCloseStream?: () => void;
}

export interface RemoteWindowLockedAppSwitchProps {
  visible: boolean;
  targets: RemoteWindowStreamTargetManifest[];
  siblings?: RemoteWindowStreamTargetManifest[];
  currentTarget: RemoteWindowStreamTargetManifest | null;
  catalogSyncError: string | null;
  onSwitchFocus: (target: RemoteWindowStreamTargetManifest) => void;
  onSelectTarget: (target: RemoteWindowStreamTargetManifest) => void;
  onDismiss: () => void;
  onChangeHostOrTarget?: () => void;
  onCloseStream?: () => void;
}

export function RemoteWindowAppSwitchPanel({
  visible,
  targets,
  siblings,
  currentTarget,
  catalogSyncError,
  onSwitchFocus,
  onSelectTarget,
  onDismiss,
  onChangeHostOrTarget,
  onCloseStream,
}: RemoteWindowLockedAppSwitchProps) {
return (!visible) ? (() => { return null; })() : (!currentTarget) ? (() => { throw new Error("Remote window target-locked app switch requires a current target"); })() : (() => {
return (
    <RemoteWindowAppSwitch
      targets={targets}
      activeTargetId={currentTarget.streamTargetId}
      catalogSyncError={catalogSyncError}
      onSelectTarget={(target) => {
        onDismiss();
        ((siblings?.some((item) => item.streamTargetId === target.streamTargetId)) ? (() => { onSwitchFocus(target); })() : (() => { onSelectTarget(target); })());
      }}
      onDismiss={onDismiss}
      onChangeHostOrTarget={onChangeHostOrTarget}
      onCloseStream={onCloseStream}
    />
  );
})();
}

export function RemoteWindowAppSwitch({
  targets,
  activeTargetId,
  catalogSyncError,
  onSelectTarget,
  onDismiss,
  onChangeHostOrTarget,
  onCloseStream,
}: RemoteWindowAppSwitchProps) {
  const [favorites, setFavorites] = useState<Record<string, RemoteWindowFavoriteAppEntry>>(() => readRemoteWindowFavoriteApps());
  const [menuGroupKey, setMenuGroupKey] = useState<string | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const clearLongPress = useCallback(() => {
    ((longPressTimerRef.current !== null) ? (() => {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    })() : undefined);
  }, []);
  useEffect(() => clearLongPress, [clearLongPress]);

  const updateFavorites = useCallback((updater: (prev: Record<string, RemoteWindowFavoriteAppEntry>) => Record<string, RemoteWindowFavoriteAppEntry>) => {
    setFavorites((prev) => {
      const next = updater(prev);
      writeRemoteWindowFavoriteApps(next);
      return next;
    });
  }, []);

  const appGroups = sortRemoteWindowAppGroupsByFavorite(buildRemoteWindowAppTargetGroups(targets), favorites);
  const activeGroup = appGroups.findIndex((group) => group.targets.some((target) => target.streamTargetId === activeTargetId));
  ((activeGroup > 0) ? (() => { appGroups.unshift(...appGroups.splice(activeGroup, 1)); })() : undefined);
  const itermTargets = targets.filter((target) => target.videoTarget.kind === 'iterm2-pane');
  const renderTarget = (target: RemoteWindowStreamTargetManifest, favoriteKey?: string) => {
    const active = target.streamTargetId === activeTargetId;
    return (
      <AmbientButton
        key={target.streamTargetId}
        type="button"
        data-no-drag="true"
        data-testid={`remote-window-active-app-${'switch'}-target-${target.streamTargetId}`}
        aria-current={active ? 'true' : undefined}
        onPointerDown={() => {
return (!favoriteKey) ? (() => { return; })() : (() => {
longPressTriggeredRef.current = false;
clearLongPress();
longPressTimerRef.current = window.setTimeout(() => {
            longPressTriggeredRef.current = true;
            longPressTimerRef.current = null;
            setMenuGroupKey(favoriteKey);
            setRenamingKey(null);
          }, 450);
})();
}}
        onPointerUp={clearLongPress}
        onPointerCancel={clearLongPress}
        onContextMenu={(event) => {
return (!favoriteKey) ? (() => { return; })() : (() => {
event.preventDefault();
setMenuGroupKey(favoriteKey);
setRenamingKey(null);
})();
}}
        onClick={() => {
return (longPressTriggeredRef.current) ? (() => {
            longPressTriggeredRef.current = false;
            return;
          })() : (() => {
((active) ? (() => { onDismiss(); })() : (() => { onSelectTarget(target); })());
})();
}}
        style={active ? styles.appSwitchTargetRowActive : styles.appSwitchTargetRow}
      >
        <span style={styles.appSwitchTargetTitle}>
          {target.videoTarget.title?.trim() || formatRemoteWindowAppName(target)}
        </span>
        <span style={styles.appSwitchTargetMeta}>{formatTargetSubtitle(target)}</span>
      </AmbientButton>
    );
  };

  return (
    <div data-testid="remote-window-active-app-switch-list" data-no-drag="true" className="rw-corner-target-list" style={styles.appSwitchPopover}>
      {onChangeHostOrTarget || onCloseStream ? (
        <div
          data-testid="remote-window-target-actions"
          style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingBottom: 6, borderBottom: '1px solid var(--zterm-panel-border)' }}
        >
          {onChangeHostOrTarget ? (
            <AmbientButton
              type="button"
              data-no-drag="true"
              data-testid="remote-window-switch-host-target"
              onClick={() => {
                onDismiss();
                onChangeHostOrTarget();
              }}
              style={{ ...styles.headerModeButtonActive, flex: '1 1 auto' }}
            >
              换主机 / 重选目标
            </AmbientButton>
          ) : null}
          {onCloseStream ? (
            <AmbientButton
              type="button"
              data-no-drag="true"
              data-testid="remote-window-target-close-stream"
              onClick={() => {
                onDismiss();
                onCloseStream();
              }}
              style={{ ...styles.headerButton, color: 'var(--zterm-panel-danger)', borderColor: 'var(--zterm-panel-danger-border)' }}
            >
              退出当前串流
            </AmbientButton>
          ) : null}
        </div>
      ) : null}
      {catalogSyncError ? (
        <div data-testid="remote-window-active-catalog-sync-error" style={styles.appSwitchError}>
          {catalogSyncError}
        </div>
      ) : null}
      {appGroups.map((group) => {
        const menuOpen = menuGroupKey === group.favoriteKey;
        const renaming = renamingKey === group.favoriteKey;
        return (
          <div
            key={group.groupId}
            data-testid={`remote-window-active-app-${'switch'}-group-${safeRemoteWindowGroupId(group.groupId)}`}
            data-favorite={group.favorite ? 'true' : 'false'}
            style={styles.appSwitchGroup}
          >
            <div
              style={styles.appSwitchGroupTitle}
              onPointerDown={() => {
                longPressTriggeredRef.current = false;
                clearLongPress();
                longPressTimerRef.current = window.setTimeout(() => {
                  longPressTriggeredRef.current = true;
                  longPressTimerRef.current = null;
                  setMenuGroupKey(group.favoriteKey);
                  setRenamingKey(null);
                }, 450);
              }}
              onPointerUp={clearLongPress}
              onPointerCancel={clearLongPress}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuGroupKey(group.favoriteKey);
                setRenamingKey(null);
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                {group.favorite ? <RemoteWindowIcon name="star-filled" size={12} /> : null}
                <span>{group.displayTitle}</span>
              </span>
              <span style={styles.appSwitchGroupCount}>{group.targets.length}</span>
            </div>
            {menuOpen ? (
              <div data-testid="remote-window-app-context-menu" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '4px 6px' }}>
                <AmbientButton
                  type="button"
                  data-testid="remote-window-app-favorite-toggle"
                  onClick={() => {
                    updateFavorites((prev) => ({
                      ...prev,
                      [group.favoriteKey]: {
                        ...prev[group.favoriteKey],
                        favorite: !group.favorite,
                      },
                    }));
                    setMenuGroupKey(null);
                  }}
                  style={styles.headerButton}
                >
                  {group.favorite ? '取消收藏' : '收藏'}
                </AmbientButton>
                {group.favorite ? (
                  <AmbientButton
                    type="button"
                    data-testid="remote-window-app-rename-button"
                    onClick={() => {
                      setRenamingKey(group.favoriteKey);
                      setRenameDraft(group.displayTitle);
                    }}
                    style={styles.headerButton}
                  >
                    改名
                  </AmbientButton>
                ) : null}
                <AmbientButton type="button" onClick={() => setMenuGroupKey(null)} style={styles.headerButton}>关闭</AmbientButton>
              </div>
            ) : null}
            {renaming ? (
              <div style={{ display: 'flex', gap: 6, padding: '4px 6px' }}>
                <AmbientInput
                  data-testid="remote-window-app-rename-input"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  placeholder="输入收藏名称"
                  style={{ flex: 1, minWidth: 0, height: 30, padding: '0 8px' }}
                />
                <AmbientButton
                  type="button"
                  data-testid="remote-window-app-rename-save"
                  onClick={() => {
                    updateFavorites((prev) => ({
                      ...prev,
                      [group.favoriteKey]: {
                        favorite: true,
                        alias: renameDraft.trim() || undefined,
                      },
                    }));
                    setRenamingKey(null);
                    setMenuGroupKey(null);
                  }}
                  style={styles.headerButton}
                >
                  保存
                </AmbientButton>
              </div>
            ) : null}
            {group.targets.map((target) => renderTarget(target, group.favoriteKey))}
          </div>
        );
      })}
      {itermTargets.length > 0 ? (
        <div data-testid="remote-window-active-app-switch-group-iterm2" style={styles.appSwitchGroup}>
          <div style={styles.appSwitchGroupTitle}>
            <span>iTerm2 Panes</span>
            <span style={styles.appSwitchGroupCount}>{itermTargets.length}</span>
          </div>
          {itermTargets.map((target) => renderTarget(target))}
        </div>
      ) : null}
      {targets.length === 0 ? <div style={styles.appSwitchEmpty}>没有可切换窗口</div> : null}
    </div>
  );
}
