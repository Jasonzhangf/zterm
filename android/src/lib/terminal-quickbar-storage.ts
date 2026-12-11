/**
 * TerminalQuickBar 本地持久化 owner（client.input_runtime）。
 * 全部持久化项通过声明式 `QUICKBAR_STORAGE_SCHEMA_TABLE` 统一管理。
 */
import { createStorageSchemaTable } from '@zterm/shared';

export const CLIPBOARD_HISTORY_STORAGE_KEY = 'zterm:clipboard-history';
export const MAX_CLIPBOARD_HISTORY = 100;
export const FLOATING_BUBBLE_POSITION_STORAGE_KEY = 'zterm:floating-bubble-position';

export interface FloatingBubblePosition {
  x: number | null;
  y: number | null;
}

export function normalizeClipboardHistory(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, MAX_CLIPBOARD_HISTORY);
}

export function dedupeClipboardHistory(items: string[]) {
  return Array.from(new Set(items.filter((item) => item.length > 0))).slice(0, MAX_CLIPBOARD_HISTORY);
}

const QUICKBAR_STORAGE_SCHEMA_TABLE = createStorageSchemaTable({
  clipboardHistory: {
    kind: 'custom',
    key: CLIPBOARD_HISTORY_STORAGE_KEY,
    fallback: [] as string[],
    parse: (raw) => (raw ? normalizeClipboardHistory(JSON.parse(raw)) : []),
    serialize: (items) => JSON.stringify(dedupeClipboardHistory(items)),
  },
  bubblePosition: {
    kind: 'custom',
    key: FLOATING_BUBBLE_POSITION_STORAGE_KEY,
    fallback: { x: null, y: null } as FloatingBubblePosition,
    parse: (raw) => {
      if (!raw) return { x: null, y: null };
      const parsed = JSON.parse(raw) as Partial<{ x: number; y: number }>;
      return {
        x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : null,
        y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : null,
      };
    },
    serialize: (pos) => (pos.x === null || pos.y === null ? null : JSON.stringify(pos)),
  },
});

export const readStoredClipboardHistory = () => QUICKBAR_STORAGE_SCHEMA_TABLE.clipboardHistory.read();
export const writeStoredClipboardHistory = (items: string[]) => QUICKBAR_STORAGE_SCHEMA_TABLE.clipboardHistory.write(items);
export const readStoredBubblePosition = () => QUICKBAR_STORAGE_SCHEMA_TABLE.bubblePosition.read();
export const writeStoredBubblePosition = (pos: FloatingBubblePosition) => QUICKBAR_STORAGE_SCHEMA_TABLE.bubblePosition.write(pos);
