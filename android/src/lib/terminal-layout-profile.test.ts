import { describe, expect, it } from 'vitest';
import { getTerminalSessionGroupLayoutLabel } from './terminal-layout-profile';

describe('terminal-layout-profile', () => {
  it('projects stable Chinese labels without changing layout mode ids', () => {
    expect(getTerminalSessionGroupLayoutLabel('auto')).toBe('自动');
    expect(getTerminalSessionGroupLayoutLabel('horizontal')).toBe('左右布局');
    expect(getTerminalSessionGroupLayoutLabel('vertical')).toBe('上下布局');
  });
});
