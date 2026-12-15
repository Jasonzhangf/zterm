import { evaluateFsmTable, type FsmTransitionRow } from './table-engine';

// One observer belongs to one (stream, lane, media epoch, track) binding.
// It never owns the peer connection or its disconnect / ICE timers.
export interface PlaybackActivity {
  streamId: string;
  lane: 'focus';
  mediaEpoch: number;
  trackId: string;
  connectionState?: string;
  bytesReceived: number;
  framesReceived?: number;
  framesDecoded?: number;
  framesSent?: number;
  packetsSent?: number;
  sampledAtMs: number;
}

type Fault = 'receive' | 'legacy' | 'decode' | 'present';
type State = 'observing' | 'waiting' | 'muted' | 'failed' | Fault;
export interface PlaybackHealth {
  state: State;
  count: number;
  resumed: boolean;
  baselineFrames: number;
  readingActivity: number;
  previousActivity: PlaybackActivity | null;
}
export function observePlayback(frames: number, resumed: boolean): PlaybackHealth {
  return { state: 'observing', count: 0, resumed, baselineFrames: frames, readingActivity: 0, previousActivity: null };
}

type Tick = { type: 'tick'; ended: boolean; error: string | null; visible: boolean;
  presented: number; now: number; readable: boolean };
type Activity = { type: 'activity'; sample: PlaybackActivity | null; muted: boolean };
type Event = Tick | Activity | { type: 'ended' | 'read-error' } | { type: 'resume'; presented: number };
type Action = 'read' | 'timeout' | 'keyframe' | 'rearm' | 'ended' | 'element-error'
  | 'receive-stalled' | 'resume-stalled' | 'presentation-stalled' | 'decoder-stalled';
type Row = FsmTransitionRow<State, PlaybackHealth, Event, undefined, Action>;
type Guard = (m: PlaybackHealth, e: Event) => boolean;

const observed = (m: PlaybackHealth, e: Tick) => e.visible && !e.ended && e.error === null
  && e.presented === m.baselineFrames;
const connected = (a: PlaybackActivity | null) => !!a &&
  (a.connectionState === undefined || a.connectionState === 'connected');
const advanced = (a?: number, b?: number) => a !== undefined && b !== undefined && a > b;

function progress(m: PlaybackHealth, e: Activity) {
  const a = e.sample, b = m.previousActivity;
  const comparable = a && b && connected(a) && connected(b) && a.streamId === b.streamId
    && a.lane === b.lane && a.mediaEpoch === b.mediaEpoch && a.trackId === b.trackId
    && a.sampledAtMs > b.sampledAtMs && a.bytesReceived >= b.bytesReceived;
  const decoded = !!comparable && advanced(a.framesDecoded, b.framesDecoded);
  const received = !!comparable && advanced(a.framesReceived, b.framesReceived);
  const noBytes = !!comparable && !received && !decoded && a.bytesReceived === b.bytesReceived;
  const legacy = noBytes && a.framesSent === undefined && a.packetsSent !== undefined && b.packetsSent !== undefined;
  return {
    decoded,
    decoderBlocked: received && a.framesDecoded !== undefined && a.framesDecoded === b.framesDecoded,
    sent: noBytes && advanced(a.framesSent, b.framesSent),
    report: legacy && advanced(a.packetsSent, b.packetsSent),
    repeat: legacy && a.packetsSent === b.packetsSent && m.state === 'legacy',
  };
}

function baseline(m: PlaybackHealth, e: Event, state: State): PlaybackHealth {
  return { ...m, state, count: 0, readingActivity: 0,
    previousActivity: e.type === 'activity' ? e.sample : null };
}

// Compile fixed observation ranges once. Only the AppSDK selector decides which
// transition matches. No action is dispatched before uniqueness is established.
function stall(state: Fault, fact: keyof ReturnType<typeof progress>, probe: number,
  limit: number, repair: Action[], report: Row['actions']): Row[] {
  const next = (m: PlaybackHealth) => m.state === state ? m.count + 1 : 1;
  const range = (match: (count: number) => boolean, actions: Row['actions'], to: State = state): Row => ({
    from: '*', on: 'activity', to,
    guard: (m, e) => e.type === 'activity' && progress(m, e)[fact] && match(next(m)),
    reduce: (m, e) => ({ ...baseline(m, e, to), count: next(m) }), actions,
  });
  return [
    range(n => n < limit && n !== probe, []),
    range(n => n === probe, repair),
    // A stalled media stage cannot invalidate the peer. Start a new observation
    // cycle after repairing the current binding, including on a static desktop.
    range(n => n >= limit, (m, e, ctx, to) => [
      ...(typeof report === 'function' ? report(m, e, ctx, to) : report ?? []),
      'keyframe', 'rearm',
    ], 'observing'),
  ];
}

