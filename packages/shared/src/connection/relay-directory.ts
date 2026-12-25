// @policy-table
/**
 * Thin boundary shell for the relay directory control-plane wire types.
 *
 * Every validation, normalization and app-id filtering rule lives in the pure
 * Rust circuit module `rust/crates/zterm-network/src/relay_directory.rs`
 * (`net.relay_dir.*`) and is executed synchronously through the zero-import
 * `network_wasm` runtime. This file only declares wire types and marshals JSON.
 */

import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export interface RelayPresence {
  connected: boolean;
  lastSeenAt: string;
}

export type RelayEndpointCandidateKind =
  | 'lan'
  | 'rtc-direct'
  | 'tailscale'
  | 'ipv6'
  | 'ipv4'
  | 'relay-rtc';

export interface RelayEndpointCandidate {
  id: string;
  kind: RelayEndpointCandidateKind;
  host?: string;
  port?: number;
  wsUrl?: string;
  relayHostId?: string;
  authToken?: string;
  authRequired: boolean;
  lastSeenAt: string;
}

export interface RelayTmuxSessionSnapshot {
  name: string;
  backend?: import('./protocol').TerminalBackendKind;
  stableId?: string;
  cwd?: string;
  title?: string;
  /**
   * Read-only Collab projection published by the daemon. The client treats
   * absence as unclassified and never infers a role from the session name.
   */
  collab?: {
    role: 'ceo' | 'master' | 'worker';
    displayName: string;
    agentState?: string;
  };
  updatedAt: string;
}

export type RelayRegisteredAppStatus = 'online' | 'busy' | 'degraded' | 'offline';

export type AndroidHostTier = 'standard' | 'shizuku-adb' | 'root';

export interface AndroidHostCapabilityMetadata {
  hostTier: AndroidHostTier;
  apiLevel: number;
  unlockSupported: boolean;
  privacyScreenOffSupported: boolean;
  rootModuleInstalled: boolean;
  shellBackends: string[];
  fullFsEnabled: boolean;
}

export interface RelayRegisteredApp {
  appId: string;
  instanceId: string;
  version: string;
  protocolVersion: number;
  status: RelayRegisteredAppStatus;
  capabilities: string[];
  metadata?: Record<string, unknown>;
  updatedAt: string;
}

export interface RelayDirectoryDaemon {
  hostId: string;
  version: string;
  presence: RelayPresence;
  endpoints: RelayEndpointCandidate[];
  sessions: RelayTmuxSessionSnapshot[];
  apps?: RelayRegisteredApp[];
  lastPublishedAt: string;
}

export interface RelayDirectoryDevice {
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  client: RelayPresence;
  daemon: RelayDirectoryDaemon | null;
}

export interface RelayAccountDirectory {
  schemaVersion: 1;
  user: {
    id: string;
    username: string;
  };
  devices: RelayDirectoryDevice[];
  updatedAt: string;
}

export interface RelayDirectoryUpdatePayload {
  endpoints?: RelayEndpointCandidate[];
  sessions?: RelayTmuxSessionSnapshot[];
  apps?: RelayRegisteredApp[];
  publishedAt?: string;
}

interface RelayUpdateValidationOutcome {
  ok: boolean;
  error?: string;
}

export function validateRelayDirectoryUpdatePayload(
  value: unknown,
): value is RelayDirectoryUpdatePayload {
const outcome = evalNetworkWasm<{ value: unknown }, RelayUpdateValidationOutcome>(
    'relay_validate_update',
    { value: value ?? null },
  );
return (!outcome.ok) ? (() => {
    throw new Error(outcome.error ?? 'relay directory update is invalid');
  })() : (() => {
return true;
})();
}

export function normalizeRelayEndpointCandidates(
  input: unknown,
  now: string,
): RelayEndpointCandidate[] {
  return evalNetworkWasm<{ input: unknown; now: string }, RelayEndpointCandidate[]>(
    'relay_normalize_endpoints',
    { input: input ?? null, now },
  );
}

export function normalizeRelayTmuxSessionSnapshots(
  input: unknown,
  now: string,
): RelayTmuxSessionSnapshot[] {
  return evalNetworkWasm<{ input: unknown; now: string }, RelayTmuxSessionSnapshot[]>(
    'relay_normalize_sessions',
    { input: input ?? null, now },
  );
}

export function normalizeRelayRegisteredApps(
  input: unknown,
  now: string,
): RelayRegisteredApp[] {
  return evalNetworkWasm<{ input: unknown; now: string }, RelayRegisteredApp[]>(
    'relay_normalize_apps',
    { input: input ?? null, now },
  );
}

export function filterRelayDirectoryByAppId(
  directory: RelayAccountDirectory,
  appId?: string | null,
): RelayAccountDirectory {
  const outcome = evalNetworkWasm<
    { directory: RelayAccountDirectory; appId: string | null },
    { directory: RelayAccountDirectory }
  >('relay_filter_directory', { directory, appId: appId ?? null });
  return outcome.directory;
}
