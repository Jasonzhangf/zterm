// @policy-table
/**
 * Mac vitest setup — global mocks for Electron + DOM polyfills.
 */

import '@testing-library/jest-dom/vitest';

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as any).ResizeObserver = ResizeObserverMock;

// jsdom has pointer events but doesn't track pointer capture.
((!HTMLElement.prototype.setPointerCapture) ? (() => {
  const owners = new Map<number, HTMLElement>();
  HTMLElement.prototype.setPointerCapture = function (id) { owners.set(id, this); };
  HTMLElement.prototype.hasPointerCapture = function (id) { return owners.get(id) === this; };
  HTMLElement.prototype.releasePointerCapture = function (id) {
    ((owners.get(id) === this) ? (() => { owners.delete(id); })() : undefined);
  };
})() : undefined);

((!HTMLElement.prototype.scrollIntoView) ? (() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: () => {},
  });
})() : undefined);

((typeof globalThis.matchMedia === 'undefined') ? (() => {
  (globalThis as any).matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
})() : undefined);
