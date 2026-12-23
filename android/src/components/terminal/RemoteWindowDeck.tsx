// @policy-table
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
return (!target || !group || group.targets.length < 2) ? (() => { return []; })() : (() => {
const remaining = new Map(group.targets.map(item => [item.streamTargetId, item]));
return (!remaining.has(target.streamTargetId)) ? (() => { return []; })() : (() => {
const ordered: Target[] = [];
for (const old of previous.current) {
      const current = remaining.get(old.streamTargetId);
      ((current) ? (() => { ordered.push(current); })() : undefined);
      remaining.delete(old.streamTargetId);
    }
return ordered.concat([...remaining.values()]);
})();
})();
}, [catalog, target]);
  useLayoutEffect(() => { previous.current = windows; }, [windows]);
  useLayoutEffect(() => {
return (state.phase !== 'targetLocked' || !state.streamId || focus.focusStreamId !== state.streamId) ? (() => { return; })() : (focus.phase === 'error' || (focus.phase === 'focus-committed' && !focus.activeTargetId)) ? (() => {
      setFocusedWindowId(state.target.videoTarget.windowId);
      return;
    })() : (focus.phase !== 'focus-committed') ? (() => { return; })() : (() => {
const next = (workspaceAtlasTargets ?? state.targets).find(item => item.streamTargetId === focus.activeTargetId);
return (!next) ? (() => { return; })() : (() => {
setFocusedWindowId(next.videoTarget.windowId);
return (next.streamTargetId === state.target.streamTargetId) ? (() => { return; })() : (() => {
setState(current => current.phase === 'targetLocked' && current.streamId === state.streamId
      ? { ...current, target: next } : current);
((windows.length > 1 && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ? (() => {
      const index = windows.findIndex(item => item.streamTargetId === state.target.streamTargetId);
      const offset = (windows.indexOf(next) - index + windows.length) % windows.length;
      const transform = offset === 1 ? 'translateX(16px)' : offset === windows.length - 1 ? 'translateX(-16px)' : 'translateY(16px)';
      surface.current?.animate?.([{ transform, opacity: .6 }, { transform: 'none', opacity: 1 }], { duration: 170, easing: 'ease-out' });
    })() : undefined);
})();
})();
})();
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
  select: (target: Target) => void;
  thumbnails: { current: Map<string, HTMLCanvasElement | null> };
  bottom: number;
  concealed: boolean;
}

export function RemoteWindowDeck({ active, atlas, pending, siblings, select, thumbnails, bottom, concealed }: DeckProps) {
const [open, setOpen] = useState(false);
const host = useContext(WorkspaceDeckHost);
return (atlas) ? (() => { return null; })() : (() => {
const windows = siblings ?? [active];
const index = windows.findIndex(item => item.streamTargetId === active.streamTargetId);
const app = formatRemoteWindowAppName(active);
const title = active.videoTarget.title?.trim();
const choose = (target: Target) => {
    setOpen(false);
    ((pending !== undefined || target.streamTargetId !== active.streamTargetId) ? (() => { select(target); })() : undefined);
  };
const showName = pending === undefined && !host;
const showBar = showName || pending !== undefined || Boolean(siblings);
const bar = showBar ? (
    <div className="rw-deck-bar">
      {showName &&
        <span key={active.streamTargetId} className="rw-deck-name" title={title}>{app}{title && title !== app && ' · ' + title}</span>}
      {pending !== undefined && (pending
        ? <AmbientButton variant="quickbar" type="button" aria-label="等待窗口确认，重试" onClick={() => choose(pending)}>
            等待确认 · 重试
          </AmbientButton>
        : <span role="status">窗口已变更，请重选</span>)}
      {siblings && <AmbientButton variant="quickbar" type="button" data-testid="remote-window-deck-count" aria-expanded={open}
        onClick={() => setOpen(!open)}>{index + 1}/{windows.length}</AmbientButton>}
    </div>
  ) : null;
return (
    <div className="rw-deck" data-no-drag="true" aria-hidden={concealed}
      onPointerDown={stop} onPointerMove={stop} onPointerUp={stop} onPointerCancel={stop}
      onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop} onClick={stop} onDoubleClick={stop}
      onWheel={stop} onKeyDown={event => { stop(event); ((event.key === 'Escape') ? (() => { setOpen(false); })() : undefined); }} onKeyUp={stop}>
      {bar && (host ? createPortal(bar, host) : bar)}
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
            ((node) ? (() => { thumbnails.current.set(windowId, node); })() : (() => { thumbnails.current.delete(windowId); })());
          }} />
          <span>{i + 1} · {item.videoTarget.title || app}</span>
        </AmbientButton>;
      })}
    </div>
  );
})();
}
