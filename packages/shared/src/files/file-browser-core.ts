// @policy-table
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export type FileBrowserEntryType = 'file' | 'directory';

export interface FileBrowserEntry {
  name: string;
  type: FileBrowserEntryType;
  sizeBytes: number;
  modifiedMs: number;
  path?: string;
}

export type FileBrowserSortKey = 'name' | 'modifiedMs';
export type FileBrowserSortDirection = 'asc' | 'desc';

export interface FileBrowserSortOptions {
  key: FileBrowserSortKey;
  direction: FileBrowserSortDirection;
}

export interface FileBrowserProviderDirectoryOk {
  ok: true;
  path: string;
  entries: FileBrowserEntry[];
}

export interface FileBrowserProviderDirectoryError {
  ok: false;
  path?: string;
  error: string;
}

export type FileBrowserProviderDirectoryResult =
  | FileBrowserProviderDirectoryOk
  | FileBrowserProviderDirectoryError;

export interface FileBrowserDirectoryProjection {
  kind: 'directory';
  path: string;
  entries: FileBrowserEntry[];
}

export interface FileBrowserErrorProjection {
  kind: 'error';
  path?: string;
  error: string;
}

export type FileBrowserDirectoryReadProjection =
  | FileBrowserDirectoryProjection
  | FileBrowserErrorProjection;

export type FileBrowserPreviewDecision =
  | { kind: 'directory'; reason: string }
  | { kind: 'text'; reason: string }
  | { kind: 'confirm-large-text'; reason: string; sizeBytes: number; thresholdBytes: number }
  | { kind: 'binary-disabled'; reason: string };

export const FILE_BROWSER_LARGE_TEXT_THRESHOLD_BYTES = 512 * 1024;

export function normalizeFileBrowserPath(input: string): string {
  return evalNetworkWasm<{ input: string }, { path: string }>(
    'file_browser_normalize_path',
    { input },
  ).path;
}

export function joinFileBrowserPath(parentPath: string, childName: string): string {
  return evalNetworkWasm<{ parentPath: string; childName: string }, { path: string }>(
    'file_browser_join_path',
    { parentPath, childName },
  ).path;
}

export function resolveFileBrowserParentPath(path: string): string | null {
  return evalNetworkWasm<{ path: string }, { path: string | null }>(
    'file_browser_parent_path',
    { path },
  ).path;
}

export function sortFileBrowserEntries(
  entries: FileBrowserEntry[],
  options: FileBrowserSortOptions = { key: 'name', direction: 'asc' },
): FileBrowserEntry[] {
  const direction = options.direction === 'desc' ? -1 : 1;
  return [...entries].sort((a, b) => {
return (a.type !== b.type) ? (() => {
      return a.type === 'directory' ? -1 : 1;
    })() : (() => {
for (let __policyOnce1 = (options.key === 'modifiedMs') ? 1 : 0; __policyOnce1-- > 0;) {
      const modifiedDelta = (a.modifiedMs - b.modifiedMs) * direction;
      for (let __policyOnce1 = (modifiedDelta !== 0) ? 1 : 0; __policyOnce1-- > 0;) {
        return modifiedDelta;
      }
    }
return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * direction;
})();
});
}

export function projectFileBrowserDirectoryResult(
  result: FileBrowserProviderDirectoryResult,
  sort: FileBrowserSortOptions = { key: 'name', direction: 'asc' },
): FileBrowserDirectoryReadProjection {
return (!result.ok) ? (() => {
    return {
      kind: 'error',
      path: result.path,
      error: result.error,
    };
  })() : (() => {
return {
    kind: 'directory',
    path: normalizeFileBrowserPath(result.path),
    entries: sortFileBrowserEntries(result.entries, sort),
  };
})();
}

export function getFileBrowserExtension(fileName: string): string {
  return evalNetworkWasm<{ fileName: string }, { extension: string }>(
    'file_browser_extension',
    { fileName },
  ).extension;
}

export function decideFileBrowserPreview(
  entry: FileBrowserEntry,
  options: { confirmedLargeText?: boolean; largeTextThresholdBytes?: number } = {},
): FileBrowserPreviewDecision {
  return evalNetworkWasm<
    {
      entry: FileBrowserEntry;
      confirmedLargeText: boolean | null;
      largeTextThresholdBytes: number | null;
    },
    FileBrowserPreviewDecision
  >('file_browser_preview_decision', {
    entry,
    confirmedLargeText: options.confirmedLargeText ?? null,
    largeTextThresholdBytes: options.largeTextThresholdBytes ?? null,
  });
}
