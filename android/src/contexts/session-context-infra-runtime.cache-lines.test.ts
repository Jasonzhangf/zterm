import { describe, expect, it } from 'vitest';
import { resolveSessionCacheLinesRuntime } from './session-context-infra-runtime';

describe('resolveSessionCacheLinesRuntime terminal cache lines', () => {
  const options = (terminalCacheLines: number, rows: number | null = 24) =>
    resolveSessionCacheLinesRuntime({ rows, terminalCacheLines, defaultRows: 24 });

  it('keeps the configured cache lines instead of capping at the default', () => {
    expect(options(6000)).toBe(6000);
    expect(options(3000)).toBe(3000);
  });

  it('keeps a value between the default and the three screen floor', () => {
    expect(options(500)).toBe(500);
  });

  it('floors small values at three visible screens', () => {
    expect(options(100)).toBe(100);
    expect(options(50)).toBe(72);
    expect(options(72)).toBe(72);
  });

  it('falls back to three screens for invalid or missing rows and cache lines', () => {
    expect(options(6000, null)).toBe(6000);
    expect(options(0)).toBe(72);
    expect(options(Number.NaN)).toBe(72);
  });
});
