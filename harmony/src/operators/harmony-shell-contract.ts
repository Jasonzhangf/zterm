// @policy-table
export const HARMONY_APP_ORIGIN = 'http://zterm.localhost/' as const;
export const HARMONY_DROP_ROUTE_PREFIX = '__harmony_drop/' as const;
export const HARMONY_DROP_MAX_BYTES = 32 * 1024 * 1024 as const;
export const HARMONY_DROP_ENTRY_TTL_MS = 120_000 as const;
export const HARMONY_CONTENT_TYPES = Object.freeze({
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  svg: 'image/svg+xml',
  wasm: 'application/wasm',
  woff2: 'font/woff2',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  json: 'application/json',
});
