// Runtime normalization helpers for Harmony form-factor facts; decision tables live in harmony-continuation-policy.ts.

const KNOWN_DEVICE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  phone: 'phone',
  tablet: 'tablet',
  '2in1': '2in1',
  car: 'car',
  tv: 'tv',
  wearable: 'wearable',
  default: 'default',
});

export function normalizeHarmonyDeviceType(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return KNOWN_DEVICE_TYPES[key] ?? 'default';
}

export function positiveRounded(raw: number, fallback: number): number {
  if (Number.isFinite(raw) && raw > 0) return Math.round(raw);
  return fallback;
}
