// @policy-table
import { decideWorkspaceFact } from '@zterm/shared/workspace/workspace-policy-wasm';
import { useCallback, useEffect, useRef, useState } from 'react';
import { generateWorkspaceId } from '@zterm/shared';
import {
  createEmptyWorkspaceBook, readPersistedWorkspace, readPersistedWorkspaceBook, persistWorkspaceBook, workspaceStreamMetadata,
} from '../lib/workspace-persistence';
import { releaseRecycledWindow, sameApplication } from '../pages/workspace-stream-target';
import { reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import { APP_PAGE_STATE_STORAGE_TABLE } from '../lib/page-state';
import { readLastStreamSession } from '../pages/connections-page-helpers';
import type { AndroidWorkspacePane, AndroidWorkspaceState, WorkspaceBook, WorkspaceBookPage, WorkspaceContent } from '../lib/types';

function createInitialBook(sessionIds: string[], activeSessionId: string | null): WorkspaceBook {
  const saved = readPersistedWorkspaceBook();
  return saved ? saved : (() => {
    const book = createEmptyWorkspaceBook();
    const page = book.pages[0]!;
    const last = readLastStreamSession();
    const route = APP_PAGE_STATE_STORAGE_TABLE.activePage.read();
    const legacy = readPersistedWorkspace(sessionIds, activeSessionId);
    const hasTerminal = legacy.panes.some(pane => pane.tabs.some(tab => tab.sessionId));
    hasTerminal ? (page.layout = legacy) : undefined;
    last?.hostId && last.streamTargetId ? (() => {
      const id = 'last-stream';
      const pane = { id: 'last-stream-pane', size: 1, activeTabId: id, tabs: [{
        id, sessionId: id, content: { kind: 'stream' as const, connectionRef: last.hostId, targetRef: last.streamTargetId,
          ...workspaceStreamMetadata(last) },
      }] };
      const stream = { id: 'workspace-stream', title: last.title, layout: { panes: [pane], activePaneId: pane.id } };
      hasTerminal ? book.pages.push(stream) : (book.pages = [stream]);
      !hasTerminal || route?.kind !== 'terminal' ? (book.activeWorkspaceId = stream.id) : undefined;
    })() : undefined;
    return book;
  })();
}

export interface WorkspaceBookController {
  book: WorkspaceBook;
  activePage: WorkspaceBookPage;
  createWorkspace: (draft?: Pick<WorkspaceBookPage, 'id' | 'layout'>) => string;
  selectWorkspace: (id: string) => void;
  closeWorkspace: (id: string) => void;
  closeTui: (sessionId: string) => void;
  setLayout: (id: string, layout: AndroidWorkspaceState) => void;
  restoreWorkspace: (id: string, layout: AndroidWorkspaceState) => void;
  setAutoRestore: (enabled: boolean) => void;
  attachContent: (workspaceId: string, paneId: string, sessionId: string, content: WorkspaceContent) => void;
  confirmTarget: (workspaceId: string, paneId: string, tabId: string, targetId: string, title?: string,
    appBundleId?: string, ownerName?: string) => void;
}

export type WorkspaceStreamSelection = Exclude<WorkspaceContent, { kind: 'tui' }>;

function appendWorkspace(book: WorkspaceBook, id: string, layout: AndroidWorkspaceState): WorkspaceBook {
  const titles = new Set(book.pages.map(page => page.title));
  let number = 1;
  while (titles.has(`工作区 ${number}`)) number++;
  return { ...book, activeWorkspaceId: id, pages: [...book.pages, { id, title: `工作区 ${number}`, layout }] };
}

type StreamSlot = { page: WorkspaceBookPage; pane: AndroidWorkspacePane; content: WorkspaceStreamSelection };
type StreamTarget = Omit<WorkspaceStreamSelection, 'kind' | 'connectionRef'>;


function updateStreamSlot(book: WorkspaceBook, { page, pane, content }: StreamSlot,
  target: StreamTarget, activePaneId: string): WorkspaceBook {
  const sameWindow = content.targetRef === target.targetRef && sameApplication(content, target) !== false;
  const next = { kind: content.kind, connectionRef: content.connectionRef, targetRef: target.targetRef,
    ...(sameWindow ? workspaceStreamMetadata(content) : {}), ...workspaceStreamMetadata(target) };
  return sameWindow && next.title === content.title && next.appBundleId === content.appBundleId
    && next.ownerName === content.ownerName && book.activeWorkspaceId === page.id && page.layout.activePaneId === activePaneId
    ? book
    : (() => {
      const layout = reconcileWorkspaceSplitTree({ ...page.layout, activePaneId,
        panes: releaseRecycledWindow(page.layout, next).panes.map(item => item.id !== pane.id ? item : {
          ...pane, tabs: pane.tabs.map(tab => tab.id === pane.activeTabId ? { ...tab, content: next } : tab),
        }) });
      return { ...book, activeWorkspaceId: page.id, pages: book.pages.map(item => item === page ? { ...page, layout } : item) };
    })();
}

// @table:decisions object=WorkspaceStreamSelection module=workspace_book
const REOPEN = [
  { fact: 'exactWindow', action: 'focus' },
  { fact: 'uniqueAppWindow', action: 'rebind' },
  { fact: 'otherwise', action: 'append' },
] as const;

function openSelectedStream(book: WorkspaceBook, selected: WorkspaceStreamSelection) {
  // Prefer the active page for duplicate layouts, but an exact window on any page wins.
  const pages = [...book.pages].sort((a, b) => Number(b.id === book.activeWorkspaceId) - Number(a.id === book.activeWorkspaceId));
  let exact: StreamSlot | undefined;
  const appWindows = new Map<string, StreamSlot>();
  for (const page of pages) {
    for (const pane of page.layout.panes) {
      const rawContent = pane.tabs.find(tab => tab.id === pane.activeTabId)?.content;
      const content: WorkspaceStreamSelection | null =
        rawContent && rawContent.kind !== 'tui' && rawContent.connectionRef === selected.connectionRef
          ? rawContent
          : null;
      content ? (() => {
        const sameApp = sameApplication(content, selected);
        content.targetRef === selected.targetRef && sameApp !== false
          ? (exact ??= { page, pane, content })
          : undefined;
        sameApp && !appWindows.has(content.targetRef)
          ? appWindows.set(content.targetRef, { page, pane, content })
          : undefined;
      })() : undefined;
    }
  }
  const facts = { exactWindow: !!exact, uniqueAppWindow: appWindows.size === 1, otherwise: true };
  const { action } = decideWorkspaceFact(REOPEN, facts);
  return action !== 'append'
    ? (() => {
      const slot = action === 'focus' ? exact! : appWindows.values().next().value!;
      return updateStreamSlot(book, slot, selected, slot.pane.id);
    })()
    : (() => {
      const id = generateWorkspaceId('workspace');
      const pane = `pane-${id}`;
      const tab = generateWorkspaceId('stream');
      return appendWorkspace(book, id, { activePaneId: pane, panes: [
        { id: pane, size: 1, activeTabId: tab, tabs: [{ id: tab, sessionId: tab, content: selected }] },
      ] });
    })();
}

function persistAndTrackBook(next: WorkspaceBook, bookRef: { current: WorkspaceBook }): WorkspaceBook {
  bookRef.current = next;
  persistWorkspaceBook(next);
  return next;
}

export function useWorkspaceBook(sessionIds: string[] = [], activeSessionId: string | null = null, selected?: WorkspaceStreamSelection): WorkspaceBookController {
  const [book, writeBook] = useState(() => {
    const current = createInitialBook(sessionIds, activeSessionId);
    return selected ? openSelectedStream(current, selected) : current;
  });
  const bookRef = useRef(book);
  bookRef.current = book;
  const setBook = useCallback((updater: WorkspaceBook | ((current: WorkspaceBook) => WorkspaceBook)) => {
    writeBook((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater;
      return next !== current ? persistAndTrackBook(next, bookRef) : next;
    });
  }, []);
  useEffect(() => { persistWorkspaceBook(book); }, [book]);
  useEffect(() => {
    const flushBook = () => { persistWorkspaceBook(bookRef.current); };
    const onVisibilityChange = () => {
      (document.visibilityState === 'hidden') ? flushBook() : undefined;
    };
    window.addEventListener('beforeunload', flushBook);
    window.addEventListener('pagehide', flushBook);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushBook);
      window.removeEventListener('pagehide', flushBook);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  const createWorkspace = useCallback((draft?: Pick<WorkspaceBookPage, 'id' | 'layout'>) => {
    const id = draft?.id ?? generateWorkspaceId('workspace');
    setBook((current) => {
      const layout: AndroidWorkspaceState = draft?.layout ?? { panes: [{ id: `pane-${id}`, size: 1, tabs: [], activeTabId: '' }], activePaneId: `pane-${id}` };
      return appendWorkspace(current, id, layout);
    });
    return id;
  }, []);
  const selectWorkspace = useCallback((id: string) => setBook((current) => current.pages.some((page) => page.id === id) ? { ...current, activeWorkspaceId: id } : current), []);
  const closeWorkspace = useCallback((id: string) => setBook((current) => {
    const exists = current.pages.some((page) => page.id === id);
    return !exists
      ? current
      : current.pages.length <= 1
        ? { ...createEmptyWorkspaceBook(), autoRestore: current.autoRestore }
        : (() => {
          const pages = current.pages.filter((page) => page.id !== id);
          return { ...current, pages, activeWorkspaceId: current.activeWorkspaceId === id ? pages[0]!.id : current.activeWorkspaceId };
        })();
  }), []);
  const closeTui = useCallback((sessionId: string) => setBook(current => ({
    ...current,
    pages: current.pages.map(page => {
      const panes = page.layout.panes.map(pane => {
        const tabs = pane.tabs.filter(tab => tab.sessionId !== sessionId || (tab.content && tab.content.kind !== 'tui'));
        return tabs.length === pane.tabs.length
          ? pane
          : (() => {
            const activeTabId = tabs.find(tab => tab.id === pane.activeTabId)?.id ?? tabs[0]?.id ?? '';
            return { ...pane, tabs, activeTabId };
          })();
      });
      return panes.every((pane, index) => pane === page.layout.panes[index])
        ? page
        : { ...page, layout: reconcileWorkspaceSplitTree({ ...page.layout, panes }) };
    }),
  })), []);
  const setLayout = useCallback((id: string, layout: AndroidWorkspaceState) => setBook((current) => ({ ...current, pages: current.pages.map((page) => page.id === id ? { ...page, layout } : page) })), []);
  const restoreWorkspace = useCallback((id: string, layout: AndroidWorkspaceState) => setBook((current) => {
    const normalized = reconcileWorkspaceSplitTree(layout);
    return current.pages.some((page) => page.id === id)
      ? {
        ...current,
        activeWorkspaceId: id,
        pages: current.pages.map((page) => (page.id === id ? { ...page, layout: normalized } : page)),
      }
      : appendWorkspace(current, id, normalized);
  }), []);
  const setAutoRestore = useCallback((enabled: boolean) => setBook((current) => ({ ...current, autoRestore: enabled })), []);
  const attachContent = useCallback((workspaceId: string, paneId: string, sessionId: string, content: WorkspaceContent) => setBook(current => {
    const page = current.pages.find(item => item.id === workspaceId);
    return !page?.layout.panes.some(pane => pane.id === paneId) ? current : (() => {
      const id = content.kind === 'tui' ? `tab-${sessionId}` : generateWorkspaceId('stream');
      const tab = { id, sessionId: content.kind === 'tui' ? sessionId : id, content };
      const layout = reconcileWorkspaceSplitTree({
        ...page.layout, activePaneId: paneId,
        panes: page.layout.panes.map(pane => pane.id !== paneId ? pane : {
          ...pane, activeTabId: id, tabs: [tab],
        }),
      });
      return { ...current, pages: current.pages.map(item => item === page ? { ...page, layout } : item) };
    })();
  }), []);
  const confirmTarget = useCallback<WorkspaceBookController['confirmTarget']>((
    workspaceId, paneId, tabId, targetId, title, appBundleId, ownerName,
  ) => setBook(current => {
    const page = current.pages.find(item => item.id === workspaceId);
    const pane = page?.layout.panes.find(item => item.id === paneId && item.activeTabId === tabId);
    const tab = pane?.tabs.find(item => item.id === tabId);
    return current.activeWorkspaceId !== workspaceId || !page || !pane || !tab?.content || tab.content.kind === 'tui'
      ? current
      : updateStreamSlot(current, { page, pane, content: tab.content }, {
        targetRef: targetId, title, appBundleId, ownerName,
      }, page.layout.activePaneId);
  }), []);
  const activePage = book.pages.find((page) => page.id === book.activeWorkspaceId) ?? book.pages[0]!;
  return { book, activePage, createWorkspace, selectWorkspace, closeWorkspace, closeTui, setLayout, restoreWorkspace, setAutoRestore, attachContent, confirmTarget };
}
