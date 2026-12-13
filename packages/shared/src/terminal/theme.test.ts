import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TERMINAL_THEME_ID,
  TERMINAL_THEME_OPTIONS,
  getTerminalThemePreset,
  normalizeTerminalThemeId,
} from './theme';

function parseCssColor(value: string): [number, number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const packed = Number.parseInt(hex[1], 16);
    return [(packed >> 16) & 0xff, (packed >> 8) & 0xff, packed & 0xff, 1];
  }
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(value);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), 1];
  }
  const rgba = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i.exec(value);
  if (!rgba) {
    throw new Error(`Unsupported test color: ${value}`);
  }
  return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
}

function compositeColor(foreground: string, background: string): string {
  const [fr, fg, fb, alpha] = parseCssColor(foreground);
  const [br, bg, bb] = parseCssColor(background);
  const channel = (front: number, back: number) => Math.round(front * alpha + back * (1 - alpha));
  return `rgb(${channel(fr, br)}, ${channel(fg, bg)}, ${channel(fb, bb)})`;
}

function relativeLuminance(color: string): number {
  const channels = parseCssColor(color).slice(0, 3).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05)
    / (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
}

describe('terminal theme options', () => {
  it('exposes only the three public presets in display order', () => {
    expect(TERMINAL_THEME_OPTIONS.map((preset) => preset.id)).toEqual([
      'classic-dark',
      'tabby-github-light',
      'tabby-cobalt2',
    ]);
  });

  it('keeps legacy ids and their saved colors readable', () => {
    for (const id of ['dracula', 'tabby-encom', 'solarized-light', 'rose-pine-moon'] as const) {
      expect(normalizeTerminalThemeId(id)).toBe(id);
      expect(getTerminalThemePreset(id).id).toBe(id);
    }
    expect(getTerminalThemePreset('dracula').colors[4]).toBe('#bd93f9');
    expect(getTerminalThemePreset('solarized-light').background).toBe('#fdf6e3');
    expect(normalizeTerminalThemeId('retired-theme')).toBe(DEFAULT_TERMINAL_THEME_ID);
  });

  it('meets readable default and selection contrast for every public preset', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);

    for (const preset of TERMINAL_THEME_OPTIONS) {
      expect(contrastRatio(preset.foreground, preset.background)).toBeGreaterThanOrEqual(4.5);

      if (!preset.selection) {
        throw new Error(`${preset.id} must define a selection color`);
      }
      const selectedBackground = compositeColor(preset.selection, preset.background);
      const selectedForeground = preset.selectionForeground ?? preset.foreground;
      expect(contrastRatio(selectedForeground, selectedBackground)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
