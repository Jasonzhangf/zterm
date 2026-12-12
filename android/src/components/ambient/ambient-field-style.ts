import type { CSSProperties } from 'react';

export const AMBIENT_FIELD_MATERIAL_STYLE_KEYS = [
  'background',
  'backgroundColor',
  'border',
  'borderColor',
  'borderWidth',
  'borderStyle',
  'color',
  'boxShadow',
  'textShadow',
] as const satisfies ReadonlyArray<keyof CSSProperties>;

export function stripAmbientFieldMaterial(style: CSSProperties | undefined): CSSProperties {
  const geometryStyle: CSSProperties = { ...style };
  for (const key of AMBIENT_FIELD_MATERIAL_STYLE_KEYS) {
    delete geometryStyle[key];
  }
  return geometryStyle;
}
