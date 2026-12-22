// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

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

export function resolveTerminalCacheTrimBounds(input: TerminalCacheTrimInput): TerminalWindowBounds {
  return evalNetworkWasm<TerminalCacheTrimInput, TerminalWindowBounds>(
    'shared_business_terminal_cache_trim',
    input,
  );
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
  { id: 'noCurrentWindow' },
  { id: 'preserveCurrentWindow' },
  { id: 'advanceToSparseEnd' },
  { id: 'rewindToSparseStart' },
  { id: 'keepAligned' },
] as const);

export function resolveUnclampedDesiredLocalWindow(ctx: DesiredLocalWindowRuleContext): TerminalWindowBounds {
  return evalNetworkWasm<DesiredLocalWindowRuleContext, TerminalWindowBounds>(
    'shared_business_terminal_local_window',
    ctx,
  );
}

export type TerminalBufferUpdateKind = 'replace' | 'append' | 'prepend' | 'patch';

export const TERMINAL_BUFFER_UPDATE_KIND_TABLE = Object.freeze([
  { kind: 'replace' as const },
  { kind: 'append' as const },
  { kind: 'prepend' as const },
  { kind: 'patch' as const },
] as const);

export function resolveTerminalBufferUpdateKind(
  current: TerminalWindowBounds | undefined,
  next: TerminalWindowBounds,
): TerminalBufferUpdateKind {
  return evalNetworkWasm<{ current: TerminalWindowBounds | null; next: TerminalWindowBounds }, TerminalBufferUpdateKind>(
    'shared_business_terminal_update_kind',
    { current: current ?? null, next },
  );
}
