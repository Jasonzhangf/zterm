// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildAppRootContainerStyle, useAppThemeCssVars } from './useAppThemeCssVars';

function Shell({ skin }: { skin: string }) {
  return <main style={buildAppRootContainerStyle(useAppThemeCssVars(skin))} />;
}

function channels(hex: string) {
  if (!/^#[a-f0-9]{6}$/i.test(hex)) throw new Error('Expected opaque CSS palette color: ' + hex);
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}

afterEach(cleanup);
it('changes the auto shell at the same boundary as the terminal', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2026, 11, 12, 17, 59, 59));
    const { getByRole } = render(<Shell skin="auto" />);
    expect(document.documentElement.style.colorScheme).toBe('light');
    act(() => { vi.advanceTimersByTime(1100); });
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(getByRole('main').style.getPropertyValue('--zterm-settings-background')).toBe('#16191f');
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});
it.each(['light', 'black'])('keeps text readable on the actual %s shell and its status surfaces', skin => {
  const { getByRole } = render(<Shell skin={skin} />);
  const element = getByRole('main');
  const token = (name: string) => {
    const key = '--zterm-settings-' + name;
    const value = element.style.getPropertyValue(key);
    expect(value, key).toBe(document.documentElement.style.getPropertyValue(key));
    return value;
  };
  function assertReadable(text: string, background: number[], label: string) {
    const a = luminance(channels(token(text)));
    const b = luminance(background);
    expect((Math.max(a, b) + .05) / (Math.min(a, b) + .05), label).toBeGreaterThanOrEqual(4.5);
  }
  assertReadable('accent-text', channels(token('accent')), 'selected action');
  for (const surface of ['background', 'surface', 'field']) {
    const base = channels(token(surface));
    for (const text of ['text', 'muted', 'accent', 'danger']) assertReadable(text, base, text + ' on ' + surface);
    for (const status of ['success', 'warning', 'danger']) {
      const tint = token(status + '-soft');
      expect(tint).toMatch(/^rgba\(/);
      const [r, g, b, alpha] = tint.slice(5, -1).split(',').map(Number);
      const composed = [r,g,b].map((c,i) => c / 255 * alpha + base[i] * (1 - alpha));
      assertReadable(status, composed, status + ' on tinted ' + surface);
    }
  }
});
