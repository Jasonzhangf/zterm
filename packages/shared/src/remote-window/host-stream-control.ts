import { decideRow } from '../fsm/table-engine';
import type { RelayRegisteredApp } from '../connection/relay-directory';

export type HostStreamControlScope = 'group' | 'stream' | 'host';

export interface HostStreamControlOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface HostStreamControlField {
  readonly key: string;
  readonly label: string;
  readonly scope: HostStreamControlScope;
  readonly kind: 'enum' | 'toggle';
  readonly options: readonly HostStreamControlOption[];
  readonly currentValue: string | boolean | number | null;
}

export interface HostVirtualDisplayPreset {
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

export interface HostStreamControlDescriptor {
  readonly schemaVersion: number;
  readonly revision: number;
  readonly digest: string;
  readonly capabilities: readonly string[];
  readonly groupControls: readonly HostStreamControlField[];
  readonly streamControls: readonly HostStreamControlField[];
  readonly virtualDisplayPresets: readonly HostVirtualDisplayPreset[];
  readonly activeGroups?: readonly unknown[];
  readonly currentState?: Readonly<Record<string, unknown>>;
}

export interface HostStreamControlResolution {
  readonly status: 'host-authoritative' | 'awaiting-host-sync';
  readonly source: 'live-stream' | 'relay-heartbeat' | 'none';
  readonly descriptor: HostStreamControlDescriptor | null;
}

interface HostStreamControlSourceRule {
  readonly hasLiveControl: boolean;
  readonly hasRelayControl: boolean;
  readonly status: HostStreamControlResolution['status'];
  readonly source: HostStreamControlResolution['source'];
}

// @table:decisions object=HostStreamControl module=host_stream_control
export const HOST_STREAM_CONTROL_SOURCE_TABLE: readonly HostStreamControlSourceRule[] = Object.freeze([
  { hasLiveControl: true, hasRelayControl: true, status: 'host-authoritative', source: 'live-stream' },
  { hasLiveControl: true, hasRelayControl: false, status: 'host-authoritative', source: 'live-stream' },
  { hasLiveControl: false, hasRelayControl: true, status: 'host-authoritative', source: 'relay-heartbeat' },
  { hasLiveControl: false, hasRelayControl: false, status: 'awaiting-host-sync', source: 'none' },
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeControlOption(raw: unknown): HostStreamControlOption | null {
  if (!isRecord(raw)) return null;
  const value = typeof raw.value === 'string'
    ? raw.value
    : (typeof raw.value === 'number' || typeof raw.value === 'boolean' ? String(raw.value) : '');
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';
  if (!value || !label) return null;
  return {
    value,
    label,
    ...(typeof raw.description === 'string' && raw.description.trim()
      ? { description: raw.description.trim() }
      : {}),
    ...(typeof raw.disabled === 'boolean' ? { disabled: raw.disabled } : {}),
  };
}

function normalizeControlField(raw: unknown): HostStreamControlField | null {
  if (!isRecord(raw)) return null;
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';
  const scopeRaw = typeof raw.scope === 'string' ? raw.scope.trim() : '';
  const scope: HostStreamControlScope =
    scopeRaw === 'group' || scopeRaw === 'stream' || scopeRaw === 'host'
      ? scopeRaw
      : 'stream';
  const kind: 'enum' | 'toggle' = raw.kind === 'toggle' ? 'toggle' : 'enum';
  if (!key || !label) return null;
  const options = Array.isArray(raw.options)
    ? raw.options
        .map(normalizeControlOption)
        .filter((opt): opt is HostStreamControlOption => opt !== null)
    : [];
  const currentValueRaw = raw.currentValue;
  const currentValue: string | boolean | number | null =
    typeof currentValueRaw === 'string'
    || typeof currentValueRaw === 'number'
    || typeof currentValueRaw === 'boolean'
      ? currentValueRaw
      : null;
  return {
    key,
    label,
    scope,
    kind,
    options,
    currentValue,
  };
}

function normalizeVirtualDisplayPreset(raw: unknown): HostVirtualDisplayPreset | null {
  if (!isRecord(raw)) return null;
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';
  const width = typeof raw.width === 'number' && Number.isFinite(raw.width) ? Math.round(raw.width) : 0;
  const height = typeof raw.height === 'number' && Number.isFinite(raw.height) ? Math.round(raw.height) : 0;
  if (!label || width < 320 || height < 240) return null;
  return { label, width, height };
}

export function normalizeHostStreamControlDescriptor(raw: unknown): HostStreamControlDescriptor | null {
  if (!isRecord(raw)) return null;
  const schemaVersion = typeof raw.schemaVersion === 'number' && Number.isFinite(raw.schemaVersion)
    ? raw.schemaVersion
    : 0;
  if (schemaVersion < 1) return null;
  const revision = typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 0;
  const digest = typeof raw.digest === 'string' ? raw.digest.trim() : '';
  const capabilities = Array.isArray(raw.capabilities)
    ? raw.capabilities
        .map((c) => (typeof c === 'string' ? c.trim() : ''))
        .filter(Boolean)
    : [];
  const groupControls = Array.isArray(raw.groupControls)
    ? raw.groupControls
        .map(normalizeControlField)
        .filter((field): field is HostStreamControlField => field !== null)
    : [];
  const streamControls = Array.isArray(raw.streamControls)
    ? raw.streamControls
        .map(normalizeControlField)
        .filter((field): field is HostStreamControlField => field !== null)
    : [];
  const virtualDisplayPresets = Array.isArray(raw.virtualDisplayPresets)
    ? raw.virtualDisplayPresets
        .map(normalizeVirtualDisplayPreset)
        .filter((preset): preset is HostVirtualDisplayPreset => preset !== null)
    : [];
  return {
    schemaVersion,
    revision,
    digest,
    capabilities,
    groupControls,
    streamControls,
    virtualDisplayPresets,
    ...(Array.isArray(raw.activeGroups) ? { activeGroups: raw.activeGroups } : {}),
    ...(isRecord(raw.currentState) ? { currentState: raw.currentState } : {}),
  };
}

export function extractHostStreamControlFromRelayApps(
  apps: readonly RelayRegisteredApp[] | undefined | null,
): HostStreamControlDescriptor | null {
  if (!Array.isArray(apps)) return null;
  const mediaApp = apps.find((app) => app && app.appId === 'zterm-media' && app.status !== 'offline');
  if (!mediaApp || !isRecord(mediaApp.metadata)) return null;
  return normalizeHostStreamControlDescriptor(mediaApp.metadata.streamControl);
}

export function resolveHostStreamControlDescriptor(
  liveControl?: HostStreamControlDescriptor | null,
  relayHostControl?: HostStreamControlDescriptor | null,
): HostStreamControlResolution {
  const hasLiveControl = Boolean(liveControl && liveControl.schemaVersion >= 1);
  const hasRelayControl = Boolean(relayHostControl && relayHostControl.schemaVersion >= 1);
  const row = decideRow(
    HOST_STREAM_CONTROL_SOURCE_TABLE,
    (candidate) =>
      candidate.hasLiveControl === hasLiveControl
      && candidate.hasRelayControl === hasRelayControl,
  );
  const descriptor =
    row.source === 'live-stream'
      ? (liveControl ?? null)
      : row.source === 'relay-heartbeat'
        ? (relayHostControl ?? null)
        : null;
  return {
    status: row.status,
    source: row.source,
    descriptor,
  };
}

export function areHostStreamControlsEqual(
  a?: HostStreamControlDescriptor | null,
  b?: HostStreamControlDescriptor | null,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (a.digest && b.digest) {
    return a.digest === b.digest && a.revision === b.revision;
  }
  return JSON.stringify(a) === JSON.stringify(b);
}
