import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface WindowsWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PersistedWindowsWindowState {
  readonly bounds: WindowsWindowBounds;
  readonly maximized: boolean;
  readonly fullScreen: boolean;
}

export const DEFAULT_WINDOWS_WINDOW_BOUNDS: WindowsWindowBounds = Object.freeze({
  x: 100,
  y: 100,
  width: 1280,
  height: 820,
});

function isFiniteRect(value: unknown): value is WindowsWindowBounds {
  const rect = value as Partial<WindowsWindowBounds> | null;
  return Boolean(
    rect
    && typeof rect === 'object'
    && typeof rect.x === 'number' && Number.isFinite(rect.x)
    && typeof rect.y === 'number' && Number.isFinite(rect.y)
    && typeof rect.width === 'number' && Number.isFinite(rect.width) && rect.width >= 320
    && typeof rect.height === 'number' && Number.isFinite(rect.height) && rect.height >= 240,
  );
}

export function clampWindowBoundsToWorkArea(
  bounds: WindowsWindowBounds,
  workArea: WindowsWindowBounds,
  minWidth = 820,
  minHeight = 520,
): WindowsWindowBounds {
  const width = Math.max(Math.min(minWidth, workArea.width), Math.min(Math.round(bounds.width), workArea.width));
  const height = Math.max(Math.min(minHeight, workArea.height), Math.min(Math.round(bounds.height), workArea.height));
  const maxX = workArea.x + workArea.width - width;
  const maxY = workArea.y + workArea.height - height;
  const x = Math.max(workArea.x, Math.min(Math.round(bounds.x), maxX));
  const y = Math.max(workArea.y, Math.min(Math.round(bounds.y), maxY));
  return { x, y, width, height };
}

export function loadWindowsWindowState(filePath: string): PersistedWindowsWindowState | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedWindowsWindowState> | null;
    if (!parsed || typeof parsed !== 'object' || !isFiniteRect(parsed.bounds)) return null;
    return {
      bounds: {
        x: Math.round(parsed.bounds.x),
        y: Math.round(parsed.bounds.y),
        width: Math.round(parsed.bounds.width),
        height: Math.round(parsed.bounds.height),
      },
      maximized: Boolean(parsed.maximized),
      fullScreen: Boolean(parsed.fullScreen),
    };
  } catch {
    return null;
  }
}

export function saveWindowsWindowState(filePath: string, state: PersistedWindowsWindowState): void {
  const dir = path.dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state), 'utf8');
  renameSync(tmpPath, filePath);
}
