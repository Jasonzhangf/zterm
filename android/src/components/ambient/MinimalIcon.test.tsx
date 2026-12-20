// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MINIMAL_ICON_CATALOG, MINIMAL_ICON_SPECS } from '@zterm/shared/ui/minimal-icons';
import { MinimalIcon } from './MinimalIcon';

describe('MinimalIcon & MINIMAL_ICON_CATALOG', () => {
  it('maintains a strict 1-to-1 bijection between specs and catalog entries', () => {
    const specNames = Object.keys(MINIMAL_ICON_SPECS).sort();
    const catalogNames = MINIMAL_ICON_CATALOG.map((entry) => entry.name);
    expect(new Set(catalogNames).size).toBe(catalogNames.length);
    expect([...catalogNames].sort()).toEqual(specNames);
  });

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

  it('renders every catalog icon with data-icon and borderless 24x24 viewBox', () => {
    for (const entry of MINIMAL_ICON_CATALOG) {
      const { container, unmount } = render(<MinimalIcon name={entry.name} />);
      const svg = container.querySelector('svg');
      expect(svg, `svg missing for "${entry.name}"`).toBeTruthy();
      expect(svg?.getAttribute('data-icon')).toBe(entry.name);
      expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
      unmount();
    }
  });
});
