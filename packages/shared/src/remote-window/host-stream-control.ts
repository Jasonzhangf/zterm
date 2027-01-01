import { HOST_STREAM_CONTROL_SOURCE_TABLE } from './host-stream-control.tables.generated';
// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';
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

interface WireHscOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string | null;
  readonly disabled?: boolean | null;
}

interface WireHscField {
  readonly key: string;
  readonly label: string;
  readonly scope: HostStreamControlScope;
  readonly kind: 'enum' | 'toggle';
  readonly options: readonly WireHscOption[];
  readonly currentValueJson?: string | null;
}

interface WireHscDescriptor {
  readonly schemaVersion: number;
  readonly revision: number;
  readonly digest: string;
  readonly capabilities: readonly string[];
  readonly groupControls: readonly WireHscField[];
  readonly streamControls: readonly WireHscField[];
  readonly virtualDisplayPresets: readonly HostVirtualDisplayPreset[];
  readonly activeGroupsJson?: string | null;
  readonly currentStateJson?: string | null;
}

const evalHostStreamControlChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('host_stream_control_eval');

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionValueToString(raw: unknown): string {
  const isStr = typeof raw === 'string';
  const isPrim = typeof raw === 'number' || typeof raw === 'boolean';
  return (isStr && raw) || (isPrim && String(raw)) || '';
}

function toWireOption(raw: unknown): WireHscOption {
  const rec = (isPlainRecord(raw) && raw) || {};
  const desc = (typeof rec.description === 'string' && rec.description.trim()) || undefined;
  const dis = (typeof rec.disabled === 'boolean' && rec.disabled) || (rec.disabled === false && false) || undefined;
  return {
    value: optionValueToString(rec.value),
    label: (typeof rec.label === 'string' && rec.label) || '',
    description: desc ?? null,
    disabled: dis ?? null,
  };
}

function fromWireOption(raw: WireHscOption): HostStreamControlOption {
  return {
    value: raw.value,
    label: raw.label,
    ...(typeof raw.description === 'string' && { description: raw.description }),
    ...(typeof raw.disabled === 'boolean' && { disabled: raw.disabled }),
  };
}

const VALID_SCOPES: Readonly<Record<string, HostStreamControlScope>> = {
  group: 'group',
  stream: 'stream',
  host: 'host',
};

function toWireField(raw: unknown): WireHscField {
  const rec = (isPlainRecord(raw) && raw) || {};
  const scopeRaw = (typeof rec.scope === 'string' && rec.scope.trim()) || 'stream';
  const kindRaw = (rec.kind === 'toggle' && 'toggle') || 'enum';
  const opts = (Array.isArray(rec.options) && Array.from(rec.options, toWireOption)) || [];
  const hasVal = typeof rec.currentValue === 'string' || typeof rec.currentValue === 'number' || typeof rec.currentValue === 'boolean';
  return {
    key: (typeof rec.key === 'string' && rec.key) || '',
    label: (typeof rec.label === 'string' && rec.label) || '',
    scope: VALID_SCOPES[scopeRaw] ?? 'stream',
    kind: kindRaw,
    options: opts,
    currentValueJson: (hasVal && JSON.stringify(rec.currentValue)) || null,
  };
}

function fromWireField(raw: WireHscField): HostStreamControlField {
  const parsedVal = (typeof raw.currentValueJson === 'string' && JSON.parse(raw.currentValueJson)) ?? null;
  return {
    key: raw.key,
    label: raw.label,
    scope: raw.scope,
    kind: raw.kind,
    options: Array.from(raw.options, fromWireOption),
    currentValue: parsedVal,
  };
}

function toWirePreset(raw: unknown): HostVirtualDisplayPreset {
  const rec = (isPlainRecord(raw) && raw) || {};
  const w = (typeof rec.width === 'number' && Number.isFinite(rec.width) && Math.round(rec.width)) || 0;
  const h = (typeof rec.height === 'number' && Number.isFinite(rec.height) && Math.round(rec.height)) || 0;
  return {
    label: (typeof rec.label === 'string' && rec.label) || '',
    width: w,
    height: h,
  };
}

function toWireCapability(raw: unknown): string {
  return (typeof raw === 'string' && raw) || '';
}

