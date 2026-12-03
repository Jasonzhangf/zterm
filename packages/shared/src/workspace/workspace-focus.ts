/// <reference path="./workspace-core-wasm.d.ts" />

import { resolveWorkspaceFocus } from 'virtual:zterm-workspace-core';

export function selectWorkspaceFocus<T>(
  candidates: readonly T[],
  idOf: (candidate: T) => string,
  requestedId: string | null | undefined,
  intent: 'activate' | 'restore',
): T | null {
  const requestedIndex = requestedId == null
    ? -1
    : candidates.findIndex((candidate) => idOf(candidate) === requestedId);
  const index = resolveWorkspaceFocus(candidates.length, requestedIndex, intent === 'restore');
  return index === -1 ? null : candidates[index];
}
