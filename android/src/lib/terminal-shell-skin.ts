import { useEffect, useState } from 'react';
import type { TerminalShellSkin } from './bridge-settings';

export type EffectiveTerminalShellSkin = 'light' | 'black';

function readSystemColorSchemePreference(): EffectiveTerminalShellSkin | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  if (window.matchMedia('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'black';
  }
  return null;
}

export function resolveEffectiveTerminalShellSkin(
  skin: TerminalShellSkin | undefined,
  date: Date = new Date(),
): EffectiveTerminalShellSkin {
if ((skin === 'black' || skin === 'light')) return skin as EffectiveTerminalShellSkin;
if ((skin === 'blue')) return 'black' as const;
const systemPref = readSystemColorSchemePreference();
if (systemPref !== null) return systemPref;
const hour = date.getHours() + date.getMinutes() / 60;
return hour >= 6 && hour < 18 ? 'light' : 'black';
}

export function resolveNextTerminalShellBoundaryDelayMs(date: Date = new Date()) {
  const nextBoundary = new Date(date.getTime());
  nextBoundary.setSeconds(0, 0);
  const hour = date.getHours() + date.getMinutes() / 60;
    if ((hour < 6)) nextBoundary.setHours(6, 0, 0, 0);
  else if ((hour < 18)) nextBoundary.setHours(18, 0, 0, 0);
    else {
      nextBoundary.setDate(nextBoundary.getDate() + 1);
      nextBoundary.setHours(6, 0, 0, 0);
    }
  return Math.max(1, nextBoundary.getTime() - date.getTime());
}

export function useEffectiveTerminalShellSkin(skin: string | undefined): EffectiveTerminalShellSkin {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
if ((skin !== 'auto' && skin !== undefined)) return undefined;
let timer: number;
const refresh = () => {
      window.clearTimeout(timer);
      const current = new Date();
      setNow(current);
      timer = window.setTimeout(refresh, resolveNextTerminalShellBoundaryDelayMs(current) + 50);
    };
refresh();
document.addEventListener('visibilitychange', refresh);
const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: light)')
  : null;
const onSchemeChange = () => setNow(new Date());
mql?.addEventListener?.('change', onSchemeChange);
return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      mql?.removeEventListener?.('change', onSchemeChange);
    };
}, [skin]);
  return resolveEffectiveTerminalShellSkin(skin as TerminalShellSkin | undefined, now);
}

export function resolveTerminalRendererThemeForSkin(
  terminalThemeId: string | undefined,
  effectiveSkin: EffectiveTerminalShellSkin,
) {
return (terminalThemeId && terminalThemeId !== 'default' && terminalThemeId !== 'classic-dark') ? (terminalThemeId) : (effectiveSkin === 'light') ? ('tabby-pencil-light') : ('one-dark');
}
