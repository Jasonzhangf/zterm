export type LayoutProfile = 'phone-single' | 'wide-2col' | 'wide-3col';

export interface LayoutProfileInput {
  width: number;
  height?: number;
}

export interface LayoutResolution {
  profile: LayoutProfile;
  columns: number;
}

export function resolveLayoutProfile({ width }: LayoutProfileInput): LayoutResolution {
return (width >= 1680) ? ({ profile: 'wide-3col', columns: 3 }) : (width >= 1040) ? ({ profile: 'wide-2col', columns: 2 }) : ({ profile: 'phone-single', columns: 1 });
}

export function clampVisibleColumns(requestedColumns: number, slotCount: number) {
  return Math.max(1, Math.min(requestedColumns, slotCount));
}
