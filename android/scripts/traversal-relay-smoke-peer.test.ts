import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  TraversalIceCandidateLike,
  TraversalPeerConnectionLike,
  TraversalPlatform,
  TraversalSessionDescriptionInit,
} from '../../packages/shared/src/connection/traversal/types';
import { fixtureRemoteAddresses, restrictFixtureRtcPlatform } from './traversal-relay-smoke-peer.ts';

const remoteIpv4 = '192.0.2.20';
const remoteIpv6 = '2001:db8::20';
const local = '192.0.2.10';
const unknown = '198.51.100.20';
const blocked = ['127.0.0.1', '::1', '::ffff:127.0.0.1', local, unknown, 'local-name.local'];
const candidate = (address: string) => `candidate:1 1 udp 2122260223 ${address} 9000 typ host`;
const sdp = (connection = '0.0.0.0', ...candidates: string[]) => [
  'v=0',
  'o=- 1 1 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  `c=IN IP4 ${connection}`,
  'a=sctp-port:5000',
  ...candidates.map((address) => 'a=' + candidate(address)),
  '',
].join('\r\n');

function fixturePeer() {
  const descriptions: TraversalSessionDescriptionInit[] = [];
  const candidates: TraversalIceCandidateLike[] = [];
  const unexpected = () => { throw new Error('This test must not start a network connection'); };
  const peer: TraversalPeerConnectionLike = {
    remoteDescription: null,
    connectionState: 'new',
    onicecandidate: null,
    onconnectionstatechange: null,
    createDataChannel: unexpected,
    createOffer: unexpected,
    setLocalDescription: unexpected,
    setRemoteDescription: async (description) => { descriptions.push(description); },
    addIceCandidate: async (ice) => { candidates.push(ice); },
    getStats: unexpected,
    close: () => {},
  };
  const rawPlatform: TraversalPlatform = {
    createWebSocket: unexpected,
    createPeerConnection: () => peer,
    createSessionDescription: (description) => ({ ...description, sdp: description.sdp ?? '' }),
    createIceCandidate: (ice) => ice,
    timers: { setTimeout: unexpected, clearTimeout: unexpected },
  };
  const verified = fixtureRemoteAddresses(
    [remoteIpv4, '2001:0db8:0:0:0:0:0:20', local, '127.0.0.1', '::1', '::ffff:127.0.0.1'],
    [local],
  );
  const platform = restrictFixtureRtcPlatform(rawPlatform, verified);
  const remotePeer = platform.createPeerConnection({ iceServers: [], iceTransportPolicy: 'all' });
  return {
    descriptions,
    candidates,
    applyAnswer: async (answer: string) => {
      await remotePeer.setRemoteDescription(platform.createSessionDescription({ type: 'answer', sdp: answer }));
    },
    addRemoteCandidate: async (address: string) => {
      await remotePeer.addIceCandidate(platform.createIceCandidate({ candidate: candidate(address), address: remoteIpv4 }));
    },
  };
}

test('only verified remote interface addresses reach WebRTC through SDP and trickle ICE', async () => {
  const peer = fixturePeer();
  const answer = sdp('0.0.0.0', remoteIpv4, remoteIpv6, ...blocked)
    + 'A=' + candidate(unknown).toUpperCase() + '\r\n';
  await peer.applyAnswer(answer);
  for (const address of [remoteIpv4, remoteIpv6, ...blocked]) await peer.addRemoteCandidate(address);
  assert.equal(peer.descriptions[0].sdp, sdp('0.0.0.0', remoteIpv4, remoteIpv6));
  assert.deepEqual(peer.candidates.map((ice) => ice.candidate), [candidate(remoteIpv4), candidate(remoteIpv6)]);
});

test('an unverified SDP connection address is rejected before reaching WebRTC', async () => {
  const peer = fixturePeer();
  await assert.rejects(peer.applyAnswer(sdp(unknown)), /unverified SDP connection address/);
  assert.deepEqual(peer.descriptions, []);
});
