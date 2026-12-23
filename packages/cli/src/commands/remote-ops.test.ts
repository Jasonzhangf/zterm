import { describe, expect, it } from 'vitest';
import { parseTimeoutDurationMs, parseTtlDurationMs } from './remote-ops.js';

describe('remote ops duration parsing delegates to cli_hub TTL chip', () => {
  it('parses TTL aliases, default minutes, explicit units, and invalid values', () => {
    expect(parseTtlDurationMs('touch')).toBeUndefined();
    expect(parseTtlDurationMs(' renew ')).toBeUndefined();
    expect(parseTtlDurationMs('')).toBeUndefined();
    expect(parseTtlDurationMs('0')).toBe(0);
    expect(parseTtlDurationMs('none')).toBe(0);
    expect(parseTtlDurationMs('never')).toBe(0);
    expect(parseTtlDurationMs('persistent')).toBe(0);
    expect(parseTtlDurationMs('30')).toBe(1_800_000);
    expect(parseTtlDurationMs('30m')).toBe(1_800_000);
    expect(parseTtlDurationMs('2h')).toBe(7_200_000);
    expect(parseTtlDurationMs('1d')).toBe(86_400_000);
    expect(parseTtlDurationMs('600s')).toBe(600_000);
    expect(parseTtlDurationMs('600ms')).toBe(600);
    expect(() => parseTtlDurationMs('bad')).toThrow('无效的 TTL 时长 "bad"');
  });

  it('parses timeout durations in milliseconds and rejects zero/negative/invalid values', () => {
    expect(parseTimeoutDurationMs('500')).toBe(500);
    expect(parseTimeoutDurationMs('600ms')).toBe(600);
    expect(parseTimeoutDurationMs('2s')).toBe(2_000);
    expect(parseTimeoutDurationMs('2m')).toBe(120_000);
    expect(parseTimeoutDurationMs('0')).toBeUndefined();
    expect(parseTimeoutDurationMs('-1')).toBeUndefined();
    expect(parseTimeoutDurationMs('bad')).toBeUndefined();
    expect(parseTimeoutDurationMs('')).toBeUndefined();
  });
});
