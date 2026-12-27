import { describe, expect, it } from 'vitest';
import {
  buildFloatingOrbHtml,
  buildFloatingOrbWindowOptions,
} from '../../electron/floating-orb-window.js';

describe('floating-orb-window', () => {
  it('configures BrowserWindow for pure transparent circular rendering without white halo or system corners', () => {
    const opts = buildFloatingOrbWindowOptions({ x: 100, y: 120, width: 56, height: 56 });
    expect(opts.transparent).toBe(true);
    expect(opts.frame).toBe(false);
    expect(opts.hasShadow).toBe(false);
    expect(opts.roundedCorners).toBe(false);
    expect(opts.show).toBe(false);
    expect(opts.backgroundColor).toBeUndefined();
  });

  it('renders circular orb HTML with transparent background and no white gradient halo or box-shadow', () => {
    const html = buildFloatingOrbHtml('data:image/png;base64,AAAA');
    expect(html).toContain('background:transparent !important');
    expect(html).toContain('border-radius:50%');
    expect(html).not.toContain('rgba(255,255,255');
    expect(html).not.toContain('box-shadow');
  });
});
