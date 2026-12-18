import { decideRow } from '../fsm/table-engine';
import { createStorageSchemaTable } from '../fsm/storage-schema-table';

export const VIRTUAL_DISPLAY_SIZE_BOUNDS = {
  minWidth: 320,
  maxWidth: 4096,
  minHeight: 320,
  maxHeight: 4096,
  maxArea: 8_388_608,
  defaultWidth: 1280,
  defaultHeight: 800,
} as const;

export interface VirtualDisplayDimensions {
  width: number;
  height: number;
}

// @table:decisions object=VirtualDisplaySizeValidation module=virtual-display-size
const VIRTUAL_DISPLAY_SIZE_RULES = [
  { evenInRange: false, withinArea: null, error: '虚拟扩展屏宽高必须为偶数且范围为 320–4096' },
  { evenInRange: true, withinArea: false, error: '虚拟扩展屏面积不能超过 8388608 像素' },
  { evenInRange: true, withinArea: true, error: null },
] as const;

export function validateVirtualDisplayDimensions(width: number, height: number): string | null {
  const isEvenInRange =
    Number.isInteger(width)
    && Number.isInteger(height)
    && width >= VIRTUAL_DISPLAY_SIZE_BOUNDS.minWidth
    && width <= VIRTUAL_DISPLAY_SIZE_BOUNDS.maxWidth
    && height >= VIRTUAL_DISPLAY_SIZE_BOUNDS.minHeight
    && height <= VIRTUAL_DISPLAY_SIZE_BOUNDS.maxHeight
    && width % 2 === 0
    && height % 2 === 0;
  const withinArea = isEvenInRange && width * height <= VIRTUAL_DISPLAY_SIZE_BOUNDS.maxArea;
  const matched = decideRow(
    VIRTUAL_DISPLAY_SIZE_RULES,
    (row) => row.evenInRange === isEvenInRange && (row.withinArea === null || row.withinArea === withinArea),
  );
  return matched.error;
}

export const VIRTUAL_DISPLAY_SIZE_STORAGE_KEY = 'zterm:virtual-display-size:v1';

const VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE = createStorageSchemaTable({
  size: {
    kind: 'custom',
    key: VIRTUAL_DISPLAY_SIZE_STORAGE_KEY,
    fallback: null as VirtualDisplayDimensions | null,
    parse: (raw: string | null): VirtualDisplayDimensions | null => {
      if (!raw) return null;
      try {
        const obj = JSON.parse(raw) as { width?: unknown; height?: unknown } | null;
        if (!obj || typeof obj !== 'object') return null;
        const w = Number(obj.width);
        const h = Number(obj.height);
        if (validateVirtualDisplayDimensions(w, h) !== null) return null;
        return { width: w, height: h };
      } catch {
        return null;
      }
    },
    serialize: (val: VirtualDisplayDimensions | null): string | null =>
      val ? JSON.stringify(val) : null,
  },
});

export function readSavedVirtualDisplayDimensions(): VirtualDisplayDimensions | null {
  return VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE.size.read();
}

export function writeSavedVirtualDisplayDimensions(width: number, height: number): boolean {
  if (validateVirtualDisplayDimensions(width, height) !== null) return false;
  return VIRTUAL_DISPLAY_SIZE_STORAGE_TABLE.size.write({ width, height });
}
