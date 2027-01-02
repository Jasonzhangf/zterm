import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: class {},
  Notification: { isSupported: () => false },
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
  shell: { showItemInFolder: vi.fn() },
}));

import {
  computeHubPopoverBounds,
  HUB_POPOVER_HEIGHT,
  HUB_POPOVER_WIDTH,
  isIgnorableInboxFileName,
} from './hub-floating-orb.js';

describe('hub-floating-orb helpers', () => {
  it('places popover to the left of right-edge orb and clamps within workArea', () => {
    const workArea = { x: 0, y: 24, width: 1440, height: 876 };
    const orbRight = { x: 1372, y: 380, width: 48, height: 48 };
    const bounds = computeHubPopoverBounds(orbRight, workArea);
    expect(bounds.width).toBe(HUB_POPOVER_WIDTH);
    expect(bounds.height).toBe(HUB_POPOVER_HEIGHT);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(orbRight.x);
    expect(bounds.y).toBeGreaterThanOrEqual(workArea.y + 8);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height - 8);
  });

  it('places popover to the right of left-edge orb', () => {
    const workArea = { x: 0, y: 0, width: 1440, height: 900 };
    const orbLeft = { x: 16, y: 10, width: 48, height: 48 };
    const bounds = computeHubPopoverBounds(orbLeft, workArea);
    expect(bounds.x).toBeGreaterThanOrEqual(orbLeft.x + orbLeft.width);
    expect(bounds.y).toBe(8);
  });

  it('ignores dotfiles and partial download temp names', () => {
    expect(isIgnorableInboxFileName('.DS_Store')).toBe(true);
    expect(isIgnorableInboxFileName('report.pdf.part')).toBe(true);
    expect(isIgnorableInboxFileName('image.crdownload')).toBe(true);
    expect(isIgnorableInboxFileName('draft.tmp')).toBe(true);
    expect(isIgnorableInboxFileName('photo.png')).toBe(false);
    expect(isIgnorableInboxFileName('spec.pdf')).toBe(false);
  });
});
