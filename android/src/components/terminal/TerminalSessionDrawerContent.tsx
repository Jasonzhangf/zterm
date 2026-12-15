import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  DRAWER_WIDTH,
  DRAWER_MAX_WIDTH,
  SWIPE_CLOSE_THRESHOLD_PX,
  SWIPE_CLOSE_VERTICAL_TOLERANCE_PX,
  DRAWER_TOUCH_TARGET_PX,
  shortenFolderLabel,
} from './terminal-session-drawer-helpers';
import { TerminalSessionDrawerFolderMenu } from './TerminalSessionDrawerFolderMenu';
import { TerminalSessionDrawerHiddenTray } from './TerminalSessionDrawerHiddenTray';
import { TerminalSessionDrawerSessionRow } from './TerminalSessionDrawerSessionRow';
import {
  DrawerCloseIcon,
  DrawerChevronIcon,
  DrawerFolderIcon,
} from './TerminalSessionDrawerIcons';
import { TerminalSessionDrawerNewSessionDialog } from './TerminalSessionDrawerNewSessionDialog';
import { TerminalSessionDrawerSlotMenu } from './TerminalSessionDrawerSlotMenu';
import { terminalSessionDrawerPropsEqual, useTerminalSessionDrawerGroups } from './useTerminalSessionDrawerGroups';
import { getServerIdentityTone } from '../../lib/server-identity';
import { AmbientButton } from '../ambient';
import type {
  TerminalSessionDrawerItem,
  TerminalSessionDrawerProps,
} from '../../lib/plugin-session-drawer/session-drawer-contract';
import {
  SESSION_DRAWER_FILTER_LABELS,
  SESSION_DRAWER_FILTER_MODES,
} from '../../lib/plugin-session-drawer/session-drawer-visibility';
import {
  DRAWER_EMPTY_STATE_PROJECTION_CHIPS,
  DRAWER_FOCUS_RESTORE_PLAN_CHIPS,
  DRAWER_FOLDER_ROW_PROJECTION_CHIPS,
  DRAWER_SWIPE_CLOSE_GESTURE_CHIPS,
} from './terminal-session-drawer-chips';
export const TERMINAL_SESSION_DRAWER_ROW_MIN_HEIGHT_PX = 56;
export const TERMINAL_SESSION_DRAWER_ROW_TITLE_FONT_SIZE_PX = 13;
export const TERMINAL_SESSION_DRAWER_ROW_SUBTITLE_FONT_SIZE_PX = 11;

