// Runtime parsing helper for local-network IP facts; classification table lives in local-network-endpoints.ts.

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export interface ParsedIpv4Octets {
  readonly isV4: boolean;
  readonly o0: number;
  readonly o1: number;
}

export function parseIpv4Octets(ip: string): ParsedIpv4Octets {
  const match = IPV4_RE.exec(ip);
  if (match === null) return { isV4: false, o0: -1, o1: -1 };
  const octets = match.slice(1, 5).map((part) => Number(part));
  const valid = octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255);
  if (!valid) return { isV4: false, o0: -1, o1: -1 };
  return { isV4: true, o0: octets[0], o1: octets[1] };
}
