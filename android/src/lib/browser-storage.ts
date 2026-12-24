export interface BrowserStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export function getBrowserStorage(): BrowserStorageLike | null {
if ((typeof window === 'undefined')) return null;
const candidate = window.localStorage as Partial<BrowserStorageLike> | undefined;
return (!candidate
    || typeof candidate.getItem !== 'function'
    || typeof candidate.setItem !== 'function'
    || typeof candidate.removeItem !== 'function') ? (null) : (candidate as BrowserStorageLike);
}
