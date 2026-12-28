// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceBackController } from '../App';
import { dispatchWorkspaceEditorBack } from '../hooks/useWorkspaceEditorBack';

afterEach(cleanup);

describe('WorkspaceBackController priority guard', () => {
  it('dismisses overlays before editor back and only requests exit confirmation when nothing is open', () => {
    const onDismissOverlay = vi.fn();
    const onEditorBack = vi.fn();
    const onExit = vi.fn();

    const view = render(
      <WorkspaceBackController
        picking={false}
        editorOpen
        hasOverlayToDismiss
        onDismissOverlay={onDismissOverlay}
        onEditorBack={onEditorBack}
        onExit={onExit}
      />,
    );

    act(() => { expect(dispatchWorkspaceEditorBack()).toBe(true); });
    expect(onDismissOverlay).toHaveBeenCalledTimes(1);
    expect(onEditorBack).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();

    view.rerender(
      <WorkspaceBackController
        picking={false}
        editorOpen
        hasOverlayToDismiss={false}
        onDismissOverlay={onDismissOverlay}
        onEditorBack={onEditorBack}
        onExit={onExit}
      />,
    );
    act(() => { expect(dispatchWorkspaceEditorBack()).toBe(true); });
    expect(onEditorBack).toHaveBeenCalledTimes(1);
    expect(onExit).not.toHaveBeenCalled();

    view.rerender(
      <WorkspaceBackController
        picking={false}
        editorOpen={false}
        hasOverlayToDismiss={false}
        onDismissOverlay={onDismissOverlay}
        onEditorBack={onEditorBack}
        onExit={onExit}
      />,
    );
    act(() => { expect(dispatchWorkspaceEditorBack()).toBe(true); });
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
