// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalCornerActions } from './TerminalCornerActions';

afterEach(cleanup);

describe('TerminalCornerActions', () => {
  it('renders only bottom-left tools and bottom-right input corners without legacy top corners', () => {
    render(
      <TerminalCornerActions
        onOpenTools={vi.fn()}
        onOpenFileBrowser={vi.fn()}
        onToggleKeyboard={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: '工具' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '输入' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '布局' })).toBeNull();
    expect(screen.queryByRole('button', { name: '目标' })).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('keeps the tools menu open when pointerdown occurs inside portalled editors or hub drawers', () => {
    render(
      <TerminalCornerActions
        onOpenTools={vi.fn()}
        onOpenFileBrowser={vi.fn()}
        onToggleKeyboard={vi.fn()}
        toolsContent={<div data-testid="corner-tools-inner">panel</div>}
      />,
    );

    const toolsBtn = screen.getByRole('button', { name: '工具' });
    fireEvent.click(toolsBtn);
    expect(toolsBtn.getAttribute('aria-expanded')).toBe('true');

    for (const testId of [
      'remote-window-shortcut-editor-overlay',
      'shortcut-editor-overlay',
      'quick-action-editor-overlay',
      'android-clipboard-hub-drawer',
      'android-file-hub-drawer',
    ]) {
      const overlay = document.createElement('div');
      overlay.setAttribute('data-testid', testId);
      const child = document.createElement('button');
      overlay.appendChild(child);
      document.body.appendChild(overlay);
      try {
        fireEvent.pointerDown(child);
        expect(toolsBtn.getAttribute('aria-expanded')).toBe('true');
      } finally {
        overlay.remove();
      }
    }

    const outside = document.createElement('div');
    document.body.appendChild(outside);
    try {
      fireEvent.pointerDown(outside);
      expect(toolsBtn.getAttribute('aria-expanded')).toBe('false');
    } finally {
      outside.remove();
    }
  });
});
