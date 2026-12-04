import { useCallback, useRef } from 'react';
import { STORAGE_KEYS } from '../lib/types';

export interface ShortcutFrequencyMap {
  [shortcutId: string]: number;
}

/**
 * 慢速排序策略（仅启动时计算一次，使用过程中严禁实时重排）：
 * - 使用过程中只静默累加并持久化到 localStorage，绝不触发当前会话重排。
 * - 仅在应用启动时基于长期累积计数计算一次排序快照。
 * - 必须积累足够样本量（总使用次数 >= MIN_TOTAL_USES 且单键 >= MIN_ITEM_USES）才参与排序。
 */
const RECENT_WINDOW_MS = 10 * 60 * 1000;
const HISTORICAL_WEIGHT = 0.8;
const RECENT_WEIGHT = 0.2;
const HISTORICAL_DECAY = 0.95;
export const SHORTCUT_SMART_SORT_MIN_TOTAL_USES = 20;
export const SHORTCUT_SMART_SORT_MIN_ITEM_USES = 3;

export interface StoredFrequency {
  historical: ShortcutFrequencyMap;
  recentWindowStart: number;
  recent: ShortcutFrequencyMap;
  lastDecayAt: number;
}

function loadFromStorage(): StoredFrequency {
  const now = Date.now();
  const empty: StoredFrequency = { historical: {}, recentWindowStart: now, recent: {}, lastDecayAt: now };
  if (typeof window === 'undefined') return empty;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SHORTCUT_FREQUENCY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<StoredFrequency>;
    if (parsed && typeof parsed === 'object') {
      return {
        historical: (typeof parsed.historical === 'object' && parsed.historical) ? parsed.historical : {},
        recentWindowStart: typeof parsed.recentWindowStart === 'number' ? parsed.recentWindowStart : now,
        recent: (typeof parsed.recent === 'object' && parsed.recent) ? parsed.recent : {},
        lastDecayAt: typeof parsed.lastDecayAt === 'number' ? parsed.lastDecayAt : now,
      };
    }
  } catch {
    console.warn('[ShortcutFrequency] failed to parse persisted frequency data');
  }
  return empty;
}

function persistToStorage(data: StoredFrequency) {
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_KEYS.SHORTCUT_FREQUENCY, JSON.stringify(data));
  }
}

function rollFrequencyWindow(loaded: StoredFrequency, now: number): { next: StoredFrequency; changed: boolean } {
  if (now - loaded.recentWindowStart <= RECENT_WINDOW_MS) {
    return { next: loaded, changed: false };
  }
  let historical = loaded.historical;
  let lastDecayAt = loaded.lastDecayAt;
  if (now - lastDecayAt > 24 * 60 * 60 * 1000) {
    const decayed: ShortcutFrequencyMap = {};
    for (const [k, v] of Object.entries(historical)) {
      const nv = v * HISTORICAL_DECAY;
      if (nv > 0.1) decayed[k] = nv;
    }
    historical = decayed;
    lastDecayAt = now;
  }
  return {
    next: { historical, recentWindowStart: now, recent: {}, lastDecayAt },
    changed: true,
  };
}

export function computeShortcutScore(id: string, freq: StoredFrequency): number {
  return (freq.historical[id] || 0) * HISTORICAL_WEIGHT + (freq.recent[id] || 0) * RECENT_WEIGHT;
}

/**
 * 仅在启动时调用一次：未达到足够样本量级时返回空映射（保持默认顺序）。
 */
export function buildStartupShortcutFrequencyMap(freq: StoredFrequency): ShortcutFrequencyMap {
  let totalHistorical = 0;
  for (const count of Object.values(freq.historical)) {
    totalHistorical += count || 0;
  }
  if (totalHistorical < SHORTCUT_SMART_SORT_MIN_TOTAL_USES) {
    return {};
  }
  const result: ShortcutFrequencyMap = {};
  for (const [id, count] of Object.entries(freq.historical)) {
    if ((count || 0) >= SHORTCUT_SMART_SORT_MIN_ITEM_USES) {
      result[id] = computeShortcutScore(id, freq);
    }
  }
  return result;
}

export function useShortcutFrequencyStorage() {
  const liveDataRef = useRef<StoredFrequency | null>(null);
  const startupMapRef = useRef<ShortcutFrequencyMap | null>(null);

  if (liveDataRef.current === null) {
    const loaded = loadFromStorage();
    const { next, changed } = rollFrequencyWindow(loaded, Date.now());
    if (changed) {
      persistToStorage(next);
    }
    liveDataRef.current = next;
    startupMapRef.current = buildStartupShortcutFrequencyMap(next);
  }

  const recordShortcutUse = useCallback((shortcutId: string) => {
    const prev = liveDataRef.current ?? loadFromStorage();
    const now = Date.now();
    const { next: rolled } = rollFrequencyWindow(prev, now);
    const historical: ShortcutFrequencyMap = {
      ...rolled.historical,
      [shortcutId]: (rolled.historical[shortcutId] || 0) + 1,
    };
    const recent: ShortcutFrequencyMap = {
      ...rolled.recent,
      [shortcutId]: (rolled.recent[shortcutId] || 0) + 1,
    };
    const next: StoredFrequency = {
      historical,
      recentWindowStart: rolled.recentWindowStart,
      recent,
      lastDecayAt: rolled.lastDecayAt,
    };
    liveDataRef.current = next;
    persistToStorage(next);
  }, []);

  const getFrequencyMap = useCallback((): ShortcutFrequencyMap => {
    return startupMapRef.current ?? {};
  }, []);

  return { recordShortcutUse, getFrequencyMap };
}
