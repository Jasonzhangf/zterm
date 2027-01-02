export interface WorkspacePanelLike<TTab> {
  readonly activeTabId: string;
  readonly tabs: readonly TTab[];
}

export interface ResolvePanelTabOptions {
  readonly fallbackToFirst?: boolean;
}

export function resolvePanelActiveTab<TTab extends { readonly id: string }>(
  pane: WorkspacePanelLike<TTab> | null | undefined,
  options?: ResolvePanelTabOptions,
): TTab | null {
  if (!pane) {
    return null;
  }
  const exact = pane.tabs.find((tab) => tab.id === pane.activeTabId);
  if (exact) {
    return exact;
  }
  return options?.fallbackToFirst === false ? null : (pane.tabs[0] ?? null);
}

export function resolvePanelContent<
  TTab extends { readonly id: string; readonly content?: TContent },
  TContent = TTab extends { readonly content?: infer C } ? C : unknown,
>(
  pane: WorkspacePanelLike<TTab> | null | undefined,
  options?: ResolvePanelTabOptions,
): TContent | undefined {
  return resolvePanelActiveTab(pane, options)?.content;
}

export function resolvePanelSessionId<
  TTab extends { readonly id: string; readonly sessionId?: string | null },
>(
  pane: WorkspacePanelLike<TTab> | null | undefined,
  options?: ResolvePanelTabOptions,
): string | null {
  const sessionId = resolvePanelActiveTab(pane, options)?.sessionId;
  return sessionId || null;
}

export function isPanelEmpty<
  TTab extends { readonly id: string; readonly kind?: string; readonly content?: { readonly kind?: string } },
>(pane: WorkspacePanelLike<TTab> | null | undefined): boolean {
  if (!pane || pane.tabs.length === 0) {
    return true;
  }
  const activeTab = resolvePanelActiveTab(pane, { fallbackToFirst: true });
  if (!activeTab) {
    return true;
  }
  return activeTab.kind === 'empty' || activeTab.content?.kind === 'empty';
}

export function bindPanelContent<
  TTab extends { readonly id: string },
  TPane extends WorkspacePanelLike<TTab>,
>(pane: TPane, nextTab: TTab): TPane {
  return {
    ...pane,
    activeTabId: nextTab.id,
    tabs: [nextTab],
  };
}
