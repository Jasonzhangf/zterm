import { decideRow } from '../fsm/table-engine';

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
  { state: 'cache_trim', fact: 'hasStart', op: 'preferredStart' },
  { state: 'cache_trim', fact: 'hasEnd', op: 'preferredEnd' },
  { state: 'cache_trim', fact: 'otherwise', op: 'tail' },
] as const;

const trim = {
    preferredStart: (c: TerminalCacheTrimInput): TerminalWindowBounds => {
      const candidateStartIndex = Math.max(
        c.safeStartIndex,
        Math.min(Math.floor(c.preferredStartIndex!), Math.max(c.safeStartIndex, c.safeEndIndex - c.safeCacheLines)),
      );
      return {
        startIndex: candidateStartIndex,
        endIndex: Math.min(c.safeEndIndex, candidateStartIndex + c.safeCacheLines),
      };
    },
    preferredEnd: (c: TerminalCacheTrimInput): TerminalWindowBounds => {
      const candidateEndIndex = Math.min(
        c.safeEndIndex,
        Math.max(Math.floor(c.preferredEndIndex!), Math.min(c.safeEndIndex, c.safeStartIndex + c.safeCacheLines)),
      );
      return {
        startIndex: Math.max(c.safeStartIndex, candidateEndIndex - c.safeCacheLines),
        endIndex: candidateEndIndex,
      };
    },
    tail: (c: TerminalCacheTrimInput): TerminalWindowBounds => ({
      startIndex: Math.max(c.safeStartIndex, c.safeEndIndex - c.safeCacheLines),
      endIndex: c.safeEndIndex,
    }),
};

export function resolveTerminalCacheTrimBounds(input: TerminalCacheTrimInput): TerminalWindowBounds {
  const facts = { hasStart: Number.isFinite(input.preferredStartIndex), hasEnd: Number.isFinite(input.preferredEndIndex), otherwise: true };
  const plan = decideRow(TERMINAL_BUFFER_WINDOW_DECISION_SPEC, row => facts[row.fact], 'ordered');
  return trim[plan.op](input);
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
  {
    id: 'keepAligned',
    when: () => true,
    resolve: (c: DesiredLocalWindowRuleContext) => ({ ...c.current! }),
  },
] as const);

export function resolveUnclampedDesiredLocalWindow(ctx: DesiredLocalWindowRuleContext): TerminalWindowBounds {
  return decideRow(TERMINAL_LOCAL_WINDOW_ALIGNMENT_TABLE, row => row.when(ctx), 'ordered').resolve(ctx);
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
  { kind: 'patch', when: () => true },
] as const);

export function resolveTerminalBufferUpdateKind(
  current: TerminalWindowBounds | undefined,
  next: TerminalWindowBounds,
): TerminalBufferUpdateKind {
  return decideRow(TERMINAL_BUFFER_UPDATE_KIND_TABLE, row => row.when(current, next), 'ordered').kind;
}
