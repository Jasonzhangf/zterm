// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';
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

const evalValidateVirtualDisplay = makeV3Chip<
  { readonly op: 'validate-virtual-display'; readonly width: number; readonly height: number },
  { readonly error: string | null }
>('remote_window_stage_misc_eval');

export function validateVirtualDisplayDimensions(width: number, height: number): string | null {
  return evalValidateVirtualDisplay({
    op: 'validate-virtual-display',
    width,
    height,
  }).error;
}

export const VIRTUAL_DISPLAY_SIZE_STORAGE_KEY = 'zterm:virtual-display-size:v1';

function parseVirtualDisplayJson(raw: string): VirtualDisplayDimensions | null {
  try {
    const obj = JSON.parse(raw) as { width?: unknown; height?: unknown } | null;
    const validObject = Boolean(obj) && typeof obj === 'object';
    const w = (validObject && Number(obj?.width)) || Number.NaN;
    const h = (validObject && Number(obj?.height)) || Number.NaN;
    const ok = validObject && validateVirtualDisplayDimensions(w, h) === null;
    return (ok && { width: w, height: h }) || null;
  } catch (err) {
    return (err === null && { width: 0, height: 0 }) || null;
  }
}

function parseSavedVirtualDisplay(raw: string | null): VirtualDisplayDimensions | null {
  return (raw && parseVirtualDisplayJson(raw)) || null;
}

function serializeSavedVirtualDisplay(val: VirtualDisplayDimensions | null): string | null {
  return (val && JSON.stringify(val)) || null;
}

const VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE = createStorageSchemaTable({
  size: {
    kind: 'custom',
    key: VIRTUAL_DISPLAY_SIZE_STORAGE_KEY,
    fallback: null as VirtualDisplayDimensions | null,
    parse: parseSavedVirtualDisplay,
    serialize: serializeSavedVirtualDisplay,
  },
});

export function readSavedVirtualDisplayDimensions(): VirtualDisplayDimensions | null {
  return VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE.size.read();
}

export function writeSavedVirtualDisplayDimensions(width: number, height: number): boolean {
  return validateVirtualDisplayDimensions(width, height) === null
    && VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE.size.write({ width, height });
}
