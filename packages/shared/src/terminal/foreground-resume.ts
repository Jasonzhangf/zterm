/**
 * foreground-resume.ts — Thin WASM bridge to `zterm-terminal` foreground resume chips.
 *
 * Determines whether a foreground resume should trigger active session refresh.
 * Platform-agnostic: no dependency on Capacitor, DOM, or Android types.
 */

import { evalTerminalWasm } from './zterm-terminal-wasm';

export interface ForegroundResumeState {
  wasHidden: boolean;
  lastResumeAt: number;
}

export function createForegroundResumeState(): ForegroundResumeState {
  return evalTerminalWasm<
    { prev: ForegroundResumeState | null; mark: 'create' | 'hidden' | 'visible' },
    ForegroundResumeState
  >('terminal_foreground_state', { prev: null, mark: 'create' });
}

export function markHidden(state: ForegroundResumeState): ForegroundResumeState {
  return evalTerminalWasm<
    { prev: ForegroundResumeState; mark: 'create' | 'hidden' | 'visible' },
    ForegroundResumeState
  >('terminal_foreground_state', { prev: state, mark: 'hidden' });
}

export function markVisible(state: ForegroundResumeState): ForegroundResumeState {
  return evalTerminalWasm<
    { prev: ForegroundResumeState; mark: 'create' | 'hidden' | 'visible' },
    ForegroundResumeState
  >('terminal_foreground_state', { prev: state, mark: 'visible' });
}

export interface ForegroundResumeDecision {
  shouldResume: boolean;
  skipReason?: 'no-sessions' | 'debounced' | 'no-active-session' | 'not-hidden';
}

/**
 * Pure decision: should we trigger a foreground resume?
 *
 * @param now - current timestamp in ms
 * @param lastResumeAt - last resume timestamp in ms
 * @param debounceMs - minimum interval between resumes (default 800)
 * @param wasHidden - whether the app was hidden before becoming visible
 * @param hasSessions - whether there are any sessions to resume
 * @param hasActiveSession - whether there is an active session
 */
export function shouldResumeForeground(
  now: number,
  lastResumeAt: number,
  debounceMs: number,
  wasHidden: boolean,
  hasSessions: boolean,
  hasActiveSession: boolean,
): ForegroundResumeDecision {
  return evalTerminalWasm<
    {
      now: number;
      lastResumeAt: number;
      debounceMs: number;
      wasHidden: boolean;
      hasSessions: boolean;
      hasActiveSession: boolean;
    },
    ForegroundResumeDecision
  >('terminal_foreground_resume', {
    now,
    lastResumeAt,
    debounceMs,
    wasHidden,
    hasSessions,
    hasActiveSession,
  });
}