const quiet: Guard = (m, e) => e.type === 'activity' && connected(e.sample)
  && !Object.values(progress(m, e)).some(Boolean);

// @table:transitions object=ForegroundMediaHealth module=remote_window_playback initial=observing
export const FOREGROUND_MEDIA_HEALTH_ROWS: readonly Row[] = [
  { from: '*', on: 'resume', to: 'observing',
    reduce: (_, e) => observePlayback((e as { presented: number }).presented, true), actions: ['rearm'] },
  { from: '*', on: ['ended', 'tick'], guard: (_, e) => e.type === 'ended' || (e.type === 'tick' && e.ended),
    to: 'failed', actions: ['ended'] },
  { from: '*', on: 'tick', guard: (_, e) => e.type === 'tick' && !e.ended && e.error !== null,
    to: 'failed', actions: ['element-error'] },
  { from: '*', on: 'tick', guard: (m, e) => e.type === 'tick' && !e.ended && e.error === null
      && (!e.visible || e.presented !== m.baselineFrames),
    reduce: (_, e) => observePlayback((e as Tick).presented, false) },
  { from: '*', on: 'tick', guard: (m, e) => e.type === 'tick' && observed(m, e)
      && m.readingActivity > 0 && e.now - m.readingActivity >= 2500,
    reduce: m => observePlayback(m.baselineFrames, m.resumed), actions: ['timeout'] },
  { from: '*', on: 'tick', guard: (m, e) => e.type === 'tick' && observed(m, e)
      && m.readingActivity === 0 && e.readable,
    reduce: (m, e) => ({ ...m, readingActivity: (e as Tick).now }), actions: ['read'] },
  { from: '*', on: 'tick', guard: (m, e) => e.type === 'tick' && observed(m, e)
      && (m.readingActivity > 0 ? e.now - m.readingActivity < 2500 : !e.readable),
    reduce: m => m },
  { from: '*', on: 'read-error', to: 'observing', reduce: (m,e,_,to) => baseline(m,e,to) },
  { from: '*', on: 'activity', guard: (_, e) => e.type === 'activity' && !connected(e.sample),
    to: 'waiting', reduce: (m,e,_,to) => baseline(m,e,to) },
  { from: '*', on: 'activity', guard: (m, e) => e.type === 'activity' && progress(m, e).repeat,
    reduce: m => ({ ...m, readingActivity: 0 }) },
  { from: '*', on: 'activity', guard: (m, e) => quiet(m, e) && !(e as Activity).muted,
    to: 'observing', reduce: (m,e,_,to) => baseline(m,e,to) },
  { from: '*', on: 'activity', guard: (m, e) => quiet(m, e) && (e as Activity).muted,
    to: 'muted', reduce: (m, e) => ({ ...baseline(m, e, 'muted'), count: m.state === 'muted' ? m.count + 1 : 1 }),
    actions: m => m.count === 1 ? ['keyframe'] : [] },
  ...stall('receive', 'sent', 2, 5, ['keyframe'], m => [m.resumed ? 'resume-stalled' : 'receive-stalled']),
  ...stall('legacy', 'report', 1, 2, ['keyframe', 'rearm'], m => [m.resumed ? 'resume-stalled' : 'receive-stalled']),
  ...stall('decode', 'decoderBlocked', 1, 5, ['keyframe'], ['decoder-stalled']),
  ...stall('present', 'decoded', 2, 5, ['keyframe', 'rearm'], ['presentation-stalled']),
];

export function transitionPlaybackHealth(memory: PlaybackHealth, event: Event, rows = FOREGROUND_MEDIA_HEALTH_ROWS) {
  const result = evaluateFsmTable(rows, memory, event, undefined);
  if (!result.matched) throw new Error('TABLE_NO_MATCH');
  return result;
}
