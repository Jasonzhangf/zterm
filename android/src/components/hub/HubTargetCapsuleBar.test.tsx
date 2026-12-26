// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HubTargetCapsuleBar } from './HubTargetCapsuleBar';

describe('HubTargetCapsuleBar', () => {
  afterEach(() => cleanup());

  it('highlights the last used target and dispatches 1-tap selection', () => {
    const onSelectTarget = vi.fn();
    const onCancel = vi.fn();
    render(
      <HubTargetCapsuleBar
        targets={[
          { id: 'all', label: '全部设备' },
          { id: 'MacStudio', label: 'MacStudio' },
          { id: 'Phone', label: 'Phone' },
        ]}
        lastTargetId="MacStudio"
        onSelectTarget={onSelectTarget}
        onCancel={onCancel}
      />,
    );

    const lastBtn = screen.getByTestId('hub-target-capsule-MacStudio');
    expect(lastBtn.getAttribute('data-last-target')).toBe('true');
    expect(lastBtn.textContent).toContain('上次');

    fireEvent.click(screen.getByTestId('hub-target-capsule-all'));
    expect(onSelectTarget).toHaveBeenCalledWith('all');

    fireEvent.click(screen.getByTestId('hub-target-capsule-bar-cancel'));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
