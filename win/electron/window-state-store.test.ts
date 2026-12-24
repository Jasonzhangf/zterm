import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clampWindowBoundsToWorkArea,
  loadWindowsWindowState,
  saveWindowsWindowState,
} from './window-state-store.js';

const tempDirs: string[] = [];

function createTempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'zterm-win-state-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('window-state-store', () => {
  it('saves atomically and restores bounds, maximized, and fullScreen flags', () => {
    const dir = createTempDir();
    const stateFile = path.join(dir, 'windows-window-state.json');

    saveWindowsWindowState(stateFile, {
      bounds: { x: 120, y: 80, width: 1400, height: 900 },
      maximized: true,
      fullScreen: false,
    });

    expect(loadWindowsWindowState(stateFile)).toEqual({
      bounds: { x: 120, y: 80, width: 1400, height: 900 },
      maximized: true,
      fullScreen: false,
    });
  });

  it('returns null on missing or corrupt state file', () => {
    const dir = createTempDir();
    const stateFile = path.join(dir, 'windows-window-state.json');
    expect(loadWindowsWindowState(stateFile)).toBeNull();

    writeFileSync(stateFile, '{bad', 'utf8');
    expect(loadWindowsWindowState(stateFile)).toBeNull();
  });

  it('clamps off-screen bounds back inside the visible display workArea', () => {
    const clamped = clampWindowBoundsToWorkArea(
      { x: 5000, y: -400, width: 1600, height: 1000 },
      { x: 0, y: 0, width: 1280, height: 800 },
    );
    expect(clamped).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
  });
});
