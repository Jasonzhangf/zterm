import type {
  TerminalSessionCollabProjection,
  TerminalSessionCatalogEntry,
  TerminalSessionBackendKind,
  TerminalTransportServerFrame,
} from '@zterm/shared/protocol';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  SessionMirror,
  TerminalSessionTransport,
  TerminalTransportConnection,
} from './terminal-runtime-types';
import { publishSessionActivitiesRuntime } from './terminal-session-activity-runtime';
import {
  readDaemonSessionObservations,
  type DaemonProcessGroupObservation,
} from './daemon-session-agent-status-runtime';
import {
  buildRexSessionStableId,
  buildTmuxSessionStableId,
  parseTerminalSessionStableId,
} from './terminal-source-adapter';

export interface DaemonSessionCatalogDeps {
  listTmuxSessions: (backend?: TerminalSessionBackendKind) => string[];
  listTerminalSessions?: () => string[];
  listTerminalSessionCatalog?: () => TerminalSessionCatalogEntry[];
  runTmuxAsyncAcrossSockets?: (args: string[]) => Promise<{ ok: true; stdout: string }>;
  runTmuxAsyncForSession?: (args: string[], sessionName: string) => Promise<{ ok: true; stdout: string }>;
  readProcessGroup?: (
    pid: string,
  ) => DaemonProcessGroupObservation | undefined | Promise<DaemonProcessGroupObservation | undefined>;
  observationHistory?: Map<string, import('./daemon-session-agent-status-runtime').DaemonSessionObservationHistoryEntry>;
  /**
   * Read-only Collab projection. The default implementation executes
   * `collab who` in the session cwd. Tests inject a deterministic reader.
   */
  runCollabWho?: (input: { cwd: string }) => Promise<unknown>;
  /**
   * Read-only host-wide Collab CEO status (`collab ceo status`). Used to
   * identify the host-wide CEO session (`role: 'ceo').
   */
  runCollabCeoStatus?: () => Promise<unknown>;
  /**
   * Optional reader for `~/.collab/identity-map.json` used to map Rex
   * `rex:v1` block identities to Collab `agent_id`s.
   */
  readCollabIdentityMap?: () => unknown;
  /**
   * Optional async metadata warmer (for example, Rex block `pwd` warming) run
   * before catalog enumeration so `listSessions()` stays non-blocking.
   */
  warmBackendMetadata?: () => Promise<void>;
  /**
   * Called after the collab-only cadence resample commits a new resident
   * snapshot so the server can republish the relay directory. This keeps the
   * resample path from silently changing classifications that phone clients
   * never see.
   */
  onCatalogResampled?: () => void;
}

export interface DaemonSessionCatalogRuntime {
  read: (backend?: TerminalSessionBackendKind) => TerminalSessionCatalogEntry[];
  refresh: (
    backend?: TerminalSessionBackendKind,
    detectedEntries?: TerminalSessionCatalogEntry[],
  ) => Promise<TerminalSessionCatalogEntry[]>;
  startRefreshLoop: (
    intervalMs?: number,
    refresh?: (entries?: TerminalSessionCatalogEntry[]) => Promise<TerminalSessionCatalogEntry[]>,
  ) => void;
  dispose: () => void;
}

export const DAEMON_SESSION_CATALOG_REFRESH_INTERVAL_MS = 5_000;
export const DAEMON_COLLAB_PROJECTION_CACHE_MS = 15_000;

export interface DaemonSessionCatalogRuntimeDeps extends DaemonSessionCatalogDeps {
  mirrors: ReadonlyMap<string, SessionMirror>;
  sendTransportMessage: (
    transport: TerminalSessionTransport | null | undefined,
    message: TerminalTransportServerFrame,
  ) => void;
}

function findAmbiguousTmuxNames(entries: readonly TerminalSessionCatalogEntry[]) {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.backend !== 'tmux') continue;
    counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  }
  const ambiguous = new Set<string>();
  for (const [name, count] of counts) {
    if (count > 1) ambiguous.add(name);
  }
  return ambiguous;
}

function withoutObservation(entry: TerminalSessionCatalogEntry): TerminalSessionCatalogEntry {
  if (!entry.observation) {
    return { ...entry };
  }
  const clone = { ...entry };
  delete clone.observation;
  return clone;
}

function stripAmbiguousObservations(entries: readonly TerminalSessionCatalogEntry[]) {
  const ambiguous = findAmbiguousTmuxNames(entries);
  return entries.map((entry) => (
    entry.backend === 'tmux' && ambiguous.has(entry.name)
      ? withoutObservation(entry)
      : { ...entry }
  ));
}

interface CollabWorkerProjection extends TerminalSessionCollabProjection {
  workerId?: string;
  transportKind: 'tmux' | 'rex';
  endpoint?: string;
  namespace: string;
}

interface CollabCeoStatus {
  workerId?: string;
  name?: string;
  workspace?: string;
  defaultWorkspace?: string;
}

