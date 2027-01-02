import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: class {},
  Notification: { isSupported: () => false },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
  shell: { showItemInFolder: vi.fn() },
}));

import {
  computeWindowsHubPopoverBounds,
  isIgnorableWindowsInboxFileName,
  WIN_HUB_POPOVER_HEIGHT,
  WIN_HUB_POPOVER_WIDTH,
} from './hub-floating-orb.js';

describe('windows hub-floating-orb helpers', () => {
  it('anchors popover cleanly inside workArea on left and right edges', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
    const rightOrb = { x: 1852, y: 460, width: 48, height: 48 };
    const rightBounds = computeWindowsHubPopoverBounds(rightOrb, workArea);
    expect(rightBounds.width).toBe(WIN_HUB_POPOVER_WIDTH);
    expect(rightBounds.height).toBe(WIN_HUB_POPOVER_HEIGHT);
    expect(rightBounds.x + rightBounds.width).toBeLessThanOrEqual(rightOrb.x);

    const leftOrb = { x: 16, y: 0, width: 48, height: 48 };
    const leftBounds = computeWindowsHubPopoverBounds(leftOrb, workArea);
    expect(leftBounds.x).toBeGreaterThanOrEqual(leftOrb.x + leftOrb.width);
    expect(leftBounds.y).toBe(8);
  });

  it('filters hidden and partial download filenames', () => {
    expect(isIgnorableWindowsInboxFileName('.tmpfile')).toBe(true);
    expect(isIgnorableWindowsInboxFileName('bundle.zip.crdownload')).toBe(true);
    expect(isIgnorableWindowsInboxFileName('notes.txt.part')).toBe(true);
    expect(isIgnorableWindowsInboxFileName('notes.txt')).toBe(false);
  });
});
