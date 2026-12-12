import { forwardRef, type CSSProperties, type InputHTMLAttributes } from 'react';
import { stripAmbientFieldMaterial } from './ambient-field-style';

export type AmbientInputVariant = 'settings';

export interface AmbientInputProps extends InputHTMLAttributes<HTMLInputElement> {
  variant?: AmbientInputVariant;
}

export const AMBIENT_INPUT_VARIANT_STYLE_TABLE: Readonly<
  Record<AmbientInputVariant, CSSProperties>
> = Object.freeze({
  settings: {
    width: '100%',
    minHeight: '44px',
    borderRadius: '12px',
    border: '1px solid var(--zterm-skeu-edge-dark)',
    backgroundColor: 'var(--zterm-skeu-well)',
    color: 'var(--zterm-skeu-text)',
    boxShadow: 'var(--zterm-skeu-inset-shadow)',
    textShadow: 'none',
    fontSize: '15px',
    padding: '0 12px',
    boxSizing: 'border-box',
    minWidth: 0,
  },
});

const CHECKBOX_GEOMETRY_STYLE: CSSProperties = {
  width: '18px',
  height: '18px',
  minWidth: '18px',
  minHeight: '18px',
  padding: 0,
  margin: 0,
  flex: '0 0 18px',
};

export const AmbientInput = forwardRef<HTMLInputElement, AmbientInputProps>(
  function AmbientInput({ variant = 'settings', style, className, ...props }, ref) {
    const ambientClass = ['ambient', 'ambient-control', 'amb-field', 'amb-chamfer', className].filter(Boolean).join(' ');
    const materialStyle = AMBIENT_INPUT_VARIANT_STYLE_TABLE[variant] ?? AMBIENT_INPUT_VARIANT_STYLE_TABLE.settings;
    return (
      <input
        ref={ref}
        className={ambientClass}
        style={{
          ...materialStyle,
          ...(props.type === 'checkbox' ? CHECKBOX_GEOMETRY_STYLE : null),
          ...stripAmbientFieldMaterial(style),
        }}
        {...props}
      />
    );
  },
);
