/**
 * Bridge from ZTerm terminal submissions back to the local EVO-audio-input
 * server: when a voice-injected command (`sessionId: "evo-s-..."`) is edited
 * by the user before pressing Enter, asynchronously POST the diff to
 * `/v1/reinforce/diff` so the lexicon self-reinforces.
 */
import { EVO_NODE_DEFAULT_BASE_URL, EVO_NODE_REINFORCE_DIFF_PATH } from '@zterm/shared';

export interface VoiceCommitRecord {
  evoSessionId: string;
  committedText: string;
  recordedAtMs: number;
}

export interface ReinforceDiffPayload {
  session_id: string;
  committed_text: string;
  edited_text: string;
}

const voiceCommits = new Map<string, VoiceCommitRecord>();

export function rememberVoiceCommit(sessionId: string, evoSessionId: string, committedText: string, nowMs = Date.now()): void {
  voiceCommits.set(sessionId, { evoSessionId, committedText, recordedAtMs: nowMs });
}

export function takeVoiceCommit(sessionId: string): VoiceCommitRecord | undefined {
  const record = voiceCommits.get(sessionId);
  voiceCommits.delete(sessionId);
  return record;
}

export function clearVoiceCommits(): void {
  voiceCommits.clear();
}

export function normalizeSubmittedLine(submittedText: string): string {
  return submittedText.replace(/[\r\n]+$/g, '').trim();
}

export function buildReinforceDiffPayload(record: VoiceCommitRecord, submittedText: string): ReinforceDiffPayload | null {
  const editedText = normalizeSubmittedLine(submittedText);
  return editedText.length > 0 && editedText !== record.committedText
    ? { session_id: record.evoSessionId, committed_text: record.committedText, edited_text: editedText }
    : null;
}

export interface ReinforceDiffOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function postReinforceDiff(payload: ReinforceDiffPayload, options: ReinforceDiffOptions = {}): Promise<boolean> {
  const baseUrl = (options.baseUrl ?? EVO_NODE_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  return fetchImpl(`${baseUrl}${EVO_NODE_REINFORCE_DIFF_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }).then((res) => res.ok).catch(() => false);
}

/** Fire-and-forget; never throws, never blocks terminal submission. */
export function maybePostReinforceDiff(sessionId: string, submittedText: string, options: ReinforceDiffOptions = {}): void {
  const record = takeVoiceCommit(sessionId);
  const payload = record ? buildReinforceDiffPayload(record, submittedText) : null;
  payload && void postReinforceDiff(payload, options);
}
