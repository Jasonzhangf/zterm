import { useEffect, useRef } from 'react';
import { AmbientButton } from '../ambient';
import type {
  TerminalSessionDrawerItem,
  TerminalSessionGroupLayoutAxis,
} from '../../lib/plugin-session-drawer/session-drawer-contract';
import {
  DRAWER_TOUCH_TARGET_PX,
  describeAgentState,
  describeCollabRole,
  resolveSessionGroupSlotTone,
} from './terminal-session-drawer-helpers';
import { DrawerMoreIcon } from './TerminalSessionDrawerIcons';

type DrawerToneStyle = { color: string; background: string; border: string };

const DRAWER_TONE_STYLES: Record<string, DrawerToneStyle> = {
  success: {
    color: 'var(--zterm-settings-success)',
    background: 'var(--zterm-settings-success-soft)',
    border: 'var(--zterm-settings-success)',
  },
  warning: {
    color: 'var(--zterm-settings-warning)',
    background: 'var(--zterm-settings-warning-soft)',
    border: 'var(--zterm-settings-warning)',
  },
  accent: {
    color: 'var(--zterm-panel-accent)',
    background: 'var(--zterm-panel-accent-soft)',
    border: 'var(--zterm-panel-accent-border)',
  },
  danger: {
    color: 'var(--zterm-panel-danger)',
    background: 'var(--zterm-panel-danger-soft)',
    border: 'var(--zterm-panel-danger-border)',
  },
  neutral: {
    color: 'var(--zterm-panel-muted)',
    background: 'var(--zterm-panel-surface)',
    border: 'var(--zterm-panel-border)',
  },
  unclassified: {
    color: 'var(--zterm-panel-muted)',
    background: 'transparent',
    border: 'var(--zterm-panel-border)',
  },
};

function drawerToneStyle(tone: string): DrawerToneStyle {
  return DRAWER_TONE_STYLES[tone] ?? DRAWER_TONE_STYLES.neutral;
}

export interface TerminalSessionDrawerSessionRowProps {
  session: TerminalSessionDrawerItem;
  sessionGroupLayoutAxis: TerminalSessionGroupLayoutAxis;
  rowMinHeightPx: number;
  titleFontSizePx: number;
  subtitleFontSizePx: number;
  onSelectSession: (sessionId: string) => void;
  onOpenSlotMenu: (session: TerminalSessionDrawerItem, x: number, y: number, anchorTop?: number) => void;
  onDismissFolderMenu: () => void;
}