export function terminalSessionDrawerHiddenRestoreTestId(sessionName: string): string {
  const safeName = sessionName
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'session';
  return `terminal-session-drawer-restore-hidden-${safeName}`;
}
export type {
  TerminalSessionDrawerHost,
  TerminalSessionDrawerItem,
  TerminalSessionDrawerProps,
  TerminalSessionGroupLayoutAxis,
  TerminalSessionGroupSlotName,
} from '../../lib/plugin-session-drawer/session-drawer-contract';
function TerminalSessionDrawerComponent({
  open,
  topInsetPx = 0,
  bottomInsetPx = 0,
  sessions,
  unfilteredSessions = [],
  hosts = [],
  onClose,
  onSelectSession,
  onCloseSession,
  onAssignSessionGroupSlot,
  sessionGroupLayoutAxis = 'vertical',
  onOpenQuickTabPicker,
  onDebugAddEvent,
  onHideSession,
  onRestoreAllHiddenSessions,
  hostSummaries = [],
  hiddenSessionCount = 0,
  hiddenSessionNames = [],
  onRestoreHiddenSession,
  selectedHostKey: selectedHostKeyProp,
  onSelectHost,
  hiddenHostKeys = [],
  onHideHost,
  onRestoreHiddenHost,
  onRestoreAllHiddenHosts,
  unfilteredSessionCount,
  filterMode,
  onFilterModeChange,
  terminalShellSkin = 'light',
}: TerminalSessionDrawerProps) {
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const folderPointerGestureRef = useRef(false);
  const drawerRef = useRef<HTMLElement | null>(null);
  const overlayRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusReturnTargetRef = useRef<HTMLElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const [slotMenu, setSlotMenu] = useState<{
    sessionId: string;
    title: string;
    closeDisabled?: boolean;
    x: number;
    y: number;
    anchorTop?: number;
  } | null>(null);
  const [newSessionDraft, setNewSessionDraft] = useState<{
    hostKey?: string;
    sessionName: string;
    cwd: string;
    terminalBackend: 'tmux' | 'herdr';
  } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ cwd: string; x: number; y: number } | null>(null);
  const isDrawerChromeElement = (element: Element | null) => {
    if (!(element instanceof HTMLElement)) {
      return false;
    }
    return Boolean(drawerRef.current?.contains(element) || overlayRef.current === element);
  };
  const restoreFocusOutsideDrawer = () => {
    const activeElement = document.activeElement;
    const returnTarget = focusReturnTargetRef.current;
    const action = DRAWER_FOCUS_RESTORE_PLAN_CHIPS.run(undefined, {
      isActiveInsideDrawer:
        activeElement instanceof HTMLElement && isDrawerChromeElement(activeElement),
      returnTargetConnected: Boolean(returnTarget?.isConnected),
      returnTargetInsideDrawer: Boolean(returnTarget && isDrawerChromeElement(returnTarget)),
      returnTargetInertOrHidden: Boolean(
        returnTarget?.closest('[inert], [aria-hidden="true"]'),
      ),
    });
    if (action === 'ignore-focus-already-outside' || !(activeElement instanceof HTMLElement)) {
      return;
    }
    if (action === 'focus-return-target-with-blur-fallback' && returnTarget) {
      returnTarget.focus({ preventScroll: true });
      if (!isDrawerChromeElement(document.activeElement)) {
        return;
      }
    }
    activeElement.blur();
  };
  const requestCloseDrawer = () => {
    restoreFocusOutsideDrawer();
    onClose();
  };
  useEffect(() => {
    if (open) {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement && !isDrawerChromeElement(activeElement)) {
        focusReturnTargetRef.current = activeElement;
      }
      closeButtonRef.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const buildDefaultSessionName = () => {
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\..+$/, '')
      .replace('T', '-');
    return `zterm-${stamp}`;
  };
  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };
  const activateCloseSession = (sessionId: string) => {
    clearLongPressTimer();
    restoreFocusOutsideDrawer();
    onCloseSession(sessionId);
  };
  const openSlotMenu = (session: TerminalSessionDrawerItem, x: number, y: number, anchorTop?: number) => {
    if (!onAssignSessionGroupSlot && !onHideSession && !onCloseSession) {
      return;
    }
    setSlotMenu({
      sessionId: session.id,
      title: session.title,
      closeDisabled: session.closeDisabled,
      x,
      y,
      anchorTop,
    });
  };
  const describeEventTarget = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) {
      return 'unknown';
    }
    const testIdOwner = target.closest('[data-testid]') as HTMLElement | null;
    if (testIdOwner?.dataset.testid) {
      return testIdOwner.dataset.testid;
    }
    if (target.dataset.testid) {
      return target.dataset.testid;
    }
    return target.tagName.toLowerCase();
  };
  const [hostActionTarget, setHostActionTarget] = useState<{ hostKey: string; hostLabel: string } | null>(null);
  const hostLongPressTimerRef = useRef<number | null>(null);
  const hostLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const clearHostLongPressTimer = () => {
    if (hostLongPressTimerRef.current !== null) {
      window.clearTimeout(hostLongPressTimerRef.current);
      hostLongPressTimerRef.current = null;
    }
    hostLongPressOriginRef.current = null;
  };
  const {
    hostGroups,
    showHostRail,
    multiHost,
    selectHost,
    effectiveHostKey,
    activeFilterMode,
    totalSessionCount,
    segmentCounts,
    hasKnownSessions,
    hostHiddenCount,
    cwdGroups,
    activeFolderCwd,
  } = useTerminalSessionDrawerGroups({
    open,
    sessions,
    unfilteredSessions,
    hosts,
    hiddenHostKeys,
    hostSummaries,
    hiddenSessionCount,
    unfilteredSessionCount,
    filterMode,
    selectedHostKeyProp,
    onSelectHost,
  });
  const [expandedFolderCwd, setExpandedFolderCwd] = useState<string | null>(activeFolderCwd);
  const [collapsedMasterFolders, setCollapsedMasterFolders] = useState<Set<string>>(() => new Set());
  const [expandedOtherFoldersInMasterMode, setExpandedOtherFoldersInMasterMode] = useState<Set<string>>(() => new Set());
  // Rows the list actually paints: primary rows plus explicit unclassified
  // rows. Role-filtered rows count only after the user opens "+N 窗口".
  const displayedSessionCount = useMemo(
    () => cwdGroups.reduce((total, folder) => {
      const showsOthers = activeFilterMode === 'only-master'
        && expandedOtherFoldersInMasterMode.has(folder.cwd);
      return total
        + folder.items.length
        + folder.unclassifiedItems.length
        + (showsOthers ? folder.otherItems.length : 0);
    }, 0),
    [activeFilterMode, cwdGroups, expandedOtherFoldersInMasterMode],
  );

  useEffect(() => {
    setExpandedFolderCwd((current) => (
      current && cwdGroups.some((group) => group.cwd === current)
        ? current
        : activeFolderCwd
    ));
  }, [activeFolderCwd, cwdGroups]);
  useEffect(() => {
    if (activeFilterMode !== 'only-master') {
      setCollapsedMasterFolders((current) => (current.size === 0 ? current : new Set()));
      setExpandedOtherFoldersInMasterMode((current) => (current.size === 0 ? current : new Set()));
    }
  }, [activeFilterMode]);
  const currentHostGroup = useMemo(() => {
    if (!multiHost) {
      return hostGroups[0] || null;
    }
    return hostGroups.find((g) => g.groupKey === effectiveHostKey) || hostGroups[0] || null;
  }, [effectiveHostKey, hostGroups, multiHost]);

  useEffect(() => {
    if (!folderMenu && !slotMenu) return undefined;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFolderMenu(null);
        setSlotMenu(null);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [folderMenu, slotMenu]);

  const openNewSessionDialog = () => {
    const hostBackend = currentHostGroup?.sessions.find((s) => s.terminalBackend)?.terminalBackend;
    setNewSessionDraft({
      hostKey: currentHostGroup?.hostKey,
      sessionName: buildDefaultSessionName(),
      cwd: '~/',
      terminalBackend: hostBackend === 'herdr' ? 'herdr' : 'tmux',
    });
  };

  const confirmNewSession = () => {
    const sessionName = newSessionDraft?.sessionName.trim() || '';
    const cwd = newSessionDraft?.cwd.trim() || '~/';
    if (!newSessionDraft || !sessionName) {
      return;
    }
    onOpenQuickTabPicker(newSessionDraft.hostKey, { sessionName, cwd, terminalBackend: newSessionDraft.terminalBackend });
    setNewSessionDraft(null);
  };

  const renderSessionRow = (session: TerminalSessionDrawerItem) => (
    <TerminalSessionDrawerSessionRow
      key={session.stableKey}
      session={session}
      sessionGroupLayoutAxis={sessionGroupLayoutAxis}
      rowMinHeightPx={TERMINAL_SESSION_DRAWER_ROW_MIN_HEIGHT_PX}
      titleFontSizePx={TERMINAL_SESSION_DRAWER_ROW_TITLE_FONT_SIZE_PX}
      subtitleFontSizePx={TERMINAL_SESSION_DRAWER_ROW_SUBTITLE_FONT_SIZE_PX}
      onSelectSession={onSelectSession}
      onOpenSlotMenu={openSlotMenu}
      onDismissFolderMenu={() => setFolderMenu(null)}
    />
  );

  return (
    <>
      <AmbientButton
        type="button"
        data-amb-flat="true"
        aria-label="关闭 session 抽屉"
        aria-hidden={!open}
        inert={!open}
        data-testid="terminal-session-drawer-overlay"
        disabled={!open}
        tabIndex={open ? 0 : -1}
        ref={overlayRef}
        onClick={requestCloseDrawer}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            requestCloseDrawer();
          }
        }}
        style={{
          position: 'absolute',
          inset: 0,
          height: 'auto',
          minHeight: 0,
          border: 'none',
          background: 'color-mix(in srgb, #16191f 22%, transparent)',
          zIndex: 149,
          padding: 0,
          margin: 0,
          opacity: open ? 1 : 0,
          pointerEvents: open ? 'auto' : 'none',
          transition: 'opacity 150ms ease',
        }}
      />
      <aside
        ref={drawerRef}
        aria-hidden={!open}
        inert={!open}
        className="zterm-neo-drawer"
        data-terminal-shell-skin={terminalShellSkin}
        data-testid="terminal-session-drawer"
        data-state={open ? 'open' : 'closed'}
        onTouchStartCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('[data-testid="terminal-session-drawer-host-rail"]')) {
            touchStartRef.current = null;
            return;
          }
          onDebugAddEvent?.(`cap:start:${describeEventTarget(event.target)}`);
          onDebugAddEvent?.('drawer:touchstart');
          const touch = event.touches[0];
          if (!touch) {
            touchStartRef.current = null;
            return;
          }
          touchStartRef.current = { x: touch.clientX, y: touch.clientY };
        }}
        onTouchMoveCapture={(event) => {
          const onHostRail =
            event.target instanceof Element
            && Boolean(event.target.closest('[data-testid="terminal-session-drawer-host-rail"]'));
          const touch = event.touches[0];
          const swipeAction = DRAWER_SWIPE_CLOSE_GESTURE_CHIPS.run(undefined, {
            onHostRail,
            start: touchStartRef.current,
            current: touch ? { x: touch.clientX, y: touch.clientY } : null,
            enforceVerticalTolerance: false,
            swipeCloseThresholdPx: SWIPE_CLOSE_THRESHOLD_PX,
            verticalTolerancePx: SWIPE_CLOSE_VERTICAL_TOLERANCE_PX,
          });
          if (swipeAction === 'abort-host-rail-target') {
            touchStartRef.current = null;
            return;
          }
          if (swipeAction !== 'commit-swipe-close') {
            return;
          }
          touchStartRef.current = null;
          clearLongPressTimer();
          requestCloseDrawer();
        }}
        onTouchEndCapture={(event) => {
          const onHostRail =
            event.target instanceof Element
            && Boolean(event.target.closest('[data-testid="terminal-session-drawer-host-rail"]'));
          if (onHostRail) {
            touchStartRef.current = null;
            return;
          }
          onDebugAddEvent?.(`cap:end:${describeEventTarget(event.target)}`);
          onDebugAddEvent?.('drawer:touchend');
          const start = touchStartRef.current;
          touchStartRef.current = null;
          const touch = event.changedTouches[0];
          const swipeAction = DRAWER_SWIPE_CLOSE_GESTURE_CHIPS.run(undefined, {
            onHostRail: false,
            start,
            current: touch ? { x: touch.clientX, y: touch.clientY } : null,
            enforceVerticalTolerance: true,
            swipeCloseThresholdPx: SWIPE_CLOSE_THRESHOLD_PX,
            verticalTolerancePx: SWIPE_CLOSE_VERTICAL_TOLERANCE_PX,
          });
          if (swipeAction === 'commit-swipe-close') {
            requestCloseDrawer();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            requestCloseDrawer();
          }
        }}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          bottom: 0,
          width: DRAWER_WIDTH,
          maxWidth: DRAWER_MAX_WIDTH,
          // Android WebView retains stale row text when the open drawer keeps
          // a translateX layer over the live terminal surface.
          transform: open ? 'none' : 'translateX(calc(-100% - 12px))',
          transition: open ? 'none' : 'transform 180ms ease',
          zIndex: 150,
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--zterm-panel-bg)',
          color: 'var(--zterm-panel-text)',
          borderRight: '1px solid var(--zterm-panel-border)',
          // Android WebView 对 backdrop-filter 支持差：抽屉背景已是不透明色，
          // 每次底层 terminal 内容更新都会触发模糊层重算 → 用户感知的抽屉闪烁。
          // 移除 backdropFilter 与动态 boxShadow（消除合成层伪影）。
          boxShadow: 'none',
          pointerEvents: open ? 'auto' : 'none',
        }}
      >
        <div
          data-testid="terminal-session-drawer-header"
          style={{
            padding: `${Math.max(8, topInsetPx + 4)}px 12px 8px`,
            borderBottom: '1px solid var(--zterm-panel-border)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'stretch',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
              <span style={{ minWidth: 0, fontSize: '17px', fontWeight: 800, lineHeight: 1.2, letterSpacing: '-0.01em', color: 'var(--zterm-panel-text)' }}>
                会话
              </span>
              <div
                data-testid="terminal-session-drawer-count"
                style={{
                  fontSize: '12px',
                  fontWeight: 600,
                  lineHeight: 1.3,
                  color: 'var(--zterm-panel-muted)',
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                显示 {displayedSessionCount} / {totalSessionCount} 个会话
              </div>
            </div>
            <AmbientButton
              type="button"
              data-amb-flat="true"
              aria-label="关闭 session 抽屉"
              data-testid="terminal-session-drawer-close"
              ref={closeButtonRef}
              onClick={requestCloseDrawer}
              style={{
                width: `${DRAWER_TOUCH_TARGET_PX}px`,
                minWidth: `${DRAWER_TOUCH_TARGET_PX}px`,
                height: `${DRAWER_TOUCH_TARGET_PX}px`,
                minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                padding: 0,
                borderRadius: '10px',
                border: 'none',
                background: 'transparent',
                color: 'var(--zterm-panel-text)',
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              className="zterm-session-drawer-icon-button"
            >
              <DrawerCloseIcon size={20} />
            </AmbientButton>
          </div>
          <div
            data-testid="terminal-session-drawer-filter"
            role="group"
            aria-label="按 Collab 角色筛选会话；未识别会话单独标记"
            style={{
              display: 'flex',
              gap: '4px',
              minWidth: 0,
              padding: '4px',
              borderRadius: '11px',
              background: 'var(--zterm-panel-surface)',
              border: '1px solid var(--zterm-panel-border)',
            }}
          >
            {SESSION_DRAWER_FILTER_MODES.map((mode) => {
              const selected = (filterMode ?? 'all') === mode;
              const count = segmentCounts[mode];
              return (
                <AmbientButton
                  key={mode}
                  type="button"
                  data-amb-flat="true"
                  aria-pressed={selected}
                  aria-label={`${SESSION_DRAWER_FILTER_LABELS[mode]}，${count} 个会话`}
                  data-testid={`terminal-session-drawer-filter-${mode}`}
                  onClick={() => onFilterModeChange?.(mode)}
                  style={{
                    flex: '1 1 0',
                    minWidth: 0,
                    minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                    height: `${DRAWER_TOUCH_TARGET_PX}px`,
                    padding: '0 6px',
                    borderRadius: '8px',
                    border: selected
                      ? '1px solid var(--zterm-panel-accent-border)'
                      : '1px solid transparent',
                    background: selected ? 'var(--zterm-panel-active)' : 'transparent',
                    color: selected ? 'var(--zterm-panel-active-text)' : 'var(--zterm-panel-muted)',
                    fontSize: '12px',
                    fontWeight: selected ? 800 : 600,
                    display: 'inline-flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '2px',
                  }}
                >
                  <span
                    style={{
                      minWidth: 0,
                      maxWidth: '100%',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      lineHeight: 1.15,
                    }}
                  >
                    {SESSION_DRAWER_FILTER_LABELS[mode]}
                  </span>
                  <span
                    aria-hidden="true"
                    style={{
                      minWidth: 0,
                      color: selected ? 'var(--zterm-panel-accent)' : 'var(--zterm-panel-muted)',
                      fontSize: '10px',
                      fontWeight: 700,
                      lineHeight: 1,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {count}
                  </span>
                </AmbientButton>
              );
            })}
          </div>
        </div>

        {showHostRail ? (
          <div
            data-testid="terminal-session-drawer-host-rail"
            onTouchStart={(event) => event.stopPropagation()}
            onTouchMove={(event) => event.stopPropagation()}
            onTouchEnd={(event) => event.stopPropagation()}
            style={{
              display: 'flex',
              flexDirection: 'row',
              gap: '4px',
              padding: '4px 8px 8px',
              borderBottom: '1px solid var(--zterm-panel-border)',
              flexShrink: 0,
              overflowX: 'auto',
              overflowY: 'hidden',
              overscrollBehaviorX: 'contain',
              touchAction: 'pan-x',
              WebkitOverflowScrolling: 'touch',
              scrollbarWidth: 'none',
            }}
          >
            {hostGroups.map((group) => {
              const isActive = group.groupKey === effectiveHostKey;
              const tone = group.hostKey
                ? getServerIdentityTone({ daemonHostId: group.hostKey, connectionName: group.hostLabel })
                : {
                    accent: 'var(--zterm-settings-accent)',
                    accentSoft: 'var(--zterm-settings-accent-soft)',
                    lightCardBorder: 'var(--zterm-settings-border)',
                    tabActiveBackground: 'var(--zterm-settings-field)',
                    previewText: 'var(--zterm-settings-text)',
                  };
              const statusColor = group.connected === false
                ? 'var(--zterm-settings-danger)'
                : group.connected
                  ? 'var(--zterm-settings-success)'
                  : 'var(--zterm-panel-muted)';
              return (
                <AmbientButton
                  key={group.groupKey}
                  type="button"
                  data-amb-flat="true"
                  role="treeitem"
                  aria-level={1}
                  aria-selected={isActive}
                  data-tree-level="1"
                  data-testid={`terminal-session-drawer-host-${group.groupKey}`}
                  onClick={() => selectHost(group.groupKey)}
                  onContextMenu={(event) => {
                    if (!onHideHost || !group.hostKey) return;
                    event.preventDefault();
                    event.stopPropagation();
                    setHostActionTarget({ hostKey: group.hostKey, hostLabel: group.hostLabel });
                  }}
                  onTouchStart={(event) => {
                    if (!onHideHost || !group.hostKey) return;
                    const touch = event.touches[0];
                    if (!touch) return;
                    clearHostLongPressTimer();
                    hostLongPressOriginRef.current = { x: touch.clientX, y: touch.clientY };
                    const targetHostKey = group.hostKey;
                    const targetHostLabel = group.hostLabel;
                    hostLongPressTimerRef.current = window.setTimeout(() => {
                      hostLongPressTimerRef.current = null;
                      hostLongPressOriginRef.current = null;
                      setHostActionTarget({ hostKey: targetHostKey, hostLabel: targetHostLabel });
                    }, 500);
                  }}
                  onTouchMove={(event) => {
                    const origin = hostLongPressOriginRef.current;
                    const touch = event.touches[0];
                    if (!origin || !touch) return;
                    if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 10) {
                      clearHostLongPressTimer();
                    }
                  }}
                  onTouchEnd={() => clearHostLongPressTimer()}
                  onTouchCancel={() => clearHostLongPressTimer()}
                  style={{
                    width: 'auto',
                    minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                    flexShrink: 0,
                    padding: '0 10px',
                    border: isActive
                      ? '1px solid var(--zterm-panel-accent-border)'
                      : '1px solid transparent',
                    borderRadius: '10px',
                    background: isActive ? 'var(--zterm-panel-active)' : 'transparent',
                    color: isActive ? 'var(--zterm-panel-active-text)' : 'var(--zterm-panel-text)',
                    fontSize: '12px',
                    fontWeight: isActive ? 800 : 600,
                    textAlign: 'left',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                    <span
                      aria-hidden="true"
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '999px',
                        background: statusColor,
                        boxShadow: `0 0 0 2px ${tone.accentSoft}`,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ minWidth: 0, flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {group.hostLabel}
                    </span>
                    <span
                      style={{
                        flexShrink: 0,
                        padding: '1px 7px',
                        borderRadius: '999px',
                        background: 'var(--zterm-panel-surface)',
                        color: 'var(--zterm-panel-muted)',
                        fontSize: '11px',
                        fontWeight: 700,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {group.sessions.length}
                    </span>
                  </div>
                </AmbientButton>
              );
            })}
          </div>
        ) : null}

        {hostActionTarget && onHideHost ? (
          <div
            data-testid="terminal-session-drawer-host-action-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '6px 10px',
              borderBottom: '1px solid var(--zterm-panel-border)',
              background: 'var(--zterm-panel-surface)',
              flexShrink: 0,
            }}
          >
            <span style={{ fontSize: '12px', color: 'var(--zterm-panel-text)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              机器：{hostActionTarget.hostLabel}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
              <AmbientButton
                type="button"
                data-amb-flat="true"
                data-testid="terminal-session-drawer-hide-host"
                onClick={() => {
                  onHideHost(hostActionTarget.hostKey);
                  setHostActionTarget(null);
                }}
                style={{
                  minHeight: '32px',
                  padding: '0 10px',
                  borderRadius: '8px',
                  border: '1px solid var(--zterm-panel-border)',
                  background: 'var(--zterm-panel-bg)',
                  color: 'var(--zterm-panel-text)',
                  fontSize: '12px',
                  fontWeight: 700,
                }}
              >
                隐藏此机器
              </AmbientButton>
              <AmbientButton
                type="button"
                data-amb-flat="true"
                onClick={() => setHostActionTarget(null)}
                style={{
                  minHeight: '32px',
                  padding: '0 8px',
                  borderRadius: '8px',
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--zterm-panel-muted)',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              >
                取消
              </AmbientButton>
            </div>
          </div>
        ) : null}

        <div
          data-testid="terminal-session-drawer-tree"
          role="tree"
          onTouchStart={(event) => event.stopPropagation()}
          onTouchMove={(event) => event.stopPropagation()}
          onTouchEnd={(event) => event.stopPropagation()}
          style={{
            flex: '0 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            touchAction: 'pan-y',
            WebkitOverflowScrolling: 'touch',
            padding: '4px 8px 8px',
          }}
        >

          <div
            data-testid="terminal-session-drawer-list"
            style={{
              paddingTop: '6px',
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
            }}
          >
          {cwdGroups.map((folder) => {
            const folderProjection = DRAWER_FOLDER_ROW_PROJECTION_CHIPS.run(undefined, {
              activeFilterMode,
              folderCwd: folder.cwd,
              expandedFolderCwd,
              isCollapsedInMasterSet: collapsedMasterFolders.has(folder.cwd),
              isOthersExpandedInMasterSet: expandedOtherFoldersInMasterMode.has(folder.cwd),
              primaryItemCount: folder.items.length,
              otherItemCount: folder.otherItems.length,
              unclassifiedItemCount: folder.unclassifiedItems.length,
            });
            const { isFolderExpanded, othersExpanded } = folderProjection;
            const displayedItems = othersExpanded
              ? [...folder.items, ...folder.otherItems]
              : folder.items;
            return (
            <div
              key={folder.cwd}
              data-testid={`terminal-session-drawer-folder-${folder.cwd}`}
              role="group"
              style={{
                borderBottom: '1px solid color-mix(in srgb, var(--zterm-panel-border) 68%, transparent)',
                paddingBottom: '2px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
                <AmbientButton
                  type="button"
                  data-amb-flat="true"
                  role="treeitem"
                  aria-level={2}
                  data-tree-level="2"
                  data-testid={`terminal-session-drawer-folder-button-${folder.cwd}`}
                  title={folder.cwd}
                  aria-label={`${isFolderExpanded ? '折叠' : '展开'}目录 ${shortenFolderLabel(folder.cwd)}`}
                  onClick={(event) => {
                    if (suppressNextClickRef.current) {
                      event.preventDefault();
                      suppressNextClickRef.current = false;
                      return;
                    }
                    if (folderProjection.toggleMode === 'toggle-master-collapse-set') {
                      setCollapsedMasterFolders((current) => {
                        const next = new Set(current);
                        if (next.has(folder.cwd)) {
                          next.delete(folder.cwd);
                        } else {
                          next.add(folder.cwd);
                        }
                        return next;
                      });
                      return;
                    }
                    setExpandedFolderCwd((current) => current === folder.cwd ? null : folder.cwd);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setSlotMenu(null);
                    setFolderMenu({ cwd: folder.cwd, x: event.clientX, y: event.clientY });
                  }}
                  onPointerDown={() => {
                    folderPointerGestureRef.current = true;
                    clearLongPressTimer();
                    longPressTimerRef.current = window.setTimeout(() => {
                      longPressTimerRef.current = null;
                      suppressNextClickRef.current = true;
                      setSlotMenu(null);
                    }, 420);
                  }}
                  onPointerUp={() => {
                    folderPointerGestureRef.current = false;
                    clearLongPressTimer();
                  }}
                  onPointerCancel={() => {
                    folderPointerGestureRef.current = false;
                    clearLongPressTimer();
                  }}
                  onPointerMove={() => {
                    folderPointerGestureRef.current = false;
                    clearLongPressTimer();
                  }}
                  style={{
                    flex: '1 1 0',
                    minWidth: 0,
                    minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                    padding: '0 8px',
                    borderRadius: '10px',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--zterm-panel-text)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    textAlign: 'left',
                    fontSize: '13px',
                    fontWeight: 700,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      display: 'inline-flex',
                      color: 'var(--zterm-panel-muted)',
                      transform: isFolderExpanded ? 'rotate(90deg)' : 'none',
                      transition: 'transform 160ms cubic-bezier(0.2, 0, 0, 1)',
                    }}
                  >
                    <DrawerChevronIcon size={14} />
                  </span>
                  <span aria-hidden="true" style={{ display: 'inline-flex', color: 'var(--zterm-settings-accent)' }}>
                    <DrawerFolderIcon size={15} />
                  </span>
                  <span style={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {shortenFolderLabel(folder.cwd)}
                  </span>
                  <span
                    style={{
                      color: 'var(--zterm-panel-muted)',
                      fontSize: '11px',
                      fontVariantNumeric: 'tabular-nums',
                      flexShrink: 0,
                    }}
                  >
                    {folderProjection.totalFolderCount}
                  </span>
                </AmbientButton>
                {folderProjection.showExpandOthersButton ? (
                  <AmbientButton
                    type="button"
                    data-amb-flat="true"
                    aria-pressed={othersExpanded}
                    aria-label={`${othersExpanded ? '收起' : '展开'} ${shortenFolderLabel(folder.cwd)} 其余 ${folder.otherItems.length} 个窗口`}
                    data-testid={`terminal-session-drawer-folder-expand-others-${folder.cwd}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setCollapsedMasterFolders((current) => {
                        if (!current.has(folder.cwd)) {
                          return current;
                        }
                        const next = new Set(current);
                        next.delete(folder.cwd);
                        return next;
                      });
                      setExpandedOtherFoldersInMasterMode((current) => {
                        const next = new Set(current);
                        if (next.has(folder.cwd)) {
                          next.delete(folder.cwd);
                        } else {
                          next.add(folder.cwd);
                        }
                        return next;
                      });
                    }}
                    style={{
                      flexShrink: 0,
                      minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                      padding: '0 10px',
                      borderRadius: '10px',
                      border: othersExpanded
                        ? '1px solid var(--zterm-panel-accent-border)'
                        : '1px solid var(--zterm-panel-border)',
                      background: othersExpanded
                        ? 'var(--zterm-panel-active)'
                        : 'var(--zterm-panel-surface)',
                      color: othersExpanded
                        ? 'var(--zterm-panel-active-text)'
                        : 'var(--zterm-panel-muted)',
                      fontSize: '12px',
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {othersExpanded ? `收起 (${folder.otherItems.length})` : `+${folder.otherItems.length} 窗口`}
                  </AmbientButton>
                ) : null}
              </div>
              {isFolderExpanded ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', paddingTop: '2px' }}>
                  {folderProjection.showNoMasterBanner ? (
                    <div
                      data-testid={`terminal-session-drawer-folder-no-master-${folder.cwd}`}
                      style={{
                        margin: '2px 0',
                        padding: '8px 12px',
                        borderRadius: '10px',
                        border: '1px dashed var(--zterm-panel-border)',
                        background: 'var(--zterm-panel-surface)',
                        color: 'var(--zterm-panel-muted)',
                        fontSize: '12px',
                        lineHeight: 1.4,
                      }}
                    >
                      该项目无 master
                    </div>
                  ) : null}
                  {displayedItems.map(renderSessionRow)}
                  {folder.unclassifiedItems.length > 0 ? (
                    <>
                      <div
                        data-testid={`terminal-session-drawer-folder-unclassified-${folder.cwd}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '8px 8px 0',
                          color: 'var(--zterm-panel-muted)',
                          fontSize: '11px',
                          fontWeight: 700,
                        }}
                      >
                        未识别（无 Collab 身份）
                        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                          {folder.unclassifiedItems.length}
                        </span>
                      </div>
                      {folder.unclassifiedItems.map(renderSessionRow)}
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
            );
          })}
          {(() => {
            const emptyStateKind = DRAWER_EMPTY_STATE_PROJECTION_CHIPS.run(undefined, {
              groupCount: cwdGroups.length,
              activeFilterMode,
              hasKnownSessions,
              hostHiddenCount,
            });
            if (emptyStateKind === 'none-has-groups') {
              return null;
            }
            if (
              emptyStateKind === 'empty-filter-only-master'
              || emptyStateKind === 'empty-filter-worker-hidden'
            ) {
              return (
                <div
                  data-testid="terminal-session-drawer-empty-filter"
                  style={{
                    margin: '8px 2px',
                    padding: '14px',
                    borderRadius: '14px',
                    border: '1px dashed var(--zterm-panel-border)',
                    color: 'var(--zterm-panel-muted)',
                    fontSize: '12px',
                    lineHeight: 1.5,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: '8px',
                  }}
                >
                  <span>当前筛选没有匹配的 session。</span>
                  <span>
                    {emptyStateKind === 'empty-filter-only-master'
                      ? '未识别 Collab 身份的会话仍会单独标记；切换到“全部”可查看 worker 会话。'
                      : '切换到“全部”可查看被隐藏的 worker 会话。'}
                  </span>
                  <AmbientButton
                    type="button"
                    data-amb-flat="true"
                    data-testid="terminal-session-drawer-empty-filter-reset"
                    onClick={() => onFilterModeChange?.('all')}
                    style={{
                      minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                      padding: '0 14px',
                      borderRadius: '10px',
                      border: '1px solid var(--zterm-panel-accent-border)',
                      background: 'var(--zterm-panel-active)',
                      color: 'var(--zterm-panel-active-text)',
                      fontSize: '12px',
                      fontWeight: 800,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    显示全部
                  </AmbientButton>
                </div>
              );
            }
            if (emptyStateKind === 'empty-all-sessions-hidden') {
              return (
                <div
                  data-testid="terminal-session-drawer-empty-hidden"
                  style={{
                    margin: '8px 2px',
                    padding: '14px',
                    borderRadius: '14px',
                    border: '1px dashed var(--zterm-panel-border)',
                    color: 'var(--zterm-panel-muted)',
                    fontSize: '12px',
                    lineHeight: 1.5,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-start',
                    gap: '8px',
                  }}
                >
                  <span>所有 session 已隐藏。</span>
                  <AmbientButton
                    type="button"
                    data-amb-flat="true"
                    data-testid="terminal-session-drawer-empty-hidden-restore"
                    onClick={onRestoreAllHiddenSessions}
                    style={{
                      minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
                      padding: '0 14px',
                      borderRadius: '10px',
                      border: '1px solid var(--zterm-panel-accent-border)',
                      background: 'var(--zterm-panel-active)',
                      color: 'var(--zterm-panel-active-text)',
                      fontSize: '12px',
                      fontWeight: 800,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    恢复全部
                  </AmbientButton>
                </div>
              );
            }
            return (
              <div
                data-testid="terminal-session-drawer-empty-host"
                style={{
                  margin: '8px 2px',
                  padding: '14px',
                  borderRadius: '14px',
                  border: '1px dashed var(--zterm-panel-border)',
                  color: 'var(--zterm-panel-muted)',
                  fontSize: '12px',
                  lineHeight: 1.5,
                }}
              >
                当前机器没有活跃 session。点击底部 New Session 会在这台机器上创建一个空白 session。
              </div>
            );
          })()}
        </div>
        </div>
        <TerminalSessionDrawerHiddenTray
          hosts={hosts}
          hiddenSessionCount={hiddenSessionCount}
          hiddenSessionNames={hiddenSessionNames}
          hiddenHostKeys={hiddenHostKeys}
          resolveHiddenRestoreTestId={terminalSessionDrawerHiddenRestoreTestId}
          onRestoreHiddenSession={onRestoreHiddenSession}
          onRestoreAllHiddenSessions={onRestoreAllHiddenSessions}
          onRestoreHiddenHost={onRestoreHiddenHost}
          onRestoreAllHiddenHosts={onRestoreAllHiddenHosts}
        />
        {folderMenu ? (
          <TerminalSessionDrawerFolderMenu
            cwd={folderMenu.cwd}
            x={folderMenu.x}
            y={folderMenu.y}
            onClose={() => setFolderMenu(null)}
          />
        ) : null}
        {slotMenu ? (
          <TerminalSessionDrawerSlotMenu
            sessionId={slotMenu.sessionId}
            title={slotMenu.title}
            x={slotMenu.x}
            y={slotMenu.y}
            anchorTop={slotMenu.anchorTop}
            axis={sessionGroupLayoutAxis}
            onAssign={(sessionId, slot) => {
              onAssignSessionGroupSlot?.(sessionId, slot);
            }}
            onHide={(sessionId) => {
              onHideSession?.(sessionId);
            }}
            onCloseSession={slotMenu.closeDisabled ? undefined : (sessionId) => {
              activateCloseSession(sessionId);
            }}
            onClose={() => setSlotMenu(null)}
          />
        ) : null}

        {newSessionDraft ? (
          <TerminalSessionDrawerNewSessionDialog
            draft={newSessionDraft}
            setDraft={setNewSessionDraft}
            onCancel={() => setNewSessionDraft(null)}
            onConfirm={confirmNewSession}
          />
        ) : null}

        {!newSessionDraft ? (
          <AmbientButton
            data-testid="terminal-session-drawer-add"
            data-amb-flat="true"
            aria-label="新建 session"
            type="button"
            onTouchStartCapture={(event) => {
              onDebugAddEvent?.(`add:capstart:${describeEventTarget(event.target)}`);
            }}
            onTouchEndCapture={(event) => {
              onDebugAddEvent?.(`add:capend:${describeEventTarget(event.target)}`);
            }}
            onTouchStart={() => {
              onDebugAddEvent?.('add:touchstart');
            }}
            onTouchEnd={(event) => {
              onDebugAddEvent?.('add:touchend');
              event.preventDefault();
              event.stopPropagation();
              onDebugAddEvent?.('add:callback');
              openNewSessionDialog();
            }}
            onPointerDown={() => {
              onDebugAddEvent?.('add:pointerdown');
            }}
            onPointerUp={() => {
              onDebugAddEvent?.('add:pointerup');
            }}
            onClick={() => {
              onDebugAddEvent?.('add:click');
              openNewSessionDialog();
            }}
            style={{
              width: '100%',
              height: 'auto',
              minHeight: '56px',
              marginTop: 'auto',
              borderRadius: 0,
              padding: `8px 10px ${Math.max(12, Math.round(bottomInsetPx) + 12)}px`,
              borderTop: '1px solid var(--zterm-panel-border)',
              borderLeft: 'none',
              borderRight: 'none',
              borderBottom: 'none',
              background: 'var(--zterm-panel-bg)',
              color: 'var(--zterm-panel-text)',
              appearance: 'none',
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: '100%',
                minHeight: '40px',
                borderRadius: '7px',
                border: '1px solid var(--zterm-panel-border)',
                background: 'var(--zterm-panel-surface)',
                color: 'var(--zterm-panel-text)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                fontSize: '13px',
                fontWeight: 700,
                touchAction: 'manipulation',
              }}
            >
              <span
                style={{
                  width: '18px',
                  height: '18px',
                  borderRadius: '999px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'var(--zterm-panel-active)',
                  color: 'var(--zterm-panel-accent)',
                  fontSize: '15px',
                }}
              >
                +
              </span>
              <span>New Session</span>
            </div>
          </AmbientButton>
        ) : null}
      </aside>
    </>
  );
}
export const TerminalSessionDrawer = memo(
  TerminalSessionDrawerComponent,
  terminalSessionDrawerPropsEqual,
);

