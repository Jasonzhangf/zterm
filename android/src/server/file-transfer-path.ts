import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

function expandHomePath(raw: string): string {
  if (raw === '~') return homedir();
  if (raw.startsWith('~/')) return join(homedir(), raw.slice(2));
  return raw;
}

export function resolveFileTransferListPath(
  requestedPath: string | undefined,
  readCurrentSessionPath: () => string,
) {
  const trimmedRequestedPath = typeof requestedPath === 'string' ? requestedPath.trim() : '';
  if (trimmedRequestedPath) {
    return resolve(expandHomePath(trimmedRequestedPath));
  }

  const currentSessionPath = readCurrentSessionPath().trim();
  if (!currentSessionPath) {
    return resolve(homedir());
  }

  return resolve(expandHomePath(currentSessionPath));
}
