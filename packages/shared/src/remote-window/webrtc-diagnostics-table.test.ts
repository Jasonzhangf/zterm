import { describe, expect, it } from 'vitest';
import {
  extractWebRtcStatsSnapshot,
  resolveActiveWebRtcCandidatePair,
  resolveWebRtcDataChannelRole,
  WEBRTC_DATA_CHANNEL_ROLE_TABLE,
  WEBRTC_STATS_REPORT_EXTRACT_TABLE,
} from './webrtc-diagnostics-table';

describe('webrtc-diagnostics-table', () => {
  it('resolves reliable and fast input data channels declaratively', () => {
    expect(Object.keys(WEBRTC_DATA_CHANNEL_ROLE_TABLE)).toEqual(['zterm-input', 'zterm-input-fast']);
    expect(resolveWebRtcDataChannelRole('zterm-input')).toEqual({
      label: 'zterm-input',
      slot: 'reliableInput',
      openEventType: 'RELIABLE_DC_OPENED',
    });
    expect(resolveWebRtcDataChannelRole('zterm-input-fast')?.slot).toBe('fastInput');
    expect(resolveWebRtcDataChannelRole('unknown')).toBeNull();
  });

  it('extracts video inbound-rtp, transport, and active candidate-pair via table rules', () => {
    expect(WEBRTC_STATS_REPORT_EXTRACT_TABLE.length).toBe(5);
    const reports = [
      { id: 'in1', type: 'inbound-rtp', kind: 'video', bytesReceived: 120000, packetsLost: 2, packetsReceived: 98, freezeCount: 1, pliCount: 3, framesDecoded: 145, framesPerSecond: 59.6, frameWidth: 1800, frameHeight: 2000 },
      { id: 'out1', type: 'outbound-rtp', bytesSent: 4096 },
      { id: 'tr1', type: 'transport', selectedCandidatePairId: 'cp2' },
      { id: 'cp1', type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.025 },
      { id: 'cp2', type: 'candidate-pair', selected: true, state: 'succeeded', currentRoundTripTime: 0.012, localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
      { id: 'lc1', type: 'local-candidate', ip: '192.168.1.10', candidateType: 'host' },
    ];
    const snap = extractWebRtcStatsSnapshot(reports);
    expect(snap.bytesRecv).toBe(120000);
    expect(snap.bytesSent).toBe(4096);
    expect(snap.framesDecoded).toBe(145);
    expect(snap.fps).toBe(60);
    expect(snap.width).toBe(1800);
    expect(snap.height).toBe(2000);
    const active = resolveActiveWebRtcCandidatePair(snap);
    expect(active?.id).toBe('cp2');
    expect(active?.currentRoundTripTime).toBe(0.012);
    expect(snap.candidates.get('lc1')?.candidateType).toBe('host');
  });
});
