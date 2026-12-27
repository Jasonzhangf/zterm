import { forwardRef, type CSSProperties, type SelectHTMLAttributes } from 'react';
import { stripAmbientFieldMaterial } from './ambient-field-style';

export type AmbientSelectVariant = 'settings';

export interface AmbientSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  variant?: AmbientSelectVariant;
}

export const AMBIENT_SELECT_VARIANT_STYLE_TABLE: Readonly<
  Record<AmbientSelectVariant, CSSProperties>
> = Object.freeze({
  settings: {
    width: '100%',
    height: 'auto',
    minHeight: '44px',
    lineHeight: '22px',
    verticalAlign: 'middle',
    borderRadius: '8px',
    border: '1px solid var(--zterm-settings-border)',
    colorScheme: 'inherit',
    backgroundColor: 'var(--zterm-settings-field)',
    color: 'var(--zterm-settings-text)',
    fontSize: '15px',
    padding: '10px 12px',
    boxSizing: 'border-box',
    minWidth: 0 } });

export const AmbientSelect = forwardRef<HTMLSelectElement, AmbientSelectProps>(
  function AmbientSelect({ variant = 'settings', style, className, ...props }, ref) {
    const ambientClass = ['ambient', 'ambient-control', 'amb-select', 'amb-chamfer', className].filter(Boolean).join(' ');
    const materialStyle = AMBIENT_SELECT_VARIANT_STYLE_TABLE[variant] ?? AMBIENT_SELECT_VARIANT_STYLE_TABLE.settings;
    return (
      <select
        ref={ref}
        className={ambientClass}
        style={{
          ...materialStyle,
          ...stripAmbientFieldMaterial(style) }}
        {...props}
      />
    );
  },
);
