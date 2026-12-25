// @policy-table
import { evalNetworkWasm } from './zterm-network-wasm';
import { createStorageSchemaTable } from '../fsm/storage-schema-table';

export const VIRTUAL_DISPLAY_SIZE_BOUNDS = {
  minWidth: 320,
  maxWidth: 4096,
  minHeight: 320,
  maxHeight: 4096,
  maxArea: 8_388_608,
  defaultWidth: 600,
  defaultHeight: 800,
} as const;

export interface VirtualDisplayDimensions {
  width: number;
  height: number;
}

export function validateVirtualDisplayDimensions(width: number, height: number): string | null {
  return evalNetworkWasm<{ input: { width: number; height: number } }, { error: string | null }>(
    'shared_remote_window_virtual_display_validation',
    { input: { width, height } },
  ).error;
}

export const VIRTUAL_DISPLAY_SIZE_STORAGE_KEY = 'zterm:virtual-display-size:v1';

const VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE = createStorageSchemaTable({
  size: {
    kind: 'custom',
    key: VIRTUAL_DISPLAY_SIZE_STORAGE_KEY,
    fallback: null as VirtualDisplayDimensions | null,
    parse: (raw: string | null): VirtualDisplayDimensions | null => {
      const parseRaw = (value: string): VirtualDisplayDimensions | null => {
        try {
          const obj = JSON.parse(value) as { width?: unknown; height?: unknown } | null;
          const validObject = Boolean(obj) && typeof obj === 'object';
          const w = validObject ? Number(obj!.width) : NaN;
          const h = validObject ? Number(obj!.height) : NaN;
          return validObject && validateVirtualDisplayDimensions(w, h) === null
            ? { width: w, height: h }
            : null;
        } catch {
          return null;
        }
      };
      return raw ? parseRaw(raw) : null;
    },
    serialize: (val: VirtualDisplayDimensions | null): string | null =>
      val ? JSON.stringify(val) : null,
  },
});

export function readSavedVirtualDisplayDimensions(): VirtualDisplayDimensions | null {
  return VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE.size.read();
}

export function writeSavedVirtualDisplayDimensions(width: number, height: number): boolean {
  return validateVirtualDisplayDimensions(width, height) === null
    && VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE.size.write({ width, height });
}
