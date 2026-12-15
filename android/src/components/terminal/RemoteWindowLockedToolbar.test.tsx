// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RemoteWindowLockedToolbar } from './RemoteWindowLockedToolbar';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each(['布局', '目标'])('keeps %s inside the top half of its own pane on a touch drag', name => {
  const toggle = vi.fn();
  const panel = (open: 'layout' | 'target' | null) => (
    <div data-testid="remote-window-locked-overlay">
      <RemoteWindowLockedToolbar mode="fullscreen" openCorner={open} onToggleCorner={toggle}
        activeTitle="A" appSwitchContent={null} appSwitchOpen={open === 'target'} dragHandleProps={{}}
        gestureGuide="" inputMode="touch" inputSupported moreContent={() => null}
        moreOpen={false} screenshotBusy={false} screenshotButtonStyle={{}} streamStatusText=""
        targetKindLabel="" onClose={vi.fn()} onFullscreen={vi.fn()} onRequestKeyboard={vi.fn()}
        onScreenshot={vi.fn()} onShrink={vi.fn()} onToggleAppSwitch={toggle} onToggleInputMode={vi.fn()}
        onToggleMore={vi.fn()} deviceError={false} onPictureAction={vi.fn()} />
    </div>
  );
  const { rerender } = render(panel(null));
  const host = screen.getByTestId('remote-window-locked-overlay');
  const pill = screen.getByRole('button', { name });
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 450, 390, 400));
  vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 460, 48, 48));
  fireEvent.touchStart(pill, { touches: [{ clientX: 20, clientY: 470 }] });
  fireEvent.touchMove(pill, { touches: [{ clientX: 50, clientY: 900 }] });
  fireEvent.touchEnd(pill);
  fireEvent.click(pill);
  expect(toggle).not.toHaveBeenCalled();
  expect(pill.style.translate).toBe('0 140px');
  fireEvent.touchStart(pill, { touches: [{ clientX: 20, clientY: 610 }] });
  fireEvent.touchEnd(pill);
  fireEvent.click(pill);
  expect(toggle).toHaveBeenCalledOnce();
  rerender(panel(name === '布局' ? 'layout' : 'target'));
  rerender(panel(null));
  expect(screen.getByRole('button', { name }).style.translate).toBe('');
});
