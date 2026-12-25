// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MINIMAL_ICON_SPECS } from '@zterm/shared/ui/minimal-icons';
import { MinimalIcon } from './MinimalIcon';

describe('MinimalIcon', () => {

  it('defines non-empty flat borderless SVG primitives for every icon', () => {
    for (const [name, spec] of Object.entries(MINIMAL_ICON_SPECS)) {
      const count =
        spec.paths.length +
        (spec.filledPaths?.length ?? 0) +
        (spec.circles?.length ?? 0) +
        (spec.rects?.length ?? 0);
      expect(count, `icon "${name}" must contain at least one primitive`).toBeGreaterThan(0);
      for (const d of [...spec.paths, ...(spec.filledPaths ?? [])]) {
        expect(d.trim().startsWith('M'), `icon "${name}" path must start with M`).toBe(true);
      }
      for (const r of spec.rects ?? []) {
        expect(r.width, `icon "${name}" rect width`).toBeGreaterThan(0);
        expect(r.height, `icon "${name}" rect height`).toBeGreaterThan(0);
      }
      for (const c of spec.circles ?? []) {
        expect(c.r, `icon "${name}" circle radius`).toBeGreaterThan(0);
      }
    }
  });

  it('renders every icon spec with data-icon and borderless 24x24 viewBox', () => {
    for (const name of Object.keys(MINIMAL_ICON_SPECS)) {
      const { container, unmount } = render(<MinimalIcon name={name as keyof typeof MINIMAL_ICON_SPECS} />);
      const svg = container.querySelector('svg');
      expect(svg, `svg missing for "${name}"`).toBeTruthy();
      expect(svg?.getAttribute('data-icon')).toBe(name);
      expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
      unmount();
    }
  });
});
