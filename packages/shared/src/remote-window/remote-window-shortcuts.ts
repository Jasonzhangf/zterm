export interface SyncedRemoteWindowShortcutKeySpec {
  key: string;
  code: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export interface SyncedRemoteWindowShortcutItem {
  id: string;
  label: string;
  keyInput?: SyncedRemoteWindowShortcutKeySpec;
  sequence?: string;
  order: number;
  builtIn?: boolean;
}

/**
 * Single source of truth for default phrase shortcuts shared across Mac and Android.
 */
export const DEFAULT_REMOTE_WINDOW_PHRASE_SHORTCUTS: readonly SyncedRemoteWindowShortcutItem[] = [
  { id: 'rw-preset-continue', label: '继续执行', sequence: '继续执行\r', order: 12, builtIn: true },
  { id: 'rw-preset-agree', label: '同意', sequence: '同意\r', order: 13, builtIn: true },
  { id: 'rw-preset-approve', label: '批准', sequence: '批准\r', order: 14, builtIn: true },
  { id: 'rw-preset-explain-zh', label: '用中文解释', sequence: '用中文解释你的做法\r', order: 15, builtIn: true },
];

export const REMOTE_WINDOW_SHORTCUT_LONG_PRESS_MS = 450;
export const REMOTE_WINDOW_SHORTCUT_KEY_REPEAT_MS = 180;
export const REMOTE_WINDOW_SHORTCUT_TEXT_REPEAT_MS = 1200;

export function normalizeSyncedRemoteWindowShortcuts(
  input: unknown,
): SyncedRemoteWindowShortcutItem[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const out: SyncedRemoteWindowShortcutItem[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<SyncedRemoteWindowShortcutItem>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (!id || !label || seen.has(id)) continue;
    const hasKey = Boolean(
      item.keyInput
      && typeof item.keyInput === 'object'
      && typeof item.keyInput.key === 'string'
      && item.keyInput.key.length > 0,
    );
    const hasSeq = typeof item.sequence === 'string' && item.sequence.length > 0;
    if (!hasKey && !hasSeq) continue;
    seen.add(id);
    out.push({
      id,
      label,
      ...(hasKey && item.keyInput ? { keyInput: { ...item.keyInput } } : {}),
      ...(hasSeq ? { sequence: item.sequence } : {}),
      order: typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : out.length,
      ...(item.builtIn ? { builtIn: true } : {}),
    });
  }
  return out.sort((a, b) => a.order - b.order);
}