function parseCollabCeoStatus(raw: unknown): CollabCeoStatus | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const record = raw as {
    ceo?: unknown;
    worker_id?: unknown;
    default_workspace?: unknown;
  };
  if (!record.ceo || typeof record.ceo !== 'object') {
    return null;
  }
  const ceo = record.ceo as {
    granted_by?: unknown;
    name?: unknown;
    workspace?: unknown;
  };
  const workerId = typeof record.worker_id === 'string' && record.worker_id.trim()
    ? record.worker_id.trim()
    : typeof ceo.granted_by === 'string' && ceo.granted_by.trim()
      ? ceo.granted_by.trim()
      : undefined;
  const name = typeof ceo.name === 'string' && ceo.name.trim()
    ? ceo.name.trim()
    : undefined;
  const workspace = typeof ceo.workspace === 'string' && ceo.workspace.trim()
    ? ceo.workspace.trim()
    : undefined;
  const defaultWorkspace = typeof record.default_workspace === 'string' && record.default_workspace.trim()
    ? record.default_workspace.trim()
    : undefined;
  if (!workerId && !name && !defaultWorkspace) {
    return null;
  }
  return {
    ...(workerId ? { workerId } : {}),
    ...(name ? { name } : {}),
    ...(workspace ? { workspace } : {}),
    ...(defaultWorkspace ? { defaultWorkspace } : {}),
  };
}

interface CollabRexSlotBinding {
  agentId: string;
  stableId: string;
  sessionId: string;
  blockId: string;
  projectScope: string;
  displayName: string;
}

function parseCollabRexSlots(raw: unknown): CollabRexSlotBinding[] {
  if (!raw || typeof raw !== 'object') {
    return [];
  }
  const slots = (raw as { slots?: unknown }).slots;
  const list = Array.isArray(slots)
    ? slots
    : (slots && typeof slots === 'object' ? Object.values(slots) : []);
  const bindings: CollabRexSlotBinding[] = [];
  for (const slot of list) {
    if (!slot || typeof slot !== 'object') continue;
    const record = slot as {
      identity_status?: unknown;
      identity_key?: { project_scope?: unknown; name?: unknown };
      current?: {
        binding?: { agent_id?: unknown };
        transport?: {
          kind?: unknown;
          rex_endpoint?: {
            instance_id?: unknown;
            session_id?: unknown;
            block_id?: unknown;
          };
        };
      };
    };
    if (record.identity_status !== 'active' && record.identity_status !== 'registered') continue;
    if (record.current?.transport?.kind !== 'rex') continue;
    const agentId = typeof record.current.binding?.agent_id === 'string'
      ? record.current.binding.agent_id.trim()
      : '';
    const ep = record.current.transport.rex_endpoint;
    const instanceId = typeof ep?.instance_id === 'string' ? ep.instance_id.trim() : '';
    const sessionId = typeof ep?.session_id === 'string' ? ep.session_id.trim() : '';
    const blockId = typeof ep?.block_id === 'string' ? ep.block_id.trim() : '';
    const projectScope = typeof record.identity_key?.project_scope === 'string'
      ? record.identity_key.project_scope.trim()
      : '';
    const displayName = typeof record.identity_key?.name === 'string'
      ? record.identity_key.name.trim()
      : '';
    if (!agentId || !instanceId || !sessionId || !blockId) continue;
    try {
      bindings.push({
        agentId,
        stableId: buildRexSessionStableId({ instanceId, sessionId, blockId }),
        sessionId,
        blockId,
        projectScope,
        displayName,
      });
    } catch {
      // Ignore malformed identity-map slot entries.
    }
  }
  return bindings;
}

function readCollabIdentityMapDefault(): unknown {
  const filePath = join(homedir(), '.collab', 'identity-map.json');
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

interface TmuxSessionIdentity {
  sessionId: string;
  name: string;
  socketPath?: string;
  /** Canonical native target identity when pid + created-at are available. */
  stableId?: string;
  /**
   * Native target identity without socketPath. Used when the catalog enumerator
   * built stableId on the default/latched socket (where socketPath is omitted)
   * while `tmux list-sessions -F '#{socket_path}'` expands the concrete path.
   */
  defaultSocketStableId?: string;
}

function parseCollabWorkers(raw: unknown): CollabWorkerProjection[] {
  if (!raw || typeof raw !== 'object') {
    return [];
  }
  const workers = (raw as { workers?: unknown }).workers;
  if (!Array.isArray(workers)) {
    return [];
  }
  const parsed: CollabWorkerProjection[] = [];
  for (const candidate of workers) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    const worker = candidate as {
      id?: unknown;
      role?: unknown;
      display_name?: unknown;
      agent_state?: unknown;
      transport?: { kind?: unknown; endpoint?: unknown; namespace?: unknown };
    };
    const transportKind = worker.transport?.kind === 'tmux' || worker.transport?.kind === 'rex'
      ? worker.transport.kind
      : null;
    if (!transportKind) {
      continue;
    }
    const namespace = typeof worker.transport?.namespace === 'string'
      ? worker.transport.namespace.trim()
      : '';
    const displayName = typeof worker.display_name === 'string'
      ? worker.display_name.trim()
      : '';
    if ((transportKind === 'tmux' && !namespace) || !displayName) {
      continue;
    }
    const role = worker.role === 'ceo' || worker.role === 'master' || worker.role === 'worker'
      ? worker.role
      : null;
    if (!role) {
      continue;
    }
    parsed.push({
      role,
      displayName,
      transportKind,
      namespace,
      ...(typeof worker.id === 'string' && worker.id.trim()
        ? { workerId: worker.id.trim() }
        : {}),
      ...(typeof worker.agent_state === 'string' && worker.agent_state.trim()
        ? { agentState: worker.agent_state.trim() }
        : {}),
      ...(typeof worker.transport?.endpoint === 'string' && worker.transport.endpoint.trim()
        ? { endpoint: worker.transport.endpoint.trim() }
        : {}),
    });
  }
  return parsed;
}

