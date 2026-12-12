export interface TerminalCacheTrimInput {
  readonly safeStartIndex: number;
  readonly safeEndIndex: number;
  readonly safeCacheLines: number;
  readonly preferredStartIndex?: number;
  readonly preferredEndIndex?: number;
}

export interface TerminalWindowBounds {
  readonly startIndex: number;
  readonly endIndex: number;
}

// @table:decisions object=TerminalBufferWindowPolicy module=terminal-buffer-window-table
export const TERMINAL_BUFFER_WINDOW_DECISION_SPEC = [
  { state: 'cache_trim', fact: 'hasPreferredStartIndex', op: 'anchor_preferred_start' },
  { state: 'cache_trim', fact: 'hasPreferredEndIndex', op: 'anchor_preferred_end' },
  { state: 'cache_trim', fact: 'defaultTailWindow', op: 'anchor_tail_window' },
  { state: 'buffer_update', fact: 'isAuthoritativeReset', op: 'replace_window' },
  { state: 'buffer_update', fact: 'isContiguousAppend', op: 'append_tail' },
  { state: 'buffer_update', fact: 'isDisjointRange', op: 'merge_sparse_range' },
] as const;

export const TERMINAL_CACHE_TRIM_ANCHOR_TABLE = Object.freeze([
  {
    id: 'preferredStart',
    when: (c: TerminalCacheTrimInput) => Number.isFinite(c.preferredStartIndex),
    resolve: (c: TerminalCacheTrimInput): TerminalWindowBounds => {
      const candidateStartIndex = Math.max(
        c.safeStartIndex,
        Math.min(Math.floor(c.preferredStartIndex!), Math.max(c.safeStartIndex, c.safeEndIndex - c.safeCacheLines)),
      );
      return {
        startIndex: candidateStartIndex,
        endIndex: Math.min(c.safeEndIndex, candidateStartIndex + c.safeCacheLines),
      };
    },
  },
  {
    id: 'preferredEnd',
    when: (c: TerminalCacheTrimInput) => Number.isFinite(c.preferredEndIndex),
    resolve: (c: TerminalCacheTrimInput): TerminalWindowBounds => {
      const candidateEndIndex = Math.min(
        c.safeEndIndex,
        Math.max(Math.floor(c.preferredEndIndex!), Math.min(c.safeEndIndex, c.safeStartIndex + c.safeCacheLines)),
      );
      return {
        startIndex: Math.max(c.safeStartIndex, candidateEndIndex - c.safeCacheLines),
        endIndex: candidateEndIndex,
      };
    },
  },
] as const);

export function resolveTerminalCacheTrimBounds(input: TerminalCacheTrimInput): TerminalWindowBounds {
  for (const row of TERMINAL_CACHE_TRIM_ANCHOR_TABLE) {
    if (row.when(input)) return row.resolve(input);
  }
  return {
    startIndex: Math.max(input.safeStartIndex, input.safeEndIndex - input.safeCacheLines),
    endIndex: input.safeEndIndex,
  };
}

export interface DesiredLocalWindowRuleContext {
  readonly current: TerminalWindowBounds | null;
  readonly sparseWindow: TerminalWindowBounds;
  readonly safeHead: number;
  readonly safeTail: number;
  readonly safeCacheLines: number;
  readonly preserveCurrentWindow: boolean;
}

export const TERMINAL_LOCAL_WINDOW_ALIGNMENT_TABLE = Object.freeze([
  {
    id: 'noCurrentWindow',
    when: (c: DesiredLocalWindowRuleContext) => c.current === null,
    resolve: (c: DesiredLocalWindowRuleContext): TerminalWindowBounds => ({
      startIndex: Math.max(c.safeHead, c.sparseWindow.endIndex - c.safeCacheLines),
      endIndex: c.sparseWindow.endIndex,
    }),
  },
  {
    id: 'preserveCurrentWindow',
    when: (c: DesiredLocalWindowRuleContext) => c.preserveCurrentWindow && c.current !== null,
    resolve: (c: DesiredLocalWindowRuleContext): TerminalWindowBounds => ({
      startIndex: c.current!.startIndex,
      endIndex: c.current!.endIndex,
    }),
  },
  {
    id: 'advanceToSparseEnd',
    when: (c: DesiredLocalWindowRuleContext) =>
      c.current !== null && (c.sparseWindow.endIndex >= c.safeTail || c.sparseWindow.endIndex > c.current.endIndex),
    resolve: (c: DesiredLocalWindowRuleContext): TerminalWindowBounds => ({
      startIndex: c.sparseWindow.endIndex - c.safeCacheLines,
      endIndex: c.sparseWindow.endIndex,
    }),
  },
  {
    id: 'rewindToSparseStart',
    when: (c: DesiredLocalWindowRuleContext) =>
      c.current !== null && c.sparseWindow.startIndex < c.current.startIndex,
    resolve: (c: DesiredLocalWindowRuleContext): TerminalWindowBounds => ({
      startIndex: c.sparseWindow.startIndex,
      endIndex: c.sparseWindow.startIndex + c.safeCacheLines,
    }),
  },
] as const);

export function resolveUnclampedDesiredLocalWindow(ctx: DesiredLocalWindowRuleContext): TerminalWindowBounds {
  for (const row of TERMINAL_LOCAL_WINDOW_ALIGNMENT_TABLE) {
    if (row.when(ctx)) return row.resolve(ctx);
  }
  return {
    startIndex: ctx.current!.startIndex,
    endIndex: ctx.current!.endIndex,
  };
}

export type TerminalBufferUpdateKind = 'replace' | 'append' | 'prepend' | 'patch';

export const TERMINAL_BUFFER_UPDATE_KIND_TABLE = Object.freeze([
  {
    kind: 'replace' as const,
    when: (current: TerminalWindowBounds | undefined) => !current,
  },
  {
    kind: 'append' as const,
    when: (current: TerminalWindowBounds | undefined, next: TerminalWindowBounds) =>
      Boolean(current && next.startIndex >= current.endIndex),
  },
  {
    kind: 'prepend' as const,
    when: (current: TerminalWindowBounds | undefined, next: TerminalWindowBounds) =>
      Boolean(current && next.endIndex <= current.startIndex),
  },
] as const);

export function resolveTerminalBufferUpdateKind(
  current: TerminalWindowBounds | undefined,
  next: TerminalWindowBounds,
): TerminalBufferUpdateKind {
  for (const row of TERMINAL_BUFFER_UPDATE_KIND_TABLE) {
    if (row.when(current, next)) return row.kind;
  }
  return 'patch';
}
