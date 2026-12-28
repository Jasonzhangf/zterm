import { describe, expect, it } from 'vitest';
import { createMainWindowOptions } from './window-options.js';
import { buildFloatingOrbWindowOptions } from './floating-orb-window.js';

describe('macOS Electron window mouse activation options', () => {
  it('enables acceptFirstMouse on main, floating, and orb windows', () => {
    expect(createMainWindowOptions().acceptFirstMouse).toBe(true);
    expect(buildFloatingOrbWindowOptions({ x: 10, y: 20, width: 56, height: 56 }).acceptFirstMouse).toBe(true);
  });
});
