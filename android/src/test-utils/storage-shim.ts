import { createMemoryStorage } from '../../test-support/vitest.setup';

export { createMemoryStorage as createStorageShim };

export function installWindowLocalStorageShim(): void {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: createMemoryStorage(),
  });
}
