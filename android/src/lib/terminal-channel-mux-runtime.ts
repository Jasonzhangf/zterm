// @policy-pep
import {
  applyClientTransportMuxEvent,
  createInitialClientTransportMuxMemory,
  enabledClientTransportMuxOperations,
  type EnabledClientTransportMuxOp,
  type ClientTransportMuxMemory,
} from '@zterm/shared';

export type SessionTerminalChannelState = 'opening' | 'open' | 'closing' | 'closed';

export interface SessionTerminalChannelRuntime {
  channelId: string;
  sessionId: string;
  sessionName: string;
  targetKey: string;
  state: SessionTerminalChannelState;
  bodySubscribed: boolean;
  openedAt: number;
  closedAt: number | null;
  /** Combination supplies this only for the exact Rex lane from its typed Host. */
  inputReadiness?: 'terminal-connected';
  terminalConnected?: boolean;
}

export interface TerminalChannelTargetRuntime {
  channels: Map<string, SessionTerminalChannelRuntime>;
  muxFsm: ClientTransportMuxMemory;
}

export interface TerminalChannelSessionBinding {
  sessionId: string;
  targetKey: string;
  channelId: string | null;
  sessionName: string;
}

export interface TerminalChannelMuxStore {
  targets: Map<string, TerminalChannelTargetRuntime>;
  sessions: Map<string, TerminalChannelSessionBinding>;
}

function normalizeKeyText(value: string | undefined | null) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeSessionName(value: string) {
  return typeof value === 'string' ? value.trim() : '';
}

export function createTerminalChannelMuxStore(): TerminalChannelMuxStore {
  return {
    targets: new Map(),
    sessions: new Map(),
  };
}

export function ensureTerminalChannelTarget(
  store: TerminalChannelMuxStore,
  targetKey: string,
) {
const normalizedTargetKey = normalizeKeyText(targetKey);
const existing = store.targets.get(normalizedTargetKey) || null;
if ((existing)) return existing;
{
  const nowMs = Date.now();
  let muxFsm = createInitialClientTransportMuxMemory(nowMs);
  muxFsm = applyClientTransportMuxEvent(muxFsm, { type: 'CONNECT' }, { nowMs }).memory;
  muxFsm = applyClientTransportMuxEvent(muxFsm, { type: 'TRANSPORT_OPENED', generation: muxFsm.generation }, { nowMs }).memory;
  const created: TerminalChannelTargetRuntime = {
      channels: new Map(),
      muxFsm,
    };
  store.targets.set(normalizedTargetKey, created);
  return created;
}
}

export function pruneTerminalChannelTargetIfEmpty(
  store: TerminalChannelMuxStore,
  targetKey: string,
) {
const normalizedTargetKey = normalizeKeyText(targetKey);
const target = store.targets.get(normalizedTargetKey) || null;
if ((!target || target.channels.size > 0)) return;
{
  const hasBinding = Array.from(store.sessions.values()).some((binding) => (
      binding.targetKey === normalizedTargetKey
    ));
    if ((hasBinding)) return;
  store.targets.delete(normalizedTargetKey);
}
}

export function bindTerminalChannelSession(
  store: TerminalChannelMuxStore,
  sessionId: string,
  targetKey: string,
  sessionName: string,
) {
  const normalizedSessionId = normalizeKeyText(sessionId);
  const normalizedTargetKey = normalizeKeyText(targetKey);
  const existing = store.sessions.get(normalizedSessionId) || null;
  const previousTargetKey = existing?.targetKey || '';
    if ((existing && existing.channelId && previousTargetKey !== normalizedTargetKey)) {
  removeSessionTerminalChannel(store, normalizedSessionId);
  }
  const binding = existing || {
    sessionId: normalizedSessionId,
    targetKey: normalizedTargetKey,
    channelId: null,
    sessionName: '',
  };
  binding.targetKey = normalizedTargetKey;
  binding.sessionName = normalizeSessionName(sessionName);
  store.sessions.set(normalizedSessionId, binding);
  ensureTerminalChannelTarget(store, normalizedTargetKey);
    if ((previousTargetKey && previousTargetKey !== normalizedTargetKey)) {
  pruneTerminalChannelTargetIfEmpty(store, previousTargetKey);
  }
  return binding;
}

export function clearTerminalChannelSession(
  store: TerminalChannelMuxStore,
  sessionId: string,
) {
  const normalizedSessionId = normalizeKeyText(sessionId);
  const binding = store.sessions.get(normalizedSessionId) || null;
  removeSessionTerminalChannel(store, normalizedSessionId);
  store.sessions.delete(normalizedSessionId);
    if ((binding)) {
  pruneTerminalChannelTargetIfEmpty(store, binding.targetKey);
  }
}

