// @policy-table
import { useEffect, useState } from 'react';
import type { TerminalShellSkin } from './bridge-settings';

export type EffectiveTerminalShellSkin = 'light' | 'black';

export const CONTROL_DEPTH_OPTIONS = [
  { id: 'flat', label: '平面', description: '以边框和底色区分状态' },
  { id: 'raised', label: '立体', description: '使用高光和按压阴影' },
] as const;

export function resolveEffectiveTerminalShellSkin(
  skin: TerminalShellSkin | undefined,
  date: Date = new Date(),
): EffectiveTerminalShellSkin {
return (skin === 'black' || skin === 'light') ? (() => {
    return skin as EffectiveTerminalShellSkin;
  })() : (skin === 'blue') ? (() => {
    return 'black' as const;
  })() : (() => {
const hour = date.getHours() + date.getMinutes() / 60;
return hour >= 6 && hour < 18 ? 'light' : 'black';
})();
}

export function resolveNextTerminalShellBoundaryDelayMs(date: Date = new Date()) {
  const nextBoundary = new Date(date.getTime());
  nextBoundary.setSeconds(0, 0);
  const hour = date.getHours() + date.getMinutes() / 60;
  ((hour < 6) ? (() => {
    nextBoundary.setHours(6, 0, 0, 0);
  })() : (() => { ((hour < 18) ? (() => {
    nextBoundary.setHours(18, 0, 0, 0);
  })() : (() => {
    nextBoundary.setDate(nextBoundary.getDate() + 1);
    nextBoundary.setHours(6, 0, 0, 0);
  })()); })());
  return Math.max(1, nextBoundary.getTime() - date.getTime());
}

export function useEffectiveTerminalShellSkin(skin: string | undefined): EffectiveTerminalShellSkin {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
return (skin !== 'auto' && skin !== undefined) ? (() => { return; })() : (() => {
let timer: number;
const refresh = () => {
      window.clearTimeout(timer);
      const current = new Date();
      setNow(current);
      timer = window.setTimeout(refresh, resolveNextTerminalShellBoundaryDelayMs(current) + 50);
    };
refresh();
document.addEventListener('visibilitychange', refresh);
return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
})();
}, [skin]);
  return resolveEffectiveTerminalShellSkin(skin as TerminalShellSkin | undefined, now);
}

export function resolveTerminalRendererThemeForSkin(
  terminalThemeId: string | undefined,
  effectiveSkin: EffectiveTerminalShellSkin,
) {
return (terminalThemeId && terminalThemeId !== 'default' && terminalThemeId !== 'classic-dark') ? (() => {
    return terminalThemeId;
  })() : (effectiveSkin === 'light') ? (() => {
    return 'tabby-pencil-light';
  })() : (() => {
return 'one-dark';
})();
}
