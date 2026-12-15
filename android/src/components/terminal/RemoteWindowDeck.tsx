import { useContext, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { WorkspaceDeckHost } from './WorkspaceControls';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowDualStreamState } from '../../lib/remote-window-dual-stream-runtime';
import type { RemoteWindowStreamTargetManifest as Target } from '../../lib/types';
import { buildRemoteWindowAppTargetGroups, formatRemoteWindowAppName, getRemoteWindowAppGroupId } from './remote-window-overlay-helpers';
import { AmbientButton } from '../ambient';
import './RemoteWindowDeck.css';

// Catalog refreshes can change z-order and titles. Keep surviving IDs in their
// original slots and append newly discovered windows using the shared group.
export function useDeckWindows(
  state: RemoteWindowOverlayState,
  setState: Dispatch<SetStateAction<RemoteWindowOverlayState>>,
  focus: RemoteWindowDualStreamState,
  surface: RefObject<HTMLDivElement | null>,
  setFocusedWindowId: Dispatch<SetStateAction<string | null>>,
  workspaceAtlasTargets?: Target[],
) {
  const target = state.phase === 'targetLocked' ? state.target : null;
  const catalog = state.phase === 'targetLocked' ? state.targets : null;
  const previous = useRef<Target[]>([]);
  const windows = useMemo(() => {
    const id = target && getRemoteWindowAppGroupId(target);
    const group = id && catalog && buildRemoteWindowAppTargetGroups(catalog).find(item => item.groupId === id);
    if (!target || !group || group.targets.length < 2) return [];
    const remaining = new Map(group.targets.map(item => [item.streamTargetId, item]));
    if (!remaining.has(target.streamTargetId)) return [];
    const ordered: Target[] = [];
    for (const old of previous.current) {
      const current = remaining.get(old.streamTargetId);
      if (current) ordered.push(current);
      remaining.delete(old.streamTargetId);
    }
    return ordered.concat([...remaining.values()]);
  }, [catalog, target]);
  useLayoutEffect(() => { previous.current = windows; }, [windows]);
  useLayoutEffect(() => {
    if (state.phase !== 'targetLocked' || !state.streamId || focus.focusStreamId !== state.streamId) return;
    if (focus.phase === 'error' || (focus.phase === 'focus-committed' && !focus.activeTargetId)) {
      setFocusedWindowId(state.target.videoTarget.windowId);
      return;
    }
    if (focus.phase !== 'focus-committed') return;
    // A catalog refresh may already have removed the old window. The
    // confirmed target belongs to the stream, not the visible preview list.
    const next = (workspaceAtlasTargets ?? state.targets).find(item => item.streamTargetId === focus.activeTargetId);
    if (!next) return;
    setFocusedWindowId(next.videoTarget.windowId);
    if (next.streamTargetId === state.target.streamTargetId) return;
    setState(current => current.phase === 'targetLocked' && current.streamId === state.streamId
      ? { ...current, target: next } : current);
    if (windows.length > 1 && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      const index = windows.findIndex(item => item.streamTargetId === state.target.streamTargetId);
      const offset = (windows.indexOf(next) - index + windows.length) % windows.length;
      const transform = offset === 1 ? 'translateX(16px)' : offset === windows.length - 1 ? 'translateX(-16px)' : 'translateY(16px)';
      surface.current?.animate?.([{ transform, opacity: .6 }, { transform: 'none', opacity: 1 }], { duration: 170, easing: 'ease-out' });
    }
  }, [state, focus, windows, setState, surface, setFocusedWindowId, workspaceAtlasTargets]);
  return windows.length > 1 ? windows : undefined;
}

const edges = [
  { side: 'right', offset: 1 },
  { side: 'left', offset: -1 },
  { side: 'bottom', offset: 2 },
] as const;
const stop = (event: SyntheticEvent) => event.stopPropagation();

