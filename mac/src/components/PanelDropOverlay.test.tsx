// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PanelDropOverlay } from './PanelDropOverlay';

describe('PanelDropOverlay', () => {
  afterEach(() => {
    cleanup();
  });

  it('does not render when inactive or for ignore / pane-reorder actions', () => {
    const { rerender } = render(
      <PanelDropOverlay active={false} action="paste-image" targetTitle="WeChat" />,
    );
    expect(screen.queryByTestId('zterm-panel-drop-overlay')).toBeNull();

    rerender(<PanelDropOverlay active action="ignore" targetTitle="WeChat" />);
    expect(screen.queryByTestId('zterm-panel-drop-overlay')).toBeNull();

    rerender(<PanelDropOverlay active action="pane-reorder" targetTitle="WeChat" />);
    expect(screen.queryByTestId('zterm-panel-drop-overlay')).toBeNull();
  });

  it('renders pulsing blue overlay with action attribute and badge label when active', () => {
    const { rerender } = render(
      <PanelDropOverlay active action="paste-image" targetTitle="WeChat" />,
    );
    const overlay = screen.getByTestId('zterm-panel-drop-overlay');
    expect(overlay.getAttribute('data-drop-action')).toBe('paste-image');
    expect(overlay.className).toContain('zterm-panel-drop-overlay');
    expect(overlay.textContent).toBe('松开粘贴图片到 WeChat');

    rerender(<PanelDropOverlay active action="paste-text" targetTitle="Terminal" />);
    expect(screen.getByTestId('zterm-panel-drop-overlay').getAttribute('data-drop-action')).toBe('paste-text');
    expect(screen.getByTestId('zterm-panel-drop-overlay').textContent).toBe('松开粘贴文字到 Terminal');

    rerender(
      <PanelDropOverlay active action="download-and-paste-path" targetTitle="Claude" />,
    );
    expect(screen.getByTestId('zterm-panel-drop-overlay').getAttribute('data-drop-action')).toBe(
      'download-and-paste-path',
    );
    expect(screen.getByTestId('zterm-panel-drop-overlay').textContent).toBe(
      '松开下载并贴入文件路径到 Claude',
    );

    rerender(
      <PanelDropOverlay
        active
        action="paste-text"
        targetTitle="Terminal"
        label="自定义投放提示"
      />,
    );
    expect(screen.getByTestId('zterm-panel-drop-overlay').textContent).toBe('自定义投放提示');
  });
});
