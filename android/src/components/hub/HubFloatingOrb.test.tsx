// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HubFloatingOrb } from './HubFloatingOrb';

describe('HubFloatingOrb', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('opens hub on tap and ingests dropped files/images on drag-drop', () => {
    const onOpenHub = vi.fn();
    const onDropFiles = vi.fn();
    render(<HubFloatingOrb onOpenHub={onOpenHub} onDropFiles={onDropFiles} badgeCount={3} />);

    const orb = screen.getByTestId('hub-floating-orb');
    fireEvent.click(orb);
    expect(onOpenHub).toHaveBeenCalledTimes(1);

    const file = new File(['hello'], 'photo.png', { type: 'image/png' });
    fireEvent.dragOver(orb);
    expect(orb.getAttribute('data-drag-hover')).toBe('true');
    fireEvent.drop(orb, { dataTransfer: { files: [file] } });
    expect(orb.getAttribute('data-drag-hover')).toBeNull();
    expect(onDropFiles).toHaveBeenCalledWith([file]);
  });
});