interface DeckProps {
  atlas?: boolean;
  active: Target;
  pending?: Target | null;
  siblings?: Target[];
  rtt?: number | null;
  received?: number | null;
  networkOpen: boolean;
  toggleNetwork: () => void;
  select: (target: Target) => void;
  thumbnails: { current: Map<string, HTMLCanvasElement | null> };
  bottom: number;
  concealed: boolean;
}

export function RemoteWindowDeck({ active, atlas, pending, siblings, rtt, received, networkOpen, toggleNetwork, select, thumbnails, bottom, concealed }: DeckProps) {
  const [open, setOpen] = useState(false);
  const host = useContext(WorkspaceDeckHost);
  const windows = siblings ?? [active];
  const index = windows.findIndex(item => item.streamTargetId === active.streamTargetId);
  const app = formatRemoteWindowAppName(active);
  const title = active.videoTarget.title?.trim();
  const choose = (target: Target) => {
    setOpen(false);
    if (pending !== undefined || target.streamTargetId !== active.streamTargetId) select(target);
  };
  const bar = (
    <div className="rw-deck-bar">
      {!atlas && pending === undefined && !host &&
        <span key={active.streamTargetId} className="rw-deck-name" title={title}>{app}{title && title !== app && ' · ' + title}</span>}
      {!atlas && pending !== undefined && (pending
        ? <AmbientButton variant="quickbar" type="button" aria-label="等待窗口确认，重试" onClick={() => choose(pending)}>
            等待确认 · 重试
          </AmbientButton>
        : <span role="status">窗口已变更，请重选</span>)}
      {!atlas && siblings && <AmbientButton variant="quickbar" type="button" data-testid="remote-window-deck-count" aria-expanded={open}
        onClick={() => { if (networkOpen) toggleNetwork(); setOpen(!open); }}>{index + 1}/{windows.length}</AmbientButton>}
      <AmbientButton variant="quickbar" type="button" className="rw-deck-network" data-testid="remote-window-deck-network" aria-expanded={networkOpen}
        onClick={() => { setOpen(false); toggleNetwork(); }}>
        <span className="rw-deck-rtt">RTT {rtt != null && Number.isFinite(rtt) ? Math.round(rtt) + ' ms' : '--'}</span>
        <span>↓ {received != null && Number.isFinite(received) ? (received / 1e6).toFixed(2) + ' Mbps' : '--'}</span>
      </AmbientButton>
    </div>
  );
  if (atlas) return host ? createPortal(bar, host) : null;
  return (
    <div className="rw-deck" data-no-drag="true" aria-hidden={concealed}
      onPointerDown={stop} onPointerMove={stop} onPointerUp={stop} onPointerCancel={stop}
      onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop} onClick={stop} onDoubleClick={stop}
      onWheel={stop} onKeyDown={event => { stop(event); if (event.key === 'Escape') setOpen(false); }} onKeyUp={stop}>
      {host ? createPortal(bar, host) : bar}
      {open && siblings && <div className="rw-deck-list">
        {windows.map((item, i) => <AmbientButton variant="quickbar" type="button" key={item.streamTargetId}
          data-testid={'remote-window-deck-choice-' + item.streamTargetId} aria-pressed={index === i}
          onClick={() => choose(item)}>{i + 1} · {item.videoTarget.title || app}</AmbientButton>)}
      </div>}
      {edges.slice(0, windows.length - 1).map(({ side, offset }) => {
        const i = (index + offset + windows.length) % windows.length;
        const item = windows[i];
        const windowId = item.videoTarget.windowId;
        return <AmbientButton variant="quickbar" type="button" className={'rw-deck-edge rw-deck-' + side}
          style={side === 'bottom' ? { marginBottom: bottom } : undefined}
          key={side + item.streamTargetId} data-testid={'remote-window-deck-' + side}
          title={item.videoTarget.title} onClick={() => choose(item)}>
          <canvas aria-hidden width={128} height={88} ref={node => {
            if (node) thumbnails.current.set(windowId, node);
            else thumbnails.current.delete(windowId);
          }} />
          <span>{i + 1} · {item.videoTarget.title || app}</span>
        </AmbientButton>;
      })}
    </div>
  );
}
