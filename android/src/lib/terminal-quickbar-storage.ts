// @policy-table
/**
 * TerminalQuickBar 本地持久化 owner（client.input_runtime）。
 * 全部持久化项通过声明式 `QUICKBAR_STORAGE_SCHEMA_TABLE` 统一管理。
 */
import { createStorageSchemaTable } from '@zterm/shared';

export const CLIPBOARD_HISTORY_STORAGE_KEY = 'zterm:clipboard-history';
export const MAX_CLIPBOARD_HISTORY = 100;

export function normalizeClipboardHistory(input: unknown): string[] {
return (!Array.isArray(input)) ? (() => { return []; })() : (() => {
return input.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, MAX_CLIPBOARD_HISTORY);
})();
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
});

export const readStoredClipboardHistory = () => QUICKBAR_STORAGE_SCHEMA_TABLE.clipboardHistory.read();
export const writeStoredClipboardHistory = (items: string[]) => QUICKBAR_STORAGE_SCHEMA_TABLE.clipboardHistory.write(items);
