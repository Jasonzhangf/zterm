// Runtime filename/device normalization helpers for Harmony file & shell operations; decision tables live in HarmonyFileAndShellPolicy.ets.

export const HARMONY_CONTENT_TYPES: Record<string, string> = {
  'html': 'text/html',
  'js': 'text/javascript',
  'css': 'text/css',
  'png': 'image/png',
  'svg': 'image/svg+xml',
  'wasm': 'application/wasm',
  'woff2': 'font/woff2',
  'jpg': 'image/jpeg',
  'jpeg': 'image/jpeg',
  'webp': 'image/webp',
  'gif': 'image/gif',
  'bmp': 'image/bmp',
  'pdf': 'application/pdf',
  'txt': 'text/plain',
  'json': 'application/json',
};

const INVALID_FILENAME_CHARS_RE: RegExp = new RegExp('[\\x00-\\x1f<>:\\x22|?*]', 'g');
const IMAGE_FILE_NAME_RE: RegExp = /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i;
const COLLISION_CANDIDATES: readonly number[] = Array.from({ length: 9998 }, (_value: number, idx: number): number => idx + 2);

const KNOWN_HARMONY_DEVICE_TYPES: Record<string, string> = {
  'phone': 'phone',
  'tablet': 'tablet',
  '2in1': '2in1',
  'car': 'car',
  'tv': 'tv',
  'wearable': 'wearable',
  'default': 'default',
};

export interface FileNameParts {
  stem: string;
  ext: string;
}

export function sanitizeBaseName(raw: string): string {
  const normalized = raw.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const cleaned = base.replace(INVALID_FILENAME_CHARS_RE, '_').trim();
  const invalid = cleaned.length === 0 || cleaned === '.' || cleaned === '..';
  return invalid ? 'download.bin' : cleaned;
}

export function splitNameAndExtension(fileName: string): FileNameParts {
  const dot = fileName.lastIndexOf('.');
  const hasExt = dot > 0 && dot < fileName.length - 1;
  return hasExt
    ? { stem: fileName.slice(0, dot), ext: fileName.slice(dot) }
    : { stem: fileName, ext: '' };
}

export function resolveCollisionFreeName(existingNames: readonly string[], fileName: string): string {
  const safeName = sanitizeBaseName(fileName);
  const taken = new Set<string>(existingNames.map((name: string): string => name.toLowerCase()));
  const parts = splitNameAndExtension(safeName);
  const freeCounter = COLLISION_CANDIDATES.find((counter: number): boolean => (
    !taken.has(`${parts.stem} (${counter})${parts.ext}`.toLowerCase())
  ));
  const fallbackName = freeCounter !== undefined
    ? `${parts.stem} (${freeCounter})${parts.ext}`
    : `${parts.stem} (${Date.now()})${parts.ext}`;
  return taken.has(safeName.toLowerCase()) ? fallbackName : safeName;
}

export function inferDropName(uri: string, fallback: string): string {
  const clean = uri.split(/[?#]/)[0];
  const slash = clean.lastIndexOf('/');
  const segment = slash >= 0 && slash + 1 < clean.length ? clean.slice(slash + 1) : '';
  try {
    return segment.length > 0 ? decodeURIComponent(segment) : fallback;
  } catch {
    return segment.length > 0 ? segment : fallback;
  }
}

export function inferDropMime(name: string, fallbackMime: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 && dot + 1 < name.length ? name.slice(dot + 1).toLowerCase() : '';
  return HARMONY_CONTENT_TYPES[ext] ?? fallbackMime;
}

export function isImageFileName(name: string): boolean {
  return IMAGE_FILE_NAME_RE.test(name);
}

export function normalizeHarmonyDeviceType(raw: string): string {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return KNOWN_HARMONY_DEVICE_TYPES[key] ?? 'default';
}

export function positiveRoundedVp(raw: number, fallback: number): number {
  if (Number.isFinite(raw) && raw > 0) return Math.round(raw);
  return fallback;
}

export function normalizeWindowStatus(raw: string): string {
  if (typeof raw === 'string') return raw;
  return '';
}