export function TerminalSessionDrawerSessionRow({
  session,
  sessionGroupLayoutAxis,
  rowMinHeightPx,
  titleFontSizePx,
  subtitleFontSizePx,
  onSelectSession,
  onOpenSlotMenu,
  onDismissFolderMenu,
}: TerminalSessionDrawerSessionRowProps) {
  const longPressTimerRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const selectionPressRef = useRef<{ sessionId: string; x: number; y: number } | null>(null);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => clearLongPressTimer, []);

  const slotTone = resolveSessionGroupSlotTone(session.sessionGroupSlot, sessionGroupLayoutAxis);
  const role = describeCollabRole(session.collab?.role);
  const roleTone = drawerToneStyle(role.tone);
  const agent = describeAgentState(session.collab?.agentState);
  const agentTone = agent ? drawerToneStyle(agent.tone) : null;

  return (
    <div
      role="treeitem"
      aria-level={3}
      data-tree-level="3"
      data-active={session.active ? 'true' : 'false'}
      data-testid={`terminal-session-drawer-row-${session.id}`}
      data-terminal-backend={session.terminalBackend ?? 'tmux'}
      onContextMenu={(event) => {
        event.preventDefault();
        onDismissFolderMenu();
        suppressNextClickRef.current = true;
        onOpenSlotMenu(session, event.clientX, event.clientY);
      }}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        if (!touch) {
          return;
        }
        clearLongPressTimer();
        longPressTimerRef.current = window.setTimeout(() => {
          longPressTimerRef.current = null;
          onDismissFolderMenu();
          suppressNextClickRef.current = true;
          onOpenSlotMenu(session, touch.clientX, touch.clientY);
        }, 420);
      }}
      onTouchMove={clearLongPressTimer}
      onTouchEnd={clearLongPressTimer}
      onTouchCancel={clearLongPressTimer}
      style={{
        minHeight: `${rowMinHeightPx}px`,
        width: '100%',
        padding: 0,
        margin: '1px 0',
        borderRadius: '10px',
        border: slotTone ? `1px solid ${slotTone.border}` : '1px solid transparent',
        background: slotTone
          ? slotTone.background
          : session.active
            ? 'var(--zterm-panel-active)'
            : 'transparent',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) auto',
        alignItems: 'stretch',
        columnGap: '2px',
        color: 'var(--zterm-panel-text)',
        opacity: 1,
        overflow: 'visible',
        position: 'relative',
        boxShadow: session.active && !slotTone
          ? 'inset 3px 0 0 var(--zterm-panel-accent)'
          : 'none',
      }}
    >
      <AmbientButton
        type="button"
        data-amb-flat="true"
        data-testid={`terminal-session-drawer-select-${session.id}`}
        onMouseDown={(event) => {
          selectionPressRef.current = {
            sessionId: session.id,
            x: event.clientX,
            y: event.clientY,
          };
        }}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          if (!touch) {
            selectionPressRef.current = null;
            return;
          }
          selectionPressRef.current = {
            sessionId: session.id,
            x: touch.clientX,
            y: touch.clientY,
          };
        }}
        onTouchMove={(event) => {
          const press = selectionPressRef.current;
          const touch = event.touches[0];
          if (
            !press
            || press.sessionId !== session.id
            || !touch
            || Math.hypot(touch.clientX - press.x, touch.clientY - press.y) > 8
          ) {
            selectionPressRef.current = null;
          }
        }}
        onTouchCancel={() => {
          if (selectionPressRef.current?.sessionId === session.id) {
            selectionPressRef.current = null;
          }
        }}
        onClick={(event) => {
          event.stopPropagation();
          const pointerClick = event.detail > 0;
          const pressStartedOnThisRow = selectionPressRef.current?.sessionId === session.id;
          selectionPressRef.current = null;
          if (pointerClick && !pressStartedOnThisRow) {
            event.preventDefault();
            return;
          }
          if (suppressNextClickRef.current) {
            event.preventDefault();
            suppressNextClickRef.current = false;
            return;
          }
          onSelectSession(session.id);
        }}
        style={{
          height: '100%',
          minHeight: `${rowMinHeightPx}px`,
          minWidth: 0,
          border: 'none',
          background: 'transparent',
          color: 'inherit',
          textAlign: 'left',
          padding: '9px 4px 9px 14px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'stretch',
          gap: '3px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <span
            title={session.title}
            style={{
              flex: '1 1 auto',
              minWidth: 0,
              fontSize: `${titleFontSizePx}px`,
              fontWeight: 700,
              lineHeight: 1.25,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {session.title}
          </span>
          {slotTone ? (
            <span
              data-testid={`terminal-session-drawer-slot-${session.id}`}
              title={`布局位置：${slotTone.label}`}
              style={{
                flexShrink: 0,
                padding: '1px 7px',
                borderRadius: '999px',
                background: slotTone.background,
                color: slotTone.color,
                textAlign: 'center',
                fontSize: '12px',
                fontWeight: 800,
                border: `1px solid ${slotTone.border}`,
                whiteSpace: 'nowrap',
              }}
            >
              {slotTone.label}
            </span>
          ) : null}
        </div>
        <div
          title={session.subtitle}
          style={{
            minWidth: 0,
            fontSize: `${subtitleFontSizePx}px`,
            lineHeight: 1.25,
            color: 'var(--zterm-panel-muted)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {session.subtitle}
        </div>
        <div
          data-testid={`terminal-session-drawer-row-chip-${session.id}`}
          style={{
            display: 'flex',
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'flex-start',
            gap: '8px',
            minWidth: 0,
            padding: '2px 0 0',
            borderRadius: 0,
            border: 'none',
            background: 'transparent',
          }}
        >
          <span
            data-testid={`terminal-session-drawer-collab-${session.id}`}
            title={session.collab?.displayName
              ? `${role.label} · ${session.collab.displayName}`
              : `角色：${role.label}`}
            aria-label={`角色：${role.label}`}
            style={{
              flexShrink: 0,
              padding: '1px 8px',
              borderRadius: '999px',
              border: `1px ${role.tone === 'unclassified' ? 'dashed' : 'solid'} ${roleTone.border}`,
              background: roleTone.background,
              color: roleTone.color,
              fontSize: '12px',
              fontWeight: 800,
              lineHeight: 1.5,
              whiteSpace: 'nowrap',
            }}
          >
            {role.label}
          </span>
          {agent && agentTone ? (
            <span
              data-testid={`terminal-session-drawer-agent-${session.id}`}
              title={`Agent 状态：${agent.label}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                flexShrink: 0,
                fontSize: '12px',
                fontWeight: 600,
                color: agentTone.color,
                whiteSpace: 'nowrap',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: '7px',
                  height: '7px',
                  borderRadius: '999px',
                  background: agentTone.color,
                  flexShrink: 0,
                }}
              />
              {agent.label}
            </span>
          ) : null}
          {session.paneLabel ? (
            <span
              title={`Pane ${session.paneLabel}`}
              style={{
                flexShrink: 0,
                padding: '1px 7px',
                borderRadius: '999px',
                border: '1px solid var(--zterm-panel-accent-border)',
                background: 'var(--zterm-panel-accent-soft)',
                color: 'var(--zterm-panel-accent)',
                textAlign: 'center',
                fontSize: '12px',
                fontWeight: 800,
                whiteSpace: 'nowrap',
              }}
            >
              {session.paneLabel}
            </span>
          ) : null}
        </div>
      </AmbientButton>
      <AmbientButton
        type="button"
        data-amb-flat="true"
        aria-label={`更多操作 ${session.title}`}
        data-testid={`terminal-session-drawer-more-${session.id}`}
        onTouchStart={(event) => {
          event.stopPropagation();
          clearLongPressTimer();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          onOpenSlotMenu(session, rect.left, rect.bottom, rect.top);
        }}
        style={{
          alignSelf: 'center',
          justifySelf: 'end',
          width: `${DRAWER_TOUCH_TARGET_PX}px`,
          minWidth: `${DRAWER_TOUCH_TARGET_PX}px`,
          height: `${DRAWER_TOUCH_TARGET_PX}px`,
          minHeight: `${DRAWER_TOUCH_TARGET_PX}px`,
          margin: '0 4px',
          padding: 0,
          borderRadius: '10px',
          border: 'none',
          background: 'transparent',
          color: 'var(--zterm-panel-muted)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
        className="zterm-session-drawer-icon-button"
      >
        <DrawerMoreIcon />
      </AmbientButton>
    </div>
  );
}