export function getSessionTerminalChannel(
  store: TerminalChannelMuxStore,
  sessionId: string,
) {
const normalizedSessionId = normalizeKeyText(sessionId);
const binding = store.sessions.get(normalizedSessionId) || null;
if ((!binding?.channelId)) return null;
return store.targets.get(binding.targetKey)?.channels.get(binding.channelId) || null;
}

export function getSessionIdForTerminalChannel(
  store: TerminalChannelMuxStore,
  targetKey: string,
  channelId: string,
) {
const normalizedTargetKey = normalizeKeyText(targetKey);
const normalizedChannelId = normalizeKeyText(channelId);
if ((!normalizedChannelId)) return null;
return store.targets.get(normalizedTargetKey)?.channels.get(normalizedChannelId)?.sessionId || null;
}

export function getTerminalChannelsForTarget(
  store: TerminalChannelMuxStore,
  targetKey: string,
) {
  const normalizedTargetKey = normalizeKeyText(targetKey);
  return Array.from(store.targets.get(normalizedTargetKey)?.channels.values() || []);
}

export function getOpeningSessionTerminalChannelsForTarget(
  store: TerminalChannelMuxStore,
  targetKey: string,
  prioritySessionId?: string | null,
) {
const openingChannels = getTerminalChannelsForTarget(store, targetKey)
    .filter((channel) => channel.state === 'opening');
const normalizedPrioritySessionId = normalizeKeyText(prioritySessionId);
if ((!normalizedPrioritySessionId)) return openingChannels;
return openingChannels.sort((left, right) => {
if ((left.sessionId === normalizedPrioritySessionId)) return -1;
if ((right.sessionId === normalizedPrioritySessionId)) return 1;
return 0;
});
}

function startChannelOpening(target: TerminalChannelTargetRuntime, channelId: string, nowMs: number) {
const ctx = { nowMs, channelId };
const previous = target.muxFsm;
const retired = previous.channels[channelId]
    ? applyClientTransportMuxEvent(previous, { type: 'CHANNEL_CLOSE', channelId }, ctx).memory
    : previous;
const start = applyClientTransportMuxEvent(retired, { type: 'CHANNEL_OPEN_START', channelId }, ctx);
if ((start.refusedReason)) return false;
target.muxFsm = start.memory;
return true;
}

export function ensureSessionTerminalChannel(
  store: TerminalChannelMuxStore,
  sessionId: string,
  options: {
    channelId?: string;
    now?: number;
    bodySubscribed?: boolean;
    inputReadiness?: SessionTerminalChannelRuntime['inputReadiness'];
  } = {},
) {
const normalizedSessionId = normalizeKeyText(sessionId);
const binding = store.sessions.get(normalizedSessionId) || null;
if ((!binding)) return null;
{
  const existing = getSessionTerminalChannel(store, normalizedSessionId);
  const requestedChannelId = normalizeKeyText(options.channelId);
    if ((existing && !(existing.state === 'closed' && requestedChannelId && requestedChannelId !== existing.channelId))) return existing;
  {
    const target = ensureTerminalChannelTarget(store, binding.targetKey);
    const channelId = normalizeKeyText(options.channelId) || `channel:${normalizedSessionId}`;
    const sameId = target.channels.get(channelId) || null;
        if ((sameId && sameId.sessionId !== normalizedSessionId)) throw new Error(`terminal channel ${channelId} is already bound to ${sameId.sessionId}`);
    {
      const channel: SessionTerminalChannelRuntime = {
          channelId,
          sessionId: normalizedSessionId,
          sessionName: binding.sessionName,
          targetKey: binding.targetKey,
          state: 'opening',
          bodySubscribed: typeof options.bodySubscribed === 'boolean' ? options.bodySubscribed : true,
          openedAt: Number.isFinite(options.now) ? Math.max(0, Math.floor(options.now || 0)) : Date.now(),
          closedAt: null,
          inputReadiness: options.inputReadiness,
          terminalConnected: false,
        };
            if ((!startChannelOpening(target, channelId, channel.openedAt))) return null;
      if ((existing)) { target.channels.delete(existing.channelId); }
      target.channels.set(channelId, channel);
      binding.channelId = channelId;
      return channel;
    }
  }
}
}

export function updateSessionTerminalChannelName(
  store: TerminalChannelMuxStore,
  sessionId: string,
  sessionName: string,
) {
const normalizedSessionId = normalizeKeyText(sessionId);
const channel = getSessionTerminalChannel(store, normalizedSessionId);
const normalizedSessionName = normalizeSessionName(sessionName);
if ((!channel || !normalizedSessionName)) return channel;
{
  channel.sessionName = normalizedSessionName;
  const binding = store.sessions.get(normalizedSessionId) || null;
    if ((binding)) {
  binding.sessionName = normalizedSessionName;
  }
  return channel;
}
}

