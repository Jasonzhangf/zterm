// @policy-table
import { useCallback, useEffect, useRef } from 'react';
import { createStorageSchemaTable } from '@zterm/shared';
import { STORAGE_KEYS, type SessionDraftMap } from '../lib/types';

function normalizeDraftMap(input: unknown): SessionDraftMap {
return (!input || typeof input !== 'object') ? (() => {
    return {};
  })() : (() => {
return Object.fromEntries(
    Object.entries(input as Record<string, unknown>)
      .filter(([key, value]) => key.trim().length > 0 && typeof value === 'string'),
  ) as SessionDraftMap;
})();
}

export const SESSION_DRAFT_STORAGE_TABLE = createStorageSchemaTable({
  drafts: {
    kind: 'custom',
    key: STORAGE_KEYS.SESSION_DRAFTS,
    fallback: {} as SessionDraftMap,
    parse: (raw): SessionDraftMap => (raw ? normalizeDraftMap(JSON.parse(raw)) : {}),
    serialize: (next: SessionDraftMap) => JSON.stringify(next),
  },
});

export function useSessionDraftStorage() {
  const draftsRef = useRef<SessionDraftMap>({});
  const persist = useCallback((next: SessionDraftMap) => {
    SESSION_DRAFT_STORAGE_TABLE.drafts.write(next);
  }, []);

  // Stable callbacks — mutations write to ref, never trigger re-render.
  const setDraft = useCallback((sessionId: string, value: string) => {
    const next: SessionDraftMap = {
      ...draftsRef.current,
      [sessionId]: value,
    };
    draftsRef.current = next;
    persist(next);
  }, [persist]);

  const clearDraft = useCallback((sessionId: string) => {
    const next = { ...draftsRef.current };
    delete next[sessionId];
    draftsRef.current = next;
    persist(next);
  }, [persist]);

  const pruneDrafts = useCallback((validSessionIds: string[]) => {
    const valid = new Set(validSessionIds);
    const next = Object.fromEntries(
      Object.entries(draftsRef.current).filter(([sessionId]) => valid.has(sessionId)),
    );
    ((Object.keys(next).length !== Object.keys(draftsRef.current).length) ? (() => {
      draftsRef.current = next;
      persist(next);
    })() : undefined);
  }, [persist]);

  useEffect(() => {
    draftsRef.current = { ...SESSION_DRAFT_STORAGE_TABLE.drafts.read() };
  }, []);

  return {
    drafts: draftsRef.current,
    setDraft,
    clearDraft,
    pruneDrafts,
  };
}