function parseTmuxSessionIdentities(stdout: string): TmuxSessionIdentity[] {
  const identities: TmuxSessionIdentity[] = [];
  for (const line of stdout.split('\n')) {
    const [sessionId, name, socketPath, serverPid, createdAtRaw] = line.split('\t');
    const normalizedId = sessionId?.trim();
    const normalizedName = name?.trim();
    if (!normalizedId || !normalizedName) {
      continue;
    }
    const normalizedSocketPath = socketPath?.trim() || undefined;
    const normalizedServerPid = serverPid?.trim() || '';
    const createdAt = Number.parseInt(createdAtRaw ?? '', 10);
    const stableId = normalizedServerPid && Number.isFinite(createdAt)
      ? buildTmuxSessionStableId({
          ...(normalizedSocketPath ? { socketPath: normalizedSocketPath } : {}),
          serverPid: normalizedServerPid,
          sessionId: normalizedId,
          createdAt,
        })
      : undefined;
    const defaultSocketStableId = normalizedServerPid && Number.isFinite(createdAt)
      ? buildTmuxSessionStableId({
          serverPid: normalizedServerPid,
          sessionId: normalizedId,
          createdAt,
        })
      : undefined;
    identities.push({
      sessionId: normalizedId,
      name: normalizedName,
      ...(normalizedSocketPath ? { socketPath: normalizedSocketPath } : {}),
      ...(stableId ? { stableId } : {}),
      ...(defaultSocketStableId ? { defaultSocketStableId } : {}),
    });
  }
  return identities;
}

function resolveCollabBinary() {
  const override = process.env.ZTERM_COLLAB_BINARY?.trim();
  if (override) {
    return override;
  }
  const candidates = [
    join(homedir(), '.cargo/bin/collab'),
    '/opt/homebrew/bin/collab',
    '/usr/local/bin/collab',
    '/usr/bin/collab',
  ];
  return candidates.find((candidate) => existsSync(candidate)) || 'collab';
}

const COLLAB_DEFAULT_SUBPROCESS_CONCURRENCY = 2;
let activeCollabSubprocesses = 0;
const pendingCollabSubprocesses: Array<() => void> = [];

function withCollabSubprocessSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeCollabSubprocesses += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeCollabSubprocesses = Math.max(0, activeCollabSubprocesses - 1);
          const next = pendingCollabSubprocesses.shift();
          if (next) {
            next();
          }
        });
    };
    if (activeCollabSubprocesses < COLLAB_DEFAULT_SUBPROCESS_CONCURRENCY) {
      start();
    } else {
      pendingCollabSubprocesses.push(start);
    }
  });
}

