// @policy-table
import { useRef } from 'react';

/**
 * Pure operator that preserves a frozen key order across updates so visible UI
 * lists never jump around while the user is viewing or interacting with them.
 *
 * - On initial non-empty population (`frozenKeys.length === 0`), items are
 *   sorted once with `compare` and their keys are recorded.
 * - On subsequent updates, already-seen items keep their exact positions (with
 *   their latest item values), deleted items are omitted, and newly-added items
 *   are sorted among themselves and appended at the end.
 */
export function applyFrozenKeyOrder<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  compare: (left: T, right: T) => number,
  frozenKeys: readonly string[],
): { ordered: T[]; nextKeys: string[] } {
return (items.length === 0) ? (() => {
    return { ordered: [], nextKeys: [...frozenKeys] };
  })() : (() => {
const byKey = new Map<string, T>();
for (const item of items) {
    const key = getKey(item);
    ((!byKey.has(key)) ? (() => {
      byKey.set(key, item);
    })() : undefined);
  }
return (frozenKeys.length === 0) ? (() => {
    const initial = Array.from(byKey.values()).sort(compare);
    return {
      ordered: initial,
      nextKeys: initial.map(getKey),
    };
  })() : (() => {
const seenFrozen = new Set<string>();
const ordered: T[] = [];
const nextKeys: string[] = [...frozenKeys];
for (const key of frozenKeys) {
    seenFrozen.add(key);
    const existing = byKey.get(key);
    ((existing !== undefined) ? (() => {
      ordered.push(existing);
    })() : undefined);
  }
const newcomers: T[] = [];
for (const [key, item] of byKey) {
    ((!seenFrozen.has(key)) ? (() => {
      newcomers.push(item);
    })() : undefined);
  }
((newcomers.length > 0) ? (() => {
    newcomers.sort(compare);
    for (const item of newcomers) {
      ordered.push(item);
      nextKeys.push(getKey(item));
    }
  })() : undefined);
return { ordered, nextKeys };
})();
})();
}

/**
 * React hook that sorts a list ONCE upon component entry (or when `resetKey`
 * changes, e.g. when a drawer/panel re-opens) and freezes item order while the
 * user is interacting with the view.
 */
export function useFrozenEntryOrder<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  compare: (left: T, right: T) => number,
  resetKey?: string | number | boolean,
): T[] {
const frozenKeysRef = useRef<string[]>([]);
const lastResetKeyRef = useRef<string | number | boolean | undefined>(resetKey);
const lastResultRef = useRef<T[]>([]);
((lastResetKeyRef.current !== resetKey) ? (() => {
    lastResetKeyRef.current = resetKey;
    frozenKeysRef.current = [];
  })() : undefined);
const { ordered, nextKeys } = applyFrozenKeyOrder(items, getKey, compare, frozenKeysRef.current);
frozenKeysRef.current = nextKeys;
const prev = lastResultRef.current;
return (prev.length === ordered.length && ordered.every((item, idx) => item === prev[idx])) ? (() => {
    return prev;
  })() : (() => {
lastResultRef.current = ordered;
return ordered;
})();
}
