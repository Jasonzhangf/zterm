import { HOST_STREAM_CONTROL_SOURCE_TABLE } from './host-stream-control.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';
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

export interface HostStreamControlSourceRule {
  readonly hasLiveControl: boolean;
  readonly hasRelayControl: boolean;
  readonly status: HostStreamControlResolution['status'];
  readonly source: HostStreamControlResolution['source'];
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeControlOption(raw: unknown): HostStreamControlOption | null {
  const rec = isRecord(raw) ? raw : null;
  const value = rec
    ? (typeof rec.value === 'string'
        ? rec.value
        : (typeof rec.value === 'number' || typeof rec.value === 'boolean' ? String(rec.value) : ''))
    : '';
  const label = rec && typeof rec.label === 'string' ? rec.label.trim() : '';
  return rec && value && label
    ? {
        value,
        label,
        ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim() } : {}),
        ...(typeof rec.disabled === 'boolean' ? { disabled: rec.disabled } : {}),
      }
    : null;
}

function normalizeControlField(raw: unknown): HostStreamControlField | null {
  const rec = isRecord(raw) ? raw : null;
  const key = rec && typeof rec.key === 'string' ? rec.key.trim() : '';
  const label = rec && typeof rec.label === 'string' ? rec.label.trim() : '';
  const scopeRaw = rec && typeof rec.scope === 'string' ? rec.scope.trim() : '';
  const scope: HostStreamControlScope = scopeRaw === 'group' || scopeRaw === 'stream' || scopeRaw === 'host' ? scopeRaw : 'stream';
  const kind: 'enum' | 'toggle' = rec?.kind === 'toggle' ? 'toggle' : 'enum';
  const options = rec && Array.isArray(rec.options)
    ? rec.options.map(normalizeControlOption).filter((opt): opt is HostStreamControlOption => opt !== null)
    : [];
  const currentValueRaw = rec?.currentValue;
  const currentValue: string | boolean | number | null =
    typeof currentValueRaw === 'string' || typeof currentValueRaw === 'number' || typeof currentValueRaw === 'boolean'
      ? currentValueRaw
      : null;
  return rec && key && label ? { key, label, scope, kind, options, currentValue } : null;
}

function normalizeVirtualDisplayPreset(raw: unknown): HostVirtualDisplayPreset | null {
  const rec = isRecord(raw) ? raw : null;
  const label = rec && typeof rec.label === 'string' ? rec.label.trim() : '';
  const width = rec && typeof rec.width === 'number' && Number.isFinite(rec.width) ? Math.round(rec.width) : 0;
  const height = rec && typeof rec.height === 'number' && Number.isFinite(rec.height) ? Math.round(rec.height) : 0;
  return rec && label && width >= 320 && height >= 240 ? { label, width, height } : null;
}

function buildStreamControlDescriptor(raw: Record<string, unknown>, schemaVersion: number): HostStreamControlDescriptor {
  const revision = typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 0;
  const digest = typeof raw.digest === 'string' ? raw.digest.trim() : '';
  const capabilities = Array.isArray(raw.capabilities)
    ? raw.capabilities.map((c) => (typeof c === 'string' ? c.trim() : '')).filter(Boolean)
    : [];
  const groupControls = Array.isArray(raw.groupControls)
    ? raw.groupControls.map(normalizeControlField).filter((field): field is HostStreamControlField => field !== null)
    : [];
  const streamControls = Array.isArray(raw.streamControls)
    ? raw.streamControls.map(normalizeControlField).filter((field): field is HostStreamControlField => field !== null)
    : [];
  const virtualDisplayPresets = Array.isArray(raw.virtualDisplayPresets)
    ? raw.virtualDisplayPresets.map(normalizeVirtualDisplayPreset).filter((preset): preset is HostVirtualDisplayPreset => preset !== null)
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

export function normalizeHostStreamControlDescriptor(raw: unknown): HostStreamControlDescriptor | null {
  const rec = isRecord(raw) ? raw : null;
  const schemaVersion = rec && typeof rec.schemaVersion === 'number' && Number.isFinite(rec.schemaVersion)
    ? rec.schemaVersion
    : 0;
  return rec && schemaVersion >= 1 ? buildStreamControlDescriptor(rec, schemaVersion) : null;
}

export function extractHostStreamControlFromRelayApps(
  apps: readonly RelayRegisteredApp[] | undefined | null,
): HostStreamControlDescriptor | null {
  const mediaApp = Array.isArray(apps)
    ? apps.find((app) => app && app.appId === 'zterm-media' && app.status !== 'offline')
    : undefined;
  return mediaApp && isRecord(mediaApp.metadata)
    ? normalizeHostStreamControlDescriptor(mediaApp.metadata.streamControl)
    : null;
}

export function resolveHostStreamControlDescriptor(
  liveControl?: HostStreamControlDescriptor | null,
  relayHostControl?: HostStreamControlDescriptor | null,
): HostStreamControlResolution {
  const hasLiveControl = Boolean(liveControl && liveControl.schemaVersion >= 1);
  const hasRelayControl = Boolean(relayHostControl && relayHostControl.schemaVersion >= 1);
  const row = decideWorkspaceExact(HOST_STREAM_CONTROL_SOURCE_TABLE, {
    hasLiveControl,
    hasRelayControl,
  });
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
  return !a && !b
    ? true
    : !a || !b
      ? false
      : a.digest && b.digest
        ? a.digest === b.digest && a.revision === b.revision
        : JSON.stringify(a) === JSON.stringify(b);
}

export { HOST_STREAM_CONTROL_SOURCE_TABLE };
