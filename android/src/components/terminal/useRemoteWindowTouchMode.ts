// @policy-pep
import { useEffect, useState } from 'react';
import { resolveShellViewportProfile, type ShellDeviceFormFactor } from '../../lib/shell-skeleton/viewport-profile';
import { isScreenOrientationSupported, ScreenOrientationPlugin } from '../../plugins/ScreenOrientationPlugin';
import type { RemoteWindowInputMode } from './remote-window-overlay-constants';

const TOUCH_POLICY = {
  phone: { touch: 'classic', mouse: 'mouse' },
  tablet: { touch: 'direct', mouse: 'mouse' },
} as const;

export type SurfaceTouchMode = 'classic' | 'direct' | 'mouse' | 'adjust';

export function useRemoteWindowTouchMode(inputMode: RemoteWindowInputMode, fullscreen: boolean, streamId: string | null) {
  const [device, setDevice] = useState<ShellDeviceFormFactor | 'pending' | 'error'>(() => {
if ((isScreenOrientationSupported())) { return 'pending' as const; } else {
return resolveShellViewportProfile({
      widthPx: window.screen.width, heightPx: window.screen.height,
    }).formFactor;
}
});
  useEffect(() => {
if ((device !== 'pending')) { return; } else {
let active = true;
void ScreenOrientationPlugin.getDeviceFormFactor().then(({ formFactor }) => {
      if ((active)) { setDevice(formFactor); }
    }, (error) => {
      console.error('Android screen classification failed', error);
      if ((active)) { setDevice('error'); }
    });
return () => { active = false; };
}
}, [device]);

  const [picture, setPicture] = useState<'operate' | 'adjust' | 'unsupported'>('operate');
  useEffect(() => { setPicture('operate'); }, [fullscreen, streamId]);
  const tablet = fullscreen && device === 'tablet';
  const mode: SurfaceTouchMode = tablet && picture === 'adjust'
    ? 'adjust'
    : TOUCH_POLICY[tablet ? 'tablet' : 'phone'][inputMode];
  return { mode, tablet, device, picture, setPicture };
}