function runCollabCeoStatusDefault(): Promise<unknown> {
  const binary = resolveCollabBinary();
  return withCollabSubprocessSlot(() => new Promise((resolve, reject) => {
    execFile(
      binary,
      ['ceo', 'status'],
      {
        timeout: 5_000,
        maxBuffer: 4_000_000,
        windowsHide: true,
        env: process.env,
      },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          resolve(JSON.parse(stdout) as unknown);
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  }));
}

function runCollabWhoDefault(input: { cwd: string }): Promise<unknown> {
  if (!input.cwd || !existsSync(input.cwd)) {
    return Promise.resolve({ workers: [] });
  }
  const binary = resolveCollabBinary();
  return withCollabSubprocessSlot(() => new Promise((resolve, reject) => {
    execFile(
      binary,
      ['who'],
      {
        cwd: input.cwd,
        timeout: 5_000,
        maxBuffer: 4_000_000,
        windowsHide: true,
        env: process.env,
      },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          resolve(JSON.parse(stdout) as unknown);
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  }));
}

function withoutCollab(entry: TerminalSessionCatalogEntry): TerminalSessionCatalogEntry {
  if (!entry.collab) {
    return { ...entry };
  }
  const clone = { ...entry };
  delete clone.collab;
  return clone;
}

interface CollabProjectionSample {
  projection: Map<string, TerminalSessionCollabProjection>;
  ok: boolean;
}

/**
 * Native identity key for a tmux catalog row. The stable id (socket + server
 * pid + session id + created-at) is the catalog's exact native target
 * identity; a name-only key is a last-resort fallback for rows that predate
 * stable ids. Cached projections are bound to this key so a reused cache can
 * only apply to the target that was actually observed.
 */
function nativeTmuxKey(entry: TerminalSessionCatalogEntry): string {
  return `tmux:${entry.stableId ?? `name:${entry.name}`}`;
}

export function createDaemonSessionCatalogRuntime(
  deps: DaemonSessionCatalogDeps,
): DaemonSessionCatalogRuntime {
  let snapshot: TerminalSessionCatalogEntry[] | null = null;
  let invalidated = false;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let refreshInFlight: Promise<TerminalSessionCatalogEntry[]> | null = null;
  let collabProjectionCache = new Map<string, TerminalSessionCollabProjection>();
  let collabProjectionCacheKeySignature: string | null = null;
  let collabProjectionSampledAt = 0;
  let collabProjectionInFlight: Promise<CollabProjectionSample> | null = null;

  function enumerate() {
    if (deps.listTerminalSessionCatalog) {
      return deps.listTerminalSessionCatalog();
    }
    const sessions = deps.listTerminalSessions ? deps.listTerminalSessions() : deps.listTmuxSessions();
    return sessions.map((name) => ({ name, backend: 'tmux' as const }));
  }

  async function sampleObservations(entries: TerminalSessionCatalogEntry[]) {
    const ambiguousTmuxNames = findAmbiguousTmuxNames(entries);
    if (!deps.runTmuxAsyncForSession && !deps.runTmuxAsyncAcrossSockets) {
      return stripAmbiguousObservations(entries);
    }
    if (!deps.runTmuxAsyncForSession) {
      throw new Error('daemon session catalog sampling requires runTmuxAsyncForSession so session-scoped tmux reads resolve the owning socket');
    }
    if (!deps.runTmuxAsyncAcrossSockets) {
      throw new Error('daemon session catalog sampling requires runTmuxAsyncAcrossSockets so global pane reads span every live tmux socket');
    }
    // The observation sampler is keyed by tmux session name. When the catalog
    // exposes multiple stable targets with the same display name, a name-keyed
    // observation cannot prove which target it belongs to, so omit it rather
    // than stamping one target's facts onto its sibling.
    const sampleNames = [
      ...new Set(
        entries
          .filter((entry) => entry.backend === 'tmux' && !ambiguousTmuxNames.has(entry.name))
          .map((entry) => entry.name),
      ),
    ];
    const observations = await readDaemonSessionObservations(
      {
        runTmuxAsyncAcrossSockets: deps.runTmuxAsyncAcrossSockets,
        runTmuxAsyncForSession: deps.runTmuxAsyncForSession,
        history: deps.observationHistory,
        readProcessGroup: deps.readProcessGroup,
      },
      sampleNames,
      Date.now(),
    );
    return entries.map((entry) => {
      if (entry.backend !== 'tmux') {
        return { ...entry };
      }
      if (ambiguousTmuxNames.has(entry.name)) {
        return withoutObservation(entry);
      }
      const observation = observations.get(entry.name);
      return observation ? { ...withoutObservation(entry), observation } : withoutObservation(entry);
    });
  }

  function nativeRexKey(entry: TerminalSessionCatalogEntry): string {
    return `rex:${entry.stableId ?? `name:${entry.name}`}`;
  }

  function attachCollabProjection(
    entries: TerminalSessionCatalogEntry[],
    projection: Map<string, TerminalSessionCollabProjection>,
  ) {
    // A stable-id keyed match is the exact observed native target and keeps
    // its role even when another row shares the display name. A name-keyed
    // fallback cannot survive ambiguity: once a same-name target appears, the
    // cached name key no longer identifies one native target.
    const ambiguousNames = findAmbiguousTmuxNames(entries);
    return entries.map((entry) => {
      if (entry.backend === 'rex') {
        if (!entry.stableId) {
          return withoutCollab(entry);
        }
        const collab = projection.get(nativeRexKey(entry));
        return collab
          ? { ...withoutCollab(entry), collab: { ...collab } }
          : withoutCollab(entry);
      }
      if (entry.backend !== 'tmux') {
        return withoutCollab(entry);
      }
      const collab = projection.get(nativeTmuxKey(entry));
      if (entry.stableId) {
        return collab
          ? { ...withoutCollab(entry), collab: { ...collab } }
          : withoutCollab(entry);
      }
      return ambiguousNames.has(entry.name)
        ? withoutCollab(entry)
        : collab
          ? { ...withoutCollab(entry), collab: { ...collab } }
          : withoutCollab(entry);
    });
  }

  async function sampleCollabProjection(
    entries: TerminalSessionCatalogEntry[],
  ): Promise<TerminalSessionCatalogEntry[]> {
    if (collabProjectionSampledAt > 0
      && Date.now() - collabProjectionSampledAt < DAEMON_COLLAB_PROJECTION_CACHE_MS) {
      if (collabProjectionCacheKeySignature !== buildCatalogNativeKeySignature(entries)) {
        // The roster changed but the cache window is still open. The cached
        // projection is bound to the prior native identity set and must not be
        // replayed onto a new roster; invalidate it now so this attachment
        // yields no stale role and the next cadence tick samples fresh.
        collabProjectionCache = new Map();
        collabProjectionCacheKeySignature = null;
        collabProjectionSampledAt = 0;
        return attachCollabProjection(entries, new Map());
      }
      return attachCollabProjection(entries, collabProjectionCache);
    }
    if (collabProjectionInFlight) {
      const sample = await collabProjectionInFlight;
      return attachCollabProjection(entries, sample.projection);
    }
    collabProjectionInFlight = (async (): Promise<CollabProjectionSample> => {
      const ambiguousNames = findAmbiguousTmuxNames(entries);
      const entriesByStableId = new Map<string, TerminalSessionCatalogEntry>();
      const entriesByName = new Map<string, TerminalSessionCatalogEntry[]>();
      for (const entry of entries) {
        if (entry.backend !== 'tmux') {
          continue;
        }
        if (entry.stableId) {
          entriesByStableId.set(entry.stableId, entry);
        }
        const group = entriesByName.get(entry.name) ?? [];
        group.push(entry);
        entriesByName.set(entry.name, group);
      }
      // Resolve a live tmux identity to its exact catalog row. Never let a
      // display name rescue a target whose exact identity differs: if the live
      // identity carries a stable id that does not match a catalog row, the row
      // is unclassified. A name-only match is allowed only when the identity
      // itself has no stable id AND the name is unique and unambiguous.
      const resolveCatalogEntry = (
        identity: TmuxSessionIdentity,
      ): TerminalSessionCatalogEntry | null => {
        if (identity.stableId) {
          const exact = entriesByStableId.get(identity.stableId);
          if (exact) {
            return exact;
          }
          if (identity.defaultSocketStableId) {
            return entriesByStableId.get(identity.defaultSocketStableId) ?? null;
          }
          return null;
        }
        const byName = entriesByName.get(identity.name);
        if (byName && byName.length === 1 && !ambiguousNames.has(identity.name)) {
          return byName[0]!;
        }
        return null;
      };

      const rexEntriesByStableId = new Map<string, TerminalSessionCatalogEntry>();
      const rexEntriesBySessionBlock = new Map<string, TerminalSessionCatalogEntry>();
      for (const entry of entries) {
        if (entry.backend === 'rex' && entry.stableId) {
          rexEntriesByStableId.set(entry.stableId, entry);
          const parsed = parseTerminalSessionStableId(entry.stableId);
          if (parsed?.backend === 'rex') {
            rexEntriesBySessionBlock.set(`${parsed.sessionId}\u0000${parsed.blockId}`, entry);
          }
        }
      }
      const rexSlotByAgentId = new Map<string, { slot: CollabRexSlotBinding; entry: TerminalSessionCatalogEntry }>();
      if (rexEntriesByStableId.size > 0) {
        const readIdentityMap = deps.readCollabIdentityMap || readCollabIdentityMapDefault;
        for (const slot of parseCollabRexSlots(readIdentityMap())) {
          const matchedEntry = rexEntriesByStableId.get(slot.stableId)
            || rexEntriesBySessionBlock.get(`${slot.sessionId}\u0000${slot.blockId}`);
          if (matchedEntry) {
            rexSlotByAgentId.set(slot.agentId, { slot, entry: matchedEntry });
          }
        }
      }

      const cwdByName = new Map<string, string>();
      const rexCwds = new Set<string>();
      for (const entry of entries) {
        if (entry.backend === 'rex' && entry.cwd?.trim()) {
          rexCwds.add(entry.cwd.trim());
          continue;
        }
        if (
          entry.backend !== 'tmux'
          || !entry.cwd?.trim()
          || cwdByName.has(entry.name)
        ) {
          continue;
        }
        cwdByName.set(entry.name, entry.cwd.trim());
      }
      if ((cwdByName.size === 0 || !deps.runTmuxAsyncAcrossSockets) && rexSlotByAgentId.size === 0) {
        // No way to observe this round: publish nothing rather than reuse an
        // obsolete classification.
        return { projection: new Map(), ok: false };
      }

      let identities: TmuxSessionIdentity[] = [];
      if (cwdByName.size > 0 && deps.runTmuxAsyncAcrossSockets) {
        try {
          const listed = await deps.runTmuxAsyncAcrossSockets([
            'list-sessions',
            '-F',
            '#{session_id}\t#{session_name}\t#{socket_path}\t#{pid}\t#{session_created}',
          ]);
          identities = parseTmuxSessionIdentities(listed.stdout);
        } catch {
          identities = [];
        }
      }
      if (identities.length === 0 && rexSlotByAgentId.size === 0) {
        return { projection: new Map(), ok: false };
      }
      const identitiesByKey = new Map<string, TmuxSessionIdentity>();
      const identitiesBySessionId = new Map<string, TmuxSessionIdentity[]>();
      for (const identity of identities) {
        identitiesByKey.set(`${identity.sessionId}\u0000${identity.socketPath || ''}`, identity);
        const group = identitiesBySessionId.get(identity.sessionId) || [];
        group.push(identity);
        identitiesBySessionId.set(identity.sessionId, group);
      }

      const runCollabWho = deps.runCollabWho || runCollabWhoDefault;
      const runCollabCeoStatus = deps.runCollabCeoStatus ?? (deps.runCollabWho ? undefined : runCollabCeoStatusDefault);
      let ceoStatus: CollabCeoStatus | null = null;
      if (runCollabCeoStatus) {
        try {
          ceoStatus = parseCollabCeoStatus(await runCollabCeoStatus());
        } catch {
          ceoStatus = null;
        }
      }
      const sessionCwds = new Set([
        ...cwdByName.values(),
        ...rexCwds,
        ...[...rexSlotByAgentId.values()].map(({ slot }) => slot.projectScope).filter(Boolean),
      ]);
      const uniqueCwds = [
        ...new Set([
          ...sessionCwds,
          ...(ceoStatus?.workspace ? [ceoStatus.workspace] : []),
          ...(ceoStatus?.defaultWorkspace ? [ceoStatus.defaultWorkspace] : []),
        ]),
      ];
      // Group observations by the native catalog identity before checking
      // conflicts. The same registered worker observed from several session
      // CWDs must collapse to one observation; only genuinely distinct or
      // conflicting registrations for one target stay unclassified.
      const observationsByNativeKey = new Map<string, TerminalSessionCollabProjection[]>();
      const failedCwds = new Set<string>();
      let collabWhoFailed = false;
      await Promise.all(uniqueCwds.map(async (cwd) => {
        let raw: unknown;
        try {
          raw = await runCollabWho({ cwd });
        } catch (error) {
          if (sessionCwds.has(cwd)) {
            collabWhoFailed = true;
            failedCwds.add(cwd);
            console.warn(
              `[daemon.session_catalog] collab projection unavailable for ${cwd}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
          return;
        }
        for (const worker of parseCollabWorkers(raw)) {
          if (worker.transportKind === 'rex') {
            const matched = worker.workerId ? rexSlotByAgentId.get(worker.workerId) : undefined;
            const rexEntry = matched?.entry;
            if (!rexEntry || (rexEntry.cwd?.trim() && failedCwds.has(rexEntry.cwd.trim()))) {
              continue;
            }
            const isCeoWorker = Boolean(
              ceoStatus && (
                (ceoStatus.workerId && worker.workerId === ceoStatus.workerId)
                || (
                  ceoStatus.name
                  && worker.displayName === ceoStatus.name
                  && (
                    cwd === ceoStatus.workspace
                    || cwd === ceoStatus.defaultWorkspace
                    || (rexEntry.cwd?.trim() && rexEntry.cwd.trim() === ceoStatus.defaultWorkspace)
                  )
                )
              ),
            );
            const key = nativeRexKey(rexEntry);
            const group = observationsByNativeKey.get(key) || [];
            group.push({
              role: isCeoWorker ? 'ceo' : worker.role,
              displayName: worker.displayName,
              ...(worker.agentState ? { agentState: worker.agentState } : {}),
            });
            observationsByNativeKey.set(key, group);
            continue;
          }
          // A supplied endpoint is authoritative: without a socket-qualified
          // match the target is unknown, so never fall back to a same-namespace
          // session on a different tmux socket.
          const direct = worker.endpoint
            ? identitiesByKey.get(`${worker.namespace}\u0000${worker.endpoint}`)
            : undefined;
          const candidates = identitiesBySessionId.get(worker.namespace) || [];
          const identity = worker.endpoint
            ? direct
            : (candidates.length === 1 ? candidates[0] : undefined);
          if (!identity) {
            continue;
          }
          const entry = resolveCatalogEntry(identity);
          if (!entry || (entry.cwd?.trim() && failedCwds.has(entry.cwd.trim()))) {
            continue;
          }
          const isCeoWorker = Boolean(
            ceoStatus && (
              (ceoStatus.workerId && worker.workerId === ceoStatus.workerId)
              || (
                ceoStatus.name
                && worker.displayName === ceoStatus.name
                && (
                  cwd === ceoStatus.workspace
                  || cwd === ceoStatus.defaultWorkspace
                  || (entry.cwd?.trim() && entry.cwd.trim() === ceoStatus.defaultWorkspace)
                )
              )
            ),
          );
          const key = nativeTmuxKey(entry);
          const group = observationsByNativeKey.get(key) || [];
          group.push({
            role: isCeoWorker ? 'ceo' : worker.role,
            displayName: worker.displayName,
            ...(worker.agentState ? { agentState: worker.agentState } : {}),
          });
          observationsByNativeKey.set(key, group);
        }
      }));

      const failedNativeKeys = new Set<string>();
      if (failedCwds.size > 0) {
        for (const entry of entries) {
          if (entry.backend === 'tmux' && entry.cwd?.trim() && failedCwds.has(entry.cwd.trim())) {
            failedNativeKeys.add(nativeTmuxKey(entry));
          }
        }
      }

      const next = new Map<string, TerminalSessionCollabProjection>();
      for (const [key, observations] of observationsByNativeKey) {
        if (failedNativeKeys.has(key)) {
          continue;
        }
        const distinct = new Map<string, TerminalSessionCollabProjection>();
        for (const observation of observations) {
          distinct.set(
            `${observation.role}\u0000${observation.displayName}\u0000${observation.agentState ?? ''}`,
            observation,
          );
        }
        if (distinct.size !== 1) {
          continue;
        }
        next.set(key, distinct.values().next().value!);
      }
      if (
        ceoStatus?.defaultWorkspace
        && ![...next.values()].some((item) => item.role === 'ceo')
      ) {
        const defaultWorkspaceEntries = entries.filter(
          (entry) => entry.backend === 'tmux' && entry.cwd?.trim() === ceoStatus.defaultWorkspace,
        );
        if (defaultWorkspaceEntries.length === 1) {
          const entry = defaultWorkspaceEntries[0]!;
          const key = nativeTmuxKey(entry);
          if (!failedNativeKeys.has(key) && !observationsByNativeKey.has(key)) {
            next.set(key, {
              role: 'ceo',
              displayName: ceoStatus.name || 'CEO',
            });
          }
        }
      }
      return { projection: next, ok: !collabWhoFailed };
    })().then((sample) => {
      collabProjectionCache = sample.projection;
      collabProjectionCacheKeySignature = sample.ok
        ? buildCatalogNativeKeySignature(entries)
        : null;
      // Renew the TTL only on a successful sample so a failure is retried on
      // the next cadence tick instead of waiting out the full cache window.
      collabProjectionSampledAt = sample.ok ? Date.now() : 0;
      return sample;
    }).catch((error) => {
      collabProjectionCache = new Map();
      collabProjectionCacheKeySignature = null;
      collabProjectionSampledAt = 0;
      console.warn(
        `[daemon.session_catalog] collab projection sampling failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { projection: new Map(), ok: false } satisfies CollabProjectionSample;
    }).finally(() => {
      collabProjectionInFlight = null;
    });
    const sample = await collabProjectionInFlight;
    return attachCollabProjection(entries, sample.projection);
  }

  function rebuild(
    backend?: TerminalSessionBackendKind,
    detectedEntries?: TerminalSessionCatalogEntry[],
  ): Promise<TerminalSessionCatalogEntry[]> {
    if (refreshInFlight) {
      return refreshInFlight.then(() => read(backend), () => read(backend));
    }
    refreshInFlight = (async () => {
      try {
        await deps.warmBackendMetadata?.();
      } catch {
        // Keep catalog enumeration resilient when metadata warming fails.
      }
      let entries: TerminalSessionCatalogEntry[];
      if (detectedEntries) {
        entries = detectedEntries;
      } else {
        try {
          entries = enumerate();
        } catch (error) {
          snapshot = null;
          invalidated = true;
          throw error;
        }
      }
      if (snapshot === null) {
        // Cold start: there is no last complete snapshot to preserve, so the
        // real enumerated session list is published immediately and the
        // sampled candidate replaces it when sampling commits.
        snapshot = stripAmbiguousObservations(entries);
      }
      let candidate: TerminalSessionCatalogEntry[];
      try {
        candidate = await sampleObservations(entries);
      } catch (error) {
        // Enumeration already produced the real session list; a failed
        // observation sample must not hide live sessions or surface as a
        // catalog failure to the caller. Publish the enumeration-only
        // candidate explicitly instead of leaving a partially refreshed
        // snapshot resident.
        console.warn(
          `[daemon.session_catalog] observation sampling failed; publishing enumeration-only snapshot: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        candidate = stripAmbiguousObservations(entries);
      }
      candidate = await sampleCollabProjection(candidate);
      // Publish only after the candidate is complete so an in-flight cadence
      // refresh keeps serving the last complete snapshot. The cold-start
      // publication above is the only enumeration-only read window.
      snapshot = candidate;
      invalidated = false;
      return read(backend);
    })().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  }

  // Collab-only refresh: re-sample the projection at most once per cache TTL
  // without re-running process observation. Used by the cadence loop so a
  // worker that registers inside an already-open tmux session, a role change,
  // or a Collab daemon restart is not left unclassified until the next
  // membership change. Publishes a new resident snapshot only when the
  // projected map actually differs; on failure the prior projection is kept.
  async function resampleCollabProjection(): Promise<void> {
    if (!snapshot) {
      return;
    }
    const current = snapshot;
    const priorProjection = new Map<string, TerminalSessionCollabProjection>();
    for (const entry of current) {
      if (entry.collab) {
        priorProjection.set(nativeTmuxKey(entry), entry.collab);
      }
    }
    const nextEntries = await sampleCollabProjection(current);
    // A membership refresh may have replaced the snapshot while we sampled.
    // Do not overwrite that newer catalog with an attachment of the old rows.
    if (snapshot !== current) {
      return;
    }
    const nextProjection = new Map<string, TerminalSessionCollabProjection>();
    for (const entry of nextEntries) {
      if (entry.collab) {
        nextProjection.set(nativeTmuxKey(entry), entry.collab);
      }
    }
    if (projectionsEqual(priorProjection, nextProjection)) {
      return;
    }
    snapshot = nextEntries;
    invalidated = false;
    // The resident catalog changed without a membership refresh, so the
    // server must republish the relay directory or phone clients keep the
    // stale role until something else triggers a publish.
    deps.onCatalogResampled?.();
  }

  function projectionsEqual(
    a: Map<string, TerminalSessionCollabProjection>,
    b: Map<string, TerminalSessionCollabProjection>,
  ): boolean {
    if (a.size !== b.size) {
      return false;
    }
    for (const [name, projection] of a) {
      const other = b.get(name);
      if (!other) {
        return false;
      }
      if (
        other.role !== projection.role
        || other.displayName !== projection.displayName
        || other.agentState !== projection.agentState
      ) {
        return false;
      }
    }
    return true;
  }

  function read(backend?: TerminalSessionBackendKind) {
    if (invalidated) {
      throw new Error('daemon session catalog is stale; explicit refresh required');
    }
    if (!snapshot) {
      throw new Error('daemon session catalog is not initialized; explicit refresh required');
    }
    const current = snapshot;
    return (backend ? current.filter((entry) => entry.backend === backend) : current)
      .map((entry) => (
        entry.observation
          ? {
              ...entry,
              observation: { ...entry.observation },
              ...(entry.collab ? { collab: { ...entry.collab } } : {}),
            }
          : {
              ...entry,
              ...(entry.collab ? { collab: { ...entry.collab } } : {}),
            }
      ));
  }

  return {
    read,
    refresh: rebuild,
    startRefreshLoop(
      intervalMs = DAEMON_SESSION_CATALOG_REFRESH_INTERVAL_MS,
      refresh = (entries) => rebuild(undefined, entries),
    ) {
      if (refreshTimer) {
        return;
      }
      refreshTimer = setInterval(() => {
        if (refreshInFlight) {
          return;
        }
        let entries: TerminalSessionCatalogEntry[];
        try {
          entries = enumerate();
        } catch (error) {
          console.warn(
            `[daemon.session_catalog] new-session detection failed; keeping resident snapshot: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          return;
        }
        const residentIdentities = new Set(
          snapshot?.map((entry) => `${entry.backend}:${entry.stableId || entry.name}`) ?? [],
        );
        const detectedIdentities = new Set(
          entries.map((entry) => `${entry.backend}:${entry.stableId || entry.name}`),
        );
        const hasCatalogMembershipChange = residentIdentities.size !== detectedIdentities.size
          || [...residentIdentities].some((identity) => !detectedIdentities.has(identity));
        if (snapshot && !hasCatalogMembershipChange) {
          // Membership is stable, but Collab registration, roles, or a daemon
          // restart can change the projection. Re-sample at most once per
          // cache TTL so newly registered workers are not left unclassified.
          void resampleCollabProjection().catch((error) => {
            console.warn(
              `[daemon.session_catalog] collab projection cadence resample failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          });
          return;
        }
        void refresh(entries).catch((error) => {
          console.warn(
            `[daemon.session_catalog] new-session refresh failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
      }, intervalMs);
      refreshTimer.unref?.();
    },
    dispose() {
      if (!refreshTimer) {
        return;
      }
      clearInterval(refreshTimer);
      refreshTimer = null;
    },
  };
}

export function buildSessionsCatalogPayload(
  deps: DaemonSessionCatalogDeps,
  backend?: TerminalSessionBackendKind,
) {
  // Pure read-time projection: the daemon session catalog owner already sampled
  // passive observation into its resident snapshot.
  if (backend) {
    if (!deps.listTerminalSessionCatalog) {
      throw new Error('backend session catalog requires daemon-owned terminal session catalog');
    }
    const sessionCatalog = deps.listTerminalSessionCatalog()
      .filter((entry) => entry.backend === backend);
    return {
      sessions: sessionCatalog.map((entry) => entry.name),
      sessionCatalog,
    };
  }
  if (deps.listTerminalSessionCatalog) {
    const sessionCatalog = deps.listTerminalSessionCatalog();
    return {
      sessions: sessionCatalog.map((entry) => entry.name),
      sessionCatalog,
    };
  }
  const sessions = deps.listTerminalSessions ? deps.listTerminalSessions() : deps.listTmuxSessions();
  return {
    sessions,
    sessionCatalog: sessions.map((name) => ({ name, backend: 'tmux' as const })),
  };
}

export function handleListSessionsMessageRuntime(
  deps: DaemonSessionCatalogRuntimeDeps,
  connection: TerminalTransportConnection,
  message: { type: 'list-sessions'; payload?: { terminalBackend?: TerminalSessionBackendKind } } = { type: 'list-sessions' },
) {
  try {
    const payload = buildSessionsCatalogPayload(deps, message.payload?.terminalBackend);
    deps.sendTransportMessage(connection.transport, { type: 'sessions', payload });
    publishSessionActivitiesRuntime({
      connection,
      mirrors: deps.mirrors,
      now: Date.now(),
      sendTransportMessage: deps.sendTransportMessage,
    });
  } catch (error) {
    const err = error instanceof Error ? error.message : String(error);
    deps.sendTransportMessage(connection.transport, {
      type: 'error',
      payload: { message: `Failed to list tmux sessions: ${err}`, code: 'list_sessions_failed' },
    });
  }
}
function buildCatalogNativeKeySignature(entries: readonly TerminalSessionCatalogEntry[]): string {
  return entries
    .filter((entry) => entry.backend === 'tmux')
    .map((entry) => nativeTmuxKey(entry))
    .sort()
    .join('\n');
}
