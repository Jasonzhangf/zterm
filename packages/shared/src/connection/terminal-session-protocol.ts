// @policy-table
import type {
  BufferHeadPayload,
  TerminalBufferPayload,
} from './types';
import type { TerminalWidthMode } from './bridge-settings';

export interface TerminalReliableInputPayload {
  version: 1;
  seq: string;
  data: string;
  sentAt: number;
  attempt: number;
}

export interface TerminalInputAckPayload {
  version: 1;
  seq: string;
  accepted: boolean;
  bytes: number;
  error?: string;
}

export interface TerminalSessionCapabilitiesPayload {
  reliableInput?: {
    version: 1;
  };
}

export interface HostConfigMessage {
  /**
   * Client-generated one-shot request identity for the control -> session attach handshake.
   * It exists only so the client can match `session-ticket` / `session-open-failed` replies
   * back to its local open intent. It is not daemon-owned business truth.
   */
  openRequestId: string;
  /**
   * Legacy client-owned session identity kept only for wire compatibility with
   * pre-openRequestId clients. Daemon must not promote it into daemon-owned
   * business truth.
   */
  clientSessionId?: string;
  /**
   * One-shot attach proof for the second phase of the transport handshake.
   * It is opaque wire material, not daemon-owned business truth.
   */
  sessionTransportToken?: string;
  sessionName: string;
  backend?: TerminalBackendKind;
  cols?: number;
  rows?: number;
  widthMode?: TerminalWidthMode;
  autoCommand?: string;
}


export interface SessionActivity {
  /** tmux session name */
  name: string;
  /** unix ms timestamp of last live screen activity, 0 means never updated */
  lastLiveActivityAt: number;
  /** true if no activity for SESSION_IDLE_STOPPED_THRESHOLD_MS (60s) */
  stopped: boolean;
}

export interface TerminalSessionCatalogEntry {
  name: string;
  backend: TerminalSessionBackendKind;
  stableId?: string;
  /** daemon-owned pane working directory; UI must render, never infer */
  cwd?: string;
  observation?: TerminalSessionObservation;
  /**
   * Read-only Collab projection resolved by the daemon from the registered
   * tmux transport. Absence means unclassified; the client must not infer a
   * role from the session name.
   */
  collab?: TerminalSessionCollabProjection;
}

export interface TerminalSessionCollabProjection {
  role: 'ceo' | 'master' | 'worker';
  displayName: string;
  agentState?: string;
}

export type TerminalSessionAgentStatus = 'running' | 'idle' | 'unknown' | 'error';

export type TerminalSessionObservationStatusReason =
  | 'evidence-confirmed'
  | 'insufficient-evidence'
  | 'observation-error';

export interface TerminalSessionObservation {
  observedAt: number;
  foregroundProcess?: string;
  processGroupAlive?: boolean;
  recentOutput: boolean;
  oscTitleSeen: boolean;
  oscProgressSeen: boolean;
  status: TerminalSessionAgentStatus;
  statusReason: TerminalSessionObservationStatusReason;
  stableRefreshDue?: boolean;
}

export interface TerminalSessionCatalog {
  sessionNames: string[];
  sessionCatalog: TerminalSessionCatalogEntry[];
}

export interface TerminalVirtualMicCapabilities {
  supported: boolean;
  backend: 'blackhole' | 'coreaudio' | 'wasapi' | 'none';
  deviceName?: string;
  sampleRate: number;
  channels: 1;
}

export type VirtualMicPttKey =
  | 'fn'
  | 'right-ctrl'
  | 'right-option'
  | 'right-command'
  | 'left-ctrl'
  | 'left-option'
  | 'f5'
  | 'space';

export interface VirtualMicStartPayload {
  codec: 'pcm_s16le';
  sampleRate: number;
  channels: 1;
  pttKey?: VirtualMicPttKey;
}

export interface VirtualMicAudioPayload {
  seq: number;
  dataBase64: string;
}

export interface VirtualMicStatePayload {
  active: boolean;
  ownerSelf: boolean;
  backend?: 'blackhole' | 'coreaudio' | 'wasapi' | 'none';
  deviceName?: string;
  sampleRate?: number;
  pttActive?: boolean;
  pttKey?: VirtualMicPttKey;
  error?: string;
}

export type TerminalBackendKind = 'tmux' | 'herdr' | 'rex';
export type TerminalSessionBackendKind = TerminalBackendKind;

export type TerminalSnapshotUnavailableReason = 'mirror_not_ready' | 'mirror_not_present';

export type TerminalSnapshotFailureCode = 'session_not_found' | 'session_identity_mismatch';

export interface TerminalSnapshotRequestPayload {
  version: 1;
  backend: TerminalBackendKind;
  stableId: string;
  maxLines: number;
}

export type TerminalSnapshotResultPayload =
  | {
      status: 'available';
      backend: TerminalBackendKind;
      stableId: string;
      head: BufferHeadPayload;
      body: TerminalBufferPayload;
    }
  | {
      status: 'unavailable';
      reason: TerminalSnapshotUnavailableReason;
    }
  | {
      status: 'failed';
      code: TerminalSnapshotFailureCode;
    };

export function resolveSessionDisplayBackend(input: {
  terminalBackend?: TerminalBackendKind | null;
  expectedSessionIdentity?: string | null;
  sessionName?: string | null;
}): TerminalBackendKind {
return (input.terminalBackend === 'rex' || input.terminalBackend === 'herdr') ? (() => {
    return input.terminalBackend as TerminalBackendKind;
  })() : (() => {
const stableId = input.expectedSessionIdentity?.trim() || '';
return (stableId.startsWith('rex:v1:')) ? (() => { return 'rex' as TerminalBackendKind; })() : (stableId.startsWith('herdr:v1:')) ? (() => { return 'herdr' as TerminalBackendKind; })() : (() => {
const name = input.sessionName?.trim() || '';
return (name.startsWith('rex-') && /-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name)) ? (() => {
    return 'rex' as TerminalBackendKind;
  })() : (() => {
return (input.terminalBackend || 'tmux') as TerminalBackendKind;
})();
})();
})();
}

export function formatSessionDisplayTitle(input: {
  sessionName: string;
  customName?: string | null;
  title?: string | null;
  terminalBackend?: TerminalBackendKind | null;
  expectedSessionIdentity?: string | null;
  collab?: { displayName?: string | null } | null;
}): string {
const custom = input.customName?.trim();
return (custom) ? (() => { return custom; })() : (() => {
const rawName = input.sessionName.trim();
const backend = resolveSessionDisplayBackend(input);
return (backend !== 'rex') ? (() => {
    return input.title?.trim() || rawName;
  })() : (() => {
const collabName = input.collab?.displayName?.trim();
const blockMatch = rawName.match(/^rex-(.+)-([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const shortId = blockMatch?.[2]?.slice(0, 4) || '';
return (collabName) ? (() => {
    return shortId ? `${collabName} · ${shortId}` : collabName;
  })() : (() => {
const body = (blockMatch ? blockMatch[1] : rawName.replace(/^rex-/u, ''))
    .replace(/-Window-[0-9a-f]{8}(?=-|$)/iu, '')
    .replace(/-Terminal(?=-|$)/iu, '')
    .replace(/-shell$/iu, '')
    .trim();
const cleanBody = body || rawName;
return shortId ? `${cleanBody} (${shortId})` : cleanBody;
})();
})();
})();
}
