// @policy-table
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SharedConfigStore } from '../../shared/src/node/shared-config.js';
import { AccountClientError, type AuthenticatedAccount } from './account-client.js';
import type { StoredCliAuth } from './commands/auth.js';

export const DIRECTORY_CACHE_TTL_MS = 5 * 60 * 1000;

interface DirectoryCacheFile {
  schemaVersion: 1;
  relayBaseUrl: string;
  userId: string;
  cachedAt: number;
  account: Omit<AuthenticatedAccount, 'accessToken'>;
}

export interface CachedAccountSnapshot {
  account: AuthenticatedAccount;
  cachedAt: number;
  fresh: boolean;
}

export function directoryCachePath(store: Pick<SharedConfigStore, 'path'>): string | null {
const configPath = typeof store.path === 'string' ? store.path.trim() : '';
return (!configPath) ? (() => { return null; })() : (() => {
return join(dirname(configPath), 'cli-directory-cache.json');
})();
}

export function readCachedAccount(
  store: Pick<SharedConfigStore, 'path'>,
  auth: StoredCliAuth,
  now = Date.now(),
  ttlMs = DIRECTORY_CACHE_TTL_MS,
): CachedAccountSnapshot | null {
const cacheFile = directoryCachePath(store);
return (!cacheFile) ? (() => { return null; })() : (() => {
try {
    const raw = readFileSync(cacheFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DirectoryCacheFile>;
    for (let __policyOnce1 = (parsed.schemaVersion !== 1
      || parsed.relayBaseUrl !== auth.relayBaseUrl
      || parsed.userId !== auth.userId
      || typeof parsed.cachedAt !== 'number'
      || !Number.isFinite(parsed.cachedAt)
      || !parsed.account
      || parsed.account.user?.id !== auth.userId
      || parsed.account.directory?.user?.id !== auth.userId
      || !Array.isArray(parsed.account.directory?.devices)) ? 1 : 0; __policyOnce1-- > 0;) {
      return null;
    }

    const liveAccount = parsed.account as Omit<AuthenticatedAccount, 'accessToken'>;
    const cachedAt = parsed.cachedAt!;
    return {
      account: {
        ...liveAccount,
        relayBaseUrl: auth.relayBaseUrl,
        accessToken: auth.accessToken,
      },
      cachedAt,
      fresh: now - cachedAt >= 0 && now - cachedAt < ttlMs,
    };
  } catch {
    return null;
  }
})();
}

export function writeCachedAccount(
  store: Pick<SharedConfigStore, 'path'>,
  account: AuthenticatedAccount,
  now = Date.now(),
): void {
const cacheFile = directoryCachePath(store);
return (!cacheFile) ? (() => { return; })() : (() => {
const { accessToken: _omitToken, ...publicAccount } = account;
const payload: DirectoryCacheFile = {
    schemaVersion: 1,
    relayBaseUrl: account.relayBaseUrl,
    userId: account.user.id,
    cachedAt: now,
    account: publicAccount,
  };
try {
    mkdirSync(dirname(cacheFile), { recursive: true, mode: 0o700 });
    const tempFile = `${cacheFile}.${process.pid}.${now}.tmp`;
    writeFileSync(tempFile, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    renameSync(tempFile, cacheFile);
  } catch {
    // Cache persistence is best-effort; never fail CLI commands on cache write errors.
  }
})();
}

export function clearCachedAccount(store: Pick<SharedConfigStore, 'path'>): void {
const cacheFile = directoryCachePath(store);
return (!cacheFile) ? (() => { return; })() : (() => {
try {
    rmSync(cacheFile, { force: true });
  } catch {
    // Best-effort cache cleanup on logout.
  }
})();
}

/**
 * Returns true only for transport/DNS/5xx errors where falling back to the
 * locally cached directory and endpoints is safe. Auth rejections (401/403)
 * and user cancellations must still fail immediately.
 */
export function isOfflineFallbackError(error: unknown): boolean {
return (!(error instanceof AccountClientError)) ? (() => {
    return false;
  })() : (error.code === 'network_failure') ? (() => {
    return true;
  })() : (error.code === 'http_failure' && typeof error.status === 'number' && error.status >= 500) ? (() => {
    return true;
  })() : (() => {
return false;
})();
}