export function updateSessionTerminalChannelState(
  store: TerminalChannelMuxStore,
  sessionId: string,
  state: SessionTerminalChannelState,
  now = Date.now(),
) {
const channel = getSessionTerminalChannel(store, sessionId);
if ((!channel)) return null;
{
  const nowMs = Math.max(0, Math.floor(now || 0));
  const target = store.targets.get(channel.targetKey);
    if ((target)) {
    const liveTarget = target!;
        if ((state === 'opening' && channel.state !== 'opening')) {
            if ((!startChannelOpening(liveTarget, channel.channelId, nowMs))) {
        return null; 
      }
      channel.openedAt = nowMs;
      channel.closedAt = null;
    } else {
            if ((state === 'open')) {
        const applied = applyClientTransportMuxEvent(
          liveTarget.muxFsm,
          { type: 'CHANNEL_OPEN_ACK', generation: liveTarget.muxFsm.generation, channelId: channel.channelId },
          { nowMs, channelId: channel.channelId },
        );
                if ((applied.refusedReason)) {
          return null; 
        }
        liveTarget.muxFsm = applied.memory;
      } else {
                if ((state === 'closed')) {
        liveTarget.muxFsm = applyClientTransportMuxEvent(
          liveTarget.muxFsm,
          { type: 'CHANNEL_CLOSE', channelId: channel.channelId },
          { nowMs, channelId: channel.channelId },
        ).memory;
        } 
      } 
    }
  }
  channel.state = state;
  if ((state !== 'open')) { resetTerminalChannelInputReadiness(channel); }
    if ((state === 'closed')) {
  channel.closedAt = nowMs;
  }
  return channel;
}
}

type ChannelInputReadiness = Pick<SessionTerminalChannelRuntime, 'state' | 'inputReadiness' | 'terminalConnected'>;

export function resetTerminalChannelInputReadiness(channel: ChannelInputReadiness) {
  channel.terminalConnected = false;
}

export function markTerminalChannelConnected(channel: ChannelInputReadiness) {
  // Pre-admission connected is not remembered for a later ACK.
  if ((channel.state === 'open')) { channel.terminalConnected = true; }
}

export function isTerminalChannelInputReady(channel: ChannelInputReadiness) {
  return channel.state === 'open'
    && (channel.inputReadiness !== 'terminal-connected' || channel.terminalConnected === true);
}

export class TerminalMuxInputNotReadyError extends Error {
  constructor(sessionId: string) {
    super(`terminal mux input is not ready for session ${sessionId}`);
    this.name = 'TerminalMuxInputNotReadyError';
  }
}

export function setSessionChannelBodySubscribed(
  store: TerminalChannelMuxStore,
  sessionId: string,
  bodySubscribed: boolean,
) {
const channel = getSessionTerminalChannel(store, sessionId);
if ((!channel)) return null;
channel.bodySubscribed = Boolean(bodySubscribed);
return channel;
}

export class TerminalMuxChannelNotOpenError extends Error {
  constructor(sessionId: string) {
    super(`terminal mux channel is not open for session ${sessionId}`);
    this.name = 'TerminalMuxChannelNotOpenError';
  }
}

export function removeSessionTerminalChannel(
  store: TerminalChannelMuxStore,
  sessionId: string,
) {
const normalizedSessionId = normalizeKeyText(sessionId);
const binding = store.sessions.get(normalizedSessionId) || null;
if ((!binding?.channelId)) return null;
{
  const target = store.targets.get(binding.targetKey) || null;
  const removed = target?.channels.get(binding.channelId) || null;
    if ((removed && removed.state !== 'closed')) {
  updateSessionTerminalChannelState(store, normalizedSessionId, 'closed');
  }
  target?.channels.delete(binding.channelId);
  binding.channelId = null;
  pruneTerminalChannelTargetIfEmpty(store, binding.targetKey);
  return removed;
}
}

export function getTerminalChannelMuxEnabledOps(
  store: TerminalChannelMuxStore,
  targetKey: string,
  channelId?: string,
  nowMs = Date.now(),
): EnabledClientTransportMuxOp[] {
  const target = store.targets.get(normalizeKeyText(targetKey));
  return target
    ? enabledClientTransportMuxOperations(target.muxFsm, { nowMs, channelId })
    : enabledClientTransportMuxOperations(createInitialClientTransportMuxMemory(nowMs), { nowMs, channelId });
}
