import { beforeEach, describe, expect, it } from 'vitest';
import {
  formatForegroundResumeDiagnosticsLine,
  getForegroundResumeSnapshot,
  markForegroundResumeFailed,
  markForegroundResumeFirstFrame,
  markForegroundResumeMediaState,
  markForegroundResumeStart,
  markForegroundResumeWebRtcStart,
  markForegroundResumeWsSettled,
  markForegroundResumeWsState,
  resetForegroundResumeTelemetryForTest,
  resolveForegroundResumePhaseLabel,
} from './foreground-resume-telemetry';

describe('foreground-resume-telemetry', () => {
  beforeEach(() => {
    resetForegroundResumeTelemetryForTest();
  });

  it('tracks phase transitions, local resource states, and stage durations cleanly', () => {
    expect(resolveForegroundResumePhaseLabel('probing-ws')).toBe('控制链路探测(WS)');
    expect(formatForegroundResumeDiagnosticsLine(getForegroundResumeSnapshot())).toBe('resume: idle');

    const epoch = markForegroundResumeStart('foreground-resume', 1_000);
    expect(epoch).toBe(1);
    markForegroundResumeWsState(0, { reconnecting: true, reason: 'stale-connecting', now: 1_050 });
    markForegroundResumeWsSettled({ ok: true, wsReadyState: 1, now: 1_300 });
    markForegroundResumeMediaState({
      pcState: 'disconnected',
      iceState: 'disconnected',
      dcState: 'open',
      trackState: 'live',
      trackMuted: true,
      now: 1_450,
    });
    markForegroundResumeWebRtcStart('peer-disconnected', 1_500);
    markForegroundResumeFirstFrame(2_100);

    const snapshot = getForegroundResumeSnapshot();
    expect(snapshot.phase).toBe('ready');
    expect(snapshot.waitingResource).toBe('已恢复');
    expect(snapshot.durationsMs).toEqual({
      wsProbeMs: 300,
      wsReconnectMs: 250,
      mediaDetectMs: 450,
      webrtcNegotiateMs: 600,
      firstFrameMs: 1_100,
      totalMs: 1_100,
    });
    const line = formatForegroundResumeDiagnosticsLine(snapshot);
    expect(line).toContain('local=[ws=OPEN pc=disconnected ice=disconnected dc=open track=live(muted)]');
    expect(line).toContain('ws=300ms');
    expect(line).toContain('rtc=600ms');
    expect(line).toContain('total=1100ms');
  });

  it('records terminal failure duration and reason', () => {
    markForegroundResumeStart('foreground-resume', 5_000);
    markForegroundResumeFailed('ws-timeout', 5_900);
    const snapshot = getForegroundResumeSnapshot();
    expect(snapshot.phase).toBe('failed');
    expect(snapshot.waitingResource).toBe('恢复失败');
    expect(snapshot.durationsMs.totalMs).toBe(900);
    expect(snapshot.triggerReason).toBe('ws-timeout');
  });
});
