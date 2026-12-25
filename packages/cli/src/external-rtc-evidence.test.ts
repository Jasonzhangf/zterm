import { describe, expect, it } from 'vitest';

import {
  assertExternalRtcRelayEvidence,
  type ExternalRtcRouteDiagnostics,
} from '../test-support/external-rtc-evidence.js';

function openTurnRelayPair(): ExternalRtcRouteDiagnostics {
  return {
    stage: 'open',
    resolvedPath: 'rtc-relay',
    resolvedRelayTransport: 'turn',
    selectedIcePair: {
      local: { candidateType: 'relay' },
      remote: { candidateType: 'relay' },
    },
  };
}

describe('external RTC relay evidence gate', () => {
  it('accepts only an open TURN relay path with both candidates relay', () => {
    expect(assertExternalRtcRelayEvidence(openTurnRelayPair())).toEqual({
      stage: 'open',
      path: 'rtc-relay',
      relayTransport: 'turn',
      localCandidateType: 'relay',
      remoteCandidateType: 'relay',
    });
  });

  it.each([
    ['rejects a direct path the previous gate accepted', () => () => assertExternalRtcRelayEvidence({ ...openTurnRelayPair(), resolvedPath: 'rtc-direct', resolvedRelayTransport: 'direct', selectedIcePair: { local: { candidateType: 'host' }, remote: { candidateType: 'host' }, }, }), ],
    ['rejects a mixed relay/host pair the previous gate accepted', () => () => assertExternalRtcRelayEvidence({ ...openTurnRelayPair(), selectedIcePair: { local: { candidateType: 'relay' }, remote: { candidateType: 'host' }, }, }), ],
    ['rejects a missing selected ICE pair', () => () => assertExternalRtcRelayEvidence({ ...openTurnRelayPair(), selectedIcePair: undefined, }), ],
    ['rejects a path that is not open', () => () => assertExternalRtcRelayEvidence({ ...openTurnRelayPair(), stage: 'connecting', }), ],
    ['rejects a non-relay resolved path', () => () => assertExternalRtcRelayEvidence({ ...openTurnRelayPair(), resolvedPath: 'tailscale', resolvedRelayTransport: 'direct', selectedIcePair: { local: { candidateType: 'host' }, remote: { candidateType: 'host' }, }, }), ],
    ['rejects a relay path without TURN transport', () => () => assertExternalRtcRelayEvidence({ ...openTurnRelayPair(), resolvedRelayTransport: 'direct', }), ],
    ['rejects missing diagnostics', () => () => assertExternalRtcRelayEvidence(null), ],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toThrow(expected);
  });













});
