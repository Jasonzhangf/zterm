import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DESIGN_TOKENS } from '@zterm/shared/react/design-tokens';

function hexToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * hexToLinear(r) + 0.7152 * hexToLinear(g) + 0.0722 * hexToLinear(b);
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const REPO_ROOT = resolve(__dirname, '../../../..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

describe('cross-platform Light/Dark contrast and hub theme consistency', () => {
  it('enforces WCAG AA contrast on DESIGN_TOKENS dark and light surfaces', () => {
    for (const skin of ['dark', 'light'] as const) {
      const t = DESIGN_TOKENS[skin];
      expect(contrastRatio(t.text, t.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.text, t.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.text, t.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.text, t.selectedStrong)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.textMuted, t.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.textMuted, t.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.onPrimary, t.primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.success, t.surface)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t.danger, t.surface)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t.onPrimary, t.success)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.onPrimary, t.danger)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps Hub and QuickDrop surfaces free of raw dark-locked hexes across all platforms', () => {
    const rawLockedFiles = [
      'android/src/components/hub/HubFloatingOrb.tsx',
      'android/src/components/hub/HubTargetCapsuleBar.tsx',
      'android/src/components/hub/QuickDropChoiceModal.tsx',
      'android/src/components/hub/QuickDropToast.tsx',
      'android/src/pages/FileHubDrawer.tsx',
      'android/src/pages/ClipboardHubDrawer.tsx',
      'mac/src/components/TargetDeviceCapsuleBar.tsx',
      'mac/src/components/QuickDropActionPopover.tsx',
      'mac/src/components/UnifiedTransferHubDrawer.tsx',
      'win/src/components/WindowsFileHubPopover.tsx',
    ];
    const forbiddenRawHex = /:\s*['"]#(?:0f172a|14171a|1b1f24|252a30|2c3034|3b434c|eceef0|f8fafc|e2e8f0|cbd5e1|86efac|fca5a5)['"]/i;

    for (const relPath of rawLockedFiles) {
      const content = readRepoFile(relPath);
      expect(content, `${relPath} should use theme CSS vars instead of raw dark-locked hex`).not.toMatch(forbiddenRawHex);
    }
  });

  it('prevents blinding white accent buttons in dark mode and bare unstyled buttons in QuickDropChoiceModal', () => {
    const fileHub = readRepoFile('android/src/pages/FileHubDrawer.tsx');
    expect(fileHub).not.toContain('variant="accent"');
    expect(fileHub).not.toContain('variant="compact-accent"');
    expect(fileHub).not.toContain('rgba(15, 23, 42, 0.55)');

    const capsuleBar = readRepoFile('android/src/components/hub/HubTargetCapsuleBar.tsx');
    expect(capsuleBar).not.toContain("'accent'");

    const quickDrop = readRepoFile('android/src/components/hub/QuickDropChoiceModal.tsx');
    expect(quickDrop).not.toMatch(/<button\b/);

    const macApp = readRepoFile('mac/src/App.tsx');
    expect(macApp).toContain("background: 'var(--shell-panelBg)'");
    expect(macApp).toContain("color: 'var(--shell-panelText)'");

    const orbCore = readRepoFile('packages/desktop-gateway/src/hub-orb-core.ts');
    expect(orbCore).toContain('@media (prefers-color-scheme: light)');
  });
});
