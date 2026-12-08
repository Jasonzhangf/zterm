import { isIP } from 'node:net';
import type { TraversalPlatform } from '../../packages/shared/src/connection/traversal/types';

export function numericAddress(value: string) {
  const address = value.replace(/^\[|\]$/g, '').split('%')[0];
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6) return '';
  const canonical = new URL('http://[' + address + ']').hostname.slice(1, -1);
  const mapped = canonical.match(/^::ffff:([0-9a-f]+):([0-9a-f]+)$/);
  if (!mapped) return canonical;
  return mapped.slice(1).flatMap((part) => {
    const word = Number.parseInt(part, 16);
    return [word >> 8, word & 255];
  }).join('.');
}

export function fixtureRemoteAddresses(remote: Iterable<string>, local: Iterable<string>) {
  const localAddresses = new Set(Array.from(local, numericAddress));
  return new Set(Array.from(remote, numericAddress).filter((address) =>
    address && !address.startsWith('127.') && address !== '::1' && address !== '::'
      && address !== '0.0.0.0' && !localAddresses.has(address)));
}

export function restrictFixtureRtcPlatform(
  platform: TraversalPlatform,
  verifiedAddresses: ReadonlySet<string>,
): TraversalPlatform {
  const isVerifiedCandidate = (candidate?: string) => {
    if (typeof candidate !== 'string' || /[\r\n]/.test(candidate)) return false;
    // ICE uses the fifth field as the transport address. Ignore any address hint in the JSON envelope.
    const fields = candidate.trim().split(/[ \t]+/);
    return fields[0].toLowerCase().startsWith('candidate:') && fields[6]?.toLowerCase() === 'typ'
      && verifiedAddresses.has(numericAddress(fields[4] ?? ''));
  };
  return {
    ...platform,
    createSessionDescription(init) {
      const sdp = init.sdp?.split(/\r\n|[\r\n]/).filter((line) => {
        const field = line.trimStart().toLowerCase();
        if (field.startsWith('a=candidate:')) return isVerifiedCandidate(line.trimStart().slice(2));
        // This data-only smoke negotiates its own ICE pair and has no RTCP transport.
        if (field.startsWith('a=remote-candidates:') || field.startsWith('a=rtcp:')) return false;
        if (field.startsWith('c=')) {
          const [network, family, address] = line.trimStart().slice(2).trim().split(/[ \t]+/);
          const placeholder = family === 'IP4' ? '0.0.0.0' : '::';
          if (network !== 'IN' || !['IP4', 'IP6'].includes(family)
              || (address !== placeholder && !verifiedAddresses.has(numericAddress(address ?? '')))) {
            throw new Error('RTC fixture received an unverified SDP connection address');
          }
        }
        return true;
      }).join('\r\n');
      return platform.createSessionDescription({ ...init, sdp });
    },
    // Keep trickle candidates as data until the guard can decide whether to materialize them.
    createIceCandidate: (init) => init,
    createPeerConnection(config) {
      const peer = platform.createPeerConnection(config);
      const addIceCandidate = peer.addIceCandidate.bind(peer);
      peer.addIceCandidate = async ({ candidate, sdpMid, sdpMLineIndex, usernameFragment }) => {
        if (isVerifiedCandidate(candidate)) {
          await addIceCandidate(platform.createIceCandidate({ candidate, sdpMid, sdpMLineIndex, usernameFragment }));
        }
      };
      return peer;
    },
  };
}
