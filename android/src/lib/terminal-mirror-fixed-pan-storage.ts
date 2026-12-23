// @policy-table
/**
 * Storage owner (client.dom_renderer) for the mirror-fixed horizontal pan offset.
 */
import { createStorageSchemaTable } from '@zterm/shared';

export const MIRROR_FIXED_HORIZONTAL_OFFSET_STORAGE_KEY =
  'zterm:terminal:mirror-fixed-horizontal-offsets';

export const MIRROR_FIXED_HORIZONTAL_OFFSET_STORAGE_TABLE = createStorageSchemaTable({
  offsetsBySession: {
    kind: 'custom',
    key: MIRROR_FIXED_HORIZONTAL_OFFSET_STORAGE_KEY,
    fallback: {} as Record<string, number>,
    parse: (raw): Record<string, number> => {
return (!raw) ? (() => { return {}; })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, number>)
        : {};
})();
},
    serialize: (value: Record<string, number>) => JSON.stringify(value),
  },
});

export function clampHorizontalOffset(offsetPx: number, maxOffsetPx: number): number {
return (!Number.isFinite(offsetPx)) ? (() => {
    return 0;
  })() : (() => {
return Math.max(0, Math.min(maxOffsetPx, Math.round(offsetPx)));
})();
}

export function readStoredHorizontalOffset(sessionId: string | null): number {
return (!sessionId) ? (() => {
    return 0;
  })() : (() => {
const map = MIRROR_FIXED_HORIZONTAL_OFFSET_STORAGE_TABLE.offsetsBySession.read();
const value = Number(map[sessionId]);
return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
})();
}

export function writeStoredHorizontalOffset(
  sessionId: string | null,
  offsetPx: number,
): void {
return (!sessionId) ? (() => {
    return;
  })() : (() => {
const clamped = clampHorizontalOffset(offsetPx, Number.MAX_SAFE_INTEGER);
const current = MIRROR_FIXED_HORIZONTAL_OFFSET_STORAGE_TABLE.offsetsBySession.read();
MIRROR_FIXED_HORIZONTAL_OFFSET_STORAGE_TABLE.offsetsBySession.write({
    ...current,
    [sessionId]: clamped,
  });
})();
}
