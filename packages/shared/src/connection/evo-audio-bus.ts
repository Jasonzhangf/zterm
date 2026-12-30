// @policy-table
/**
 * Shared contract between ZTerm and the local EVO-audio-input voice node.
 *
 * - `EVO_AUDIO_INPUT_APP_ID` is what the EVO node registers with
 *   `POST /v1/apps/register` so it shows up in relay `/api/directory` as a
 *   same-account voice compute node.
 * - `EVO_ASR_STREAM_TOPIC` carries Opus audio frames through the existing app
 *   message bus with `deliveryMode: 'fail_fast'`.
 * - `ACCOUNT_BROADCAST_TOPICS` are the same-account device push topics fanned
 *   out by the relay device stream (`app-topic-push` envelope).
 */

export const EVO_AUDIO_INPUT_APP_ID = 'evo-audio-input';
export const EVO_AUDIO_INPUT_DISPLAY_NAME = 'EVO 语音算力节点';

export const EVO_AUDIO_NODE_CAPABILITIES: readonly string[] = Object.freeze([
  'asr.offload.v1',
  'asr.frames.opus',
  'lexicon.sync.v1',
  'vad.stream.v1',
  'tts.speak.v1',
  'guide.scene.v1',
  'quick-phrases.sync.v1',
]);

export const EVO_ASR_STREAM_TOPIC = 'evo.asr.stream';
export const EVO_LEXICON_DELTA_TOPIC = 'evo.lexicon.delta';
export const ZTERM_CLIPBOARD_PUSH_TOPIC = 'zterm.clipboard.push';
export const ZTERM_QUICK_PHRASES_PUSH_TOPIC = 'zterm.quick-phrases.push';
export const ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC = 'zterm.remote-window-shortcuts.push';

export const ACCOUNT_BROADCAST_TOPICS: readonly string[] = Object.freeze([
  ZTERM_CLIPBOARD_PUSH_TOPIC,
  ZTERM_QUICK_PHRASES_PUSH_TOPIC,
  ZTERM_REMOTE_WINDOW_SHORTCUTS_PUSH_TOPIC,
  EVO_LEXICON_DELTA_TOPIC,
]);

export const EVO_NODE_DEFAULT_PORT = 18960;
export const EVO_NODE_DEFAULT_BASE_URL = `http://127.0.0.1:${EVO_NODE_DEFAULT_PORT}`;
export const EVO_NODE_HEALTH_PATH = '/v1/health';
export const EVO_NODE_REINFORCE_DIFF_PATH = '/v1/reinforce/diff';
export const EVO_ASR_MAX_FRAME_BYTES = 30 * 1024;
export const EVO_ASR_CHUNK_MS = 40;
export const ZTERM_DESKTOP_VOICE_INJECT_COMMAND = 'desktop.injectVoiceInput';

export function isAccountBroadcastTopic(topic: unknown): topic is string {
  return typeof topic === 'string' && ACCOUNT_BROADCAST_TOPICS.includes(topic);
}

export function isEvoAppId(appId: unknown): boolean {
  return appId === EVO_AUDIO_INPUT_APP_ID;
}