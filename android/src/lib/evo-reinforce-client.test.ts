import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  buildReinforceDiffPayload,
  clearVoiceCommits,
  maybePostReinforceDiff,
  postReinforceDiff,
  rememberVoiceCommit,
  takeVoiceCommit,
} from './evo-reinforce-client';

describe('evo-reinforce-client', () => {
  beforeEach(() => clearVoiceCommits());

  it('builds diff payload only when edited text differs from committed text', () => {
    const record = { evoSessionId: 'evo-s-1', committedText: '周望军 你好', recordedAtMs: 1 };
    expect(buildReinforceDiffPayload(record, '周望军 你好\r')).toBeNull();
    expect(buildReinforceDiffPayload(record, '周望君 你好\r')).toEqual({
      session_id: 'evo-s-1',
      committed_text: '周望军 你好',
      edited_text: '周望君 你好',
    });
    expect(buildReinforceDiffPayload(record, '   ')).toBeNull();
  });

  it('posts diff to EVO /v1/reinforce/diff and consumes the pending record', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
    rememberVoiceCommit('sess-1', 'evo-s-9', 'pnpm run verify');
    maybePostReinforceDiff('sess-1', 'pnpm run verify:ci\r', { baseUrl: 'http://127.0.0.1:18960/', fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(takeVoiceCommit('sess-1')).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:18960/v1/reinforce/diff');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ session_id: 'evo-s-9', committed_text: 'pnpm run verify', edited_text: 'pnpm run verify:ci' });
  });

  it('does not post when unchanged or network fails', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false } as Response));
    rememberVoiceCommit('sess-2', 'evo-s-2', 'same');
    maybePostReinforceDiff('sess-2', 'same\r', { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).not.toHaveBeenCalled();
    const ok = await postReinforceDiff({ session_id: 'a', committed_text: 'b', edited_text: 'c' }, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(ok).toBe(false);
  });
});
