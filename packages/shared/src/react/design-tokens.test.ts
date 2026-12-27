import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DESIGN_SKIN_BY_SHELL_SKIN,
  DESIGN_TOKENS,
  SHELL_ROLE_TO_DESIGN_ROLE,
  applyDesignTokens,
  designTokenCssVar,
  type DesignTokenRole,
} from './design-tokens';
import { SHELL_PALETTE, applyShellPalette } from './shell-palette';

const HEX = /^#[0-9a-f]{6}$/;
const designDoc = readFileSync(fileURLToPath(new URL('../../../../DESIGN.md', import.meta.url)), 'utf8');

function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground: string, background: string) {
  const ordered = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
  return (ordered[0] + 0.05) / (ordered[1] + 0.05);
}

function designDocSection(heading: string, nextHeading: string) {
  const start = designDoc.indexOf(heading);
  const end = designDoc.indexOf(nextHeading, start + heading.length);
  expect(start, `DESIGN.md is missing heading ${heading}`).toBeGreaterThanOrEqual(0);
  expect(end, `DESIGN.md is missing heading ${nextHeading} after ${heading}`).toBeGreaterThan(start);
  return designDoc.slice(start, end);
}

describe('design tokens', () => {
  it('defines the same lowercase hex roles for both skins', () => {
    const darkRoles = Object.keys(DESIGN_TOKENS.dark).sort();
    const lightRoles = Object.keys(DESIGN_TOKENS.light).sort();
    expect(lightRoles).toEqual(darkRoles);
    for (const skin of ['dark', 'light'] as const) {
      for (const [role, value] of Object.entries(DESIGN_TOKENS[skin])) {
        expect(value, `${skin}.${role}`).toMatch(HEX);
      }
    }
  });

  it('keeps the DESIGN.md token tables in sync with DESIGN_TOKENS', () => {
    const darkSection = designDocSection('### 3.1 暗色（dark）', '### 3.2 浅色（light）');
    const lightSection = designDocSection('### 3.2 浅色（light）', '### 3.3 对比度约束');
    for (const [role, value] of Object.entries(DESIGN_TOKENS.dark)) {
      expect(darkSection, `DESIGN.md dark table drifted for ${role}`).toContain(`| \`${role}\` | \`${value}\` |`);
    }
    for (const [role, value] of Object.entries(DESIGN_TOKENS.light)) {
      expect(lightSection, `DESIGN.md light table drifted for ${role}`).toContain(`| \`${role}\` | \`${value}\` |`);
    }
  });

  it('meets the DESIGN.md contrast contract', () => {
    for (const skin of ['dark', 'light'] as const) {
      const tokens = DESIGN_TOKENS[skin];
      for (const surface of [tokens.background, tokens.surface, tokens.selection, tokens.selectedStrong]) {
        expect(contrast(tokens.text, surface), `${skin} text on ${surface}`).toBeGreaterThanOrEqual(7);
      }
      for (const surface of [tokens.background, tokens.surface]) {
        expect(contrast(tokens.textMuted, surface), `${skin} muted on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(tokens.primary, tokens.onPrimary), `${skin} primary button`).toBeGreaterThanOrEqual(4.5);
      for (const role of ['accent', 'focus', 'success', 'warning', 'danger', 'info', 'waiting', 'neutral'] as const) {
        expect(contrast(tokens[role], tokens.background), `${skin} ${role} on background`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(tokens.background, tokens.selection), `${skin} selection visibility`).toBeGreaterThanOrEqual(1.15);
    }
  });

  it('maps every legacy shell role onto a baseline role', () => {
    for (const palette of Object.values(SHELL_PALETTE)) {
      expect(Object.keys(SHELL_ROLE_TO_DESIGN_ROLE).sort()).toEqual(Object.keys(palette).sort());
    }
    expect(DESIGN_SKIN_BY_SHELL_SKIN).toEqual({ light: 'light', black: 'dark' });
  });

  it('emits kebab-case --design-* variables for every baseline role', () => {
    expect(designTokenCssVar('textMuted')).toBe('--design-text-muted');
    expect(designTokenCssVar('surfaceRaised')).toBe('--design-surface-raised');
    expect(designTokenCssVar('selectedStrong')).toBe('--design-selected-strong');
    expect(designTokenCssVar('onPrimary')).toBe('--design-on-primary');

    const properties: Record<string, string> = {};
    const root = {
      style: {
        setProperty(name: string, value: string) {
          properties[name] = value;
        },
      },
    } as unknown as HTMLElement;
    applyDesignTokens(root, 'dark');
    expect(Object.keys(properties).sort()).toEqual(
      Object.keys(DESIGN_TOKENS.dark).map((role) => designTokenCssVar(role as DesignTokenRole)).sort(),
    );
    expect(properties['--design-background']).toBe(DESIGN_TOKENS.dark.background);
    expect(properties['--design-focus']).toBe(DESIGN_TOKENS.dark.focus);

    applyDesignTokens(root, 'light');
    expect(properties['--design-background']).toBe(DESIGN_TOKENS.light.background);
    expect(properties['--design-danger']).toBe(DESIGN_TOKENS.light.danger);
  });

  it('lets applyShellPalette write legacy --shell-* and canonical --design-* together', () => {
    const properties: Record<string, string> = {};
    const root = {
      dataset: {} as Record<string, string>,
      style: {
        colorScheme: '',
        setProperty(name: string, value: string) {
          properties[name] = value;
        },
      },
    } as unknown as HTMLElement;
    applyShellPalette(root, 'black', false);
    expect(properties['--shell-panelBg']).toBe(SHELL_PALETTE.black.panelBg);
    expect(properties['--design-background']).toBe(DESIGN_TOKENS.dark.background);
    expect(properties['--design-text']).toBe(DESIGN_TOKENS.dark.text);
    applyShellPalette(root, 'light', false);
    expect(properties['--design-background']).toBe(DESIGN_TOKENS.light.background);
  });
});