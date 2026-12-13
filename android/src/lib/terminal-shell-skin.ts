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
  if (skin === 'black' || skin === 'light') {
    return skin;
  }
  if (skin === 'blue') {
    return 'black';
  }
  const hour = date.getHours() + date.getMinutes() / 60;
  return hour >= 6 && hour < 18 ? 'light' : 'black';
}

export function resolveNextTerminalShellBoundaryDelayMs(date: Date = new Date()) {
  const nextBoundary = new Date(date.getTime());
  nextBoundary.setSeconds(0, 0);
  const hour = date.getHours() + date.getMinutes() / 60;
  if (hour < 6) {
    nextBoundary.setHours(6, 0, 0, 0);
  } else if (hour < 18) {
    nextBoundary.setHours(18, 0, 0, 0);
  } else {
    nextBoundary.setDate(nextBoundary.getDate() + 1);
    nextBoundary.setHours(6, 0, 0, 0);
  }
  return Math.max(1, nextBoundary.getTime() - date.getTime());
}

export function useEffectiveTerminalShellSkin(skin: string | undefined): EffectiveTerminalShellSkin {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (skin !== 'auto' && skin !== undefined) return;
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
  }, [skin]);
  return resolveEffectiveTerminalShellSkin(skin as TerminalShellSkin | undefined, now);
}

export function resolveTerminalRendererThemeForSkin(
  terminalThemeId: string | undefined,
  effectiveSkin: EffectiveTerminalShellSkin,
) {
  if (terminalThemeId && terminalThemeId !== 'default' && terminalThemeId !== 'classic-dark') {
    return terminalThemeId;
  }
  if (effectiveSkin === 'light') {
    return 'tabby-pencil-light';
  }
  // The black shell skin must not fall back to the pure-black classic-dark
  // canvas; one-dark keeps a graphite body that stays in the same ramp as the
  // shell chrome while preserving terminal contrast.
  return 'one-dark';
}