function toWireDescriptor(raw: unknown): WireHscDescriptor | null {
  const rec = (isPlainRecord(raw) && raw) || null;
  return (rec && {
    schemaVersion: (typeof rec.schemaVersion === 'number' && Number.isFinite(rec.schemaVersion) && Math.trunc(rec.schemaVersion)) || 0,
    revision: (typeof rec.revision === 'number' && Number.isFinite(rec.revision) && Math.trunc(rec.revision)) || 0,
    digest: (typeof rec.digest === 'string' && rec.digest) || '',
    capabilities: (Array.isArray(rec.capabilities) && Array.from(rec.capabilities, toWireCapability)) || [],
    groupControls: (Array.isArray(rec.groupControls) && Array.from(rec.groupControls, toWireField)) || [],
    streamControls: (Array.isArray(rec.streamControls) && Array.from(rec.streamControls, toWireField)) || [],
    virtualDisplayPresets: (Array.isArray(rec.virtualDisplayPresets) && Array.from(rec.virtualDisplayPresets, toWirePreset)) || [],
    activeGroupsJson: (Array.isArray(rec.activeGroups) && JSON.stringify(rec.activeGroups)) || null,
    currentStateJson: (isPlainRecord(rec.currentState) && JSON.stringify(rec.currentState)) || null,
  }) || null;
}

function fromWireDescriptor(raw: WireHscDescriptor | null | undefined): HostStreamControlDescriptor | null {
  return (raw && {
    schemaVersion: raw.schemaVersion,
    revision: raw.revision,
    digest: raw.digest,
    capabilities: raw.capabilities,
    groupControls: Array.from(raw.groupControls, fromWireField),
    streamControls: Array.from(raw.streamControls, fromWireField),
    virtualDisplayPresets: raw.virtualDisplayPresets,
    ...(typeof raw.activeGroupsJson === 'string' && { activeGroups: JSON.parse(raw.activeGroupsJson) }),
    ...(typeof raw.currentStateJson === 'string' && { currentState: JSON.parse(raw.currentStateJson) }),
  }) || null;
}

export function normalizeHostStreamControlDescriptor(raw: unknown): HostStreamControlDescriptor | null {
  const wire = toWireDescriptor(raw);
  const out = (wire && evalHostStreamControlChip({ op: 'normalize', raw: wire })) as { descriptor?: WireHscDescriptor | null } | null;
  return fromWireDescriptor(out?.descriptor);
}

function toWireRelayApp(app: RelayRegisteredApp): Record<string, unknown> {
  const meta = (isPlainRecord(app?.metadata) && app.metadata) || null;
  return {
    appId: String(app?.appId ?? ''),
    status: String(app?.status ?? ''),
    streamControl: toWireDescriptor(meta?.streamControl),
  };
}

export function extractHostStreamControlFromRelayApps(
  apps: readonly RelayRegisteredApp[] | undefined | null,
): HostStreamControlDescriptor | null {
  const wireApps = (Array.isArray(apps) && Array.from(apps, toWireRelayApp)) || [];
  const out = evalHostStreamControlChip({ op: 'extract-relay', apps: wireApps }) as {
    descriptor: WireHscDescriptor | null;
  };
  return fromWireDescriptor(out.descriptor);
}

export function resolveHostStreamControlDescriptor(
  liveControl?: HostStreamControlDescriptor | null,
  relayHostControl?: HostStreamControlDescriptor | null,
): HostStreamControlResolution {
  const out = evalHostStreamControlChip({
    op: 'resolve',
    liveControl: toWireDescriptor(liveControl),
    relayHostControl: toWireDescriptor(relayHostControl),
  }) as {
    status: HostStreamControlResolution['status'];
    source: HostStreamControlResolution['source'];
    descriptor: WireHscDescriptor | null;
  };
  const bySource: Readonly<Record<HostStreamControlResolution['source'], HostStreamControlDescriptor | null>> = {
    'live-stream': liveControl ?? fromWireDescriptor(out.descriptor),
    'relay-heartbeat': relayHostControl ?? fromWireDescriptor(out.descriptor),
    none: null,
  };
  return {
    status: out.status,
    source: out.source,
    descriptor: bySource[out.source],
  };
}

export function areHostStreamControlsEqual(
  a?: HostStreamControlDescriptor | null,
  b?: HostStreamControlDescriptor | null,
): boolean {
  const out = evalHostStreamControlChip({
    op: 'equal',
    a: toWireDescriptor(a),
    b: toWireDescriptor(b),
  }) as { equal: boolean };
  return out.equal;
}

export { HOST_STREAM_CONTROL_SOURCE_TABLE };
