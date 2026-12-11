import { forwardRef, type CSSProperties, type TextareaHTMLAttributes } from 'react';
import { stripAmbientFieldMaterial } from './ambient-field-style';

export type AmbientTextareaVariant = 'settings' | 'settings-multiline';

export interface AmbientTextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  variant?: AmbientTextareaVariant;
}

const BASE_TEXTAREA_STYLE: CSSProperties = {
  width: '100%',
  borderRadius: '12px',
  border: '1px solid var(--zterm-skeu-edge-dark)',
  backgroundColor: 'var(--zterm-skeu-well)',
  color: 'var(--zterm-skeu-text)',
  boxShadow: 'var(--zterm-skeu-inset-shadow)',
  textShadow: 'none',
  fontSize: '15px',
  padding: '10px 12px',
  boxSizing: 'border-box',
  minWidth: 0,
};

export const AMBIENT_TEXTAREA_VARIANT_STYLE_TABLE: Readonly<
  Record<AmbientTextareaVariant, CSSProperties>
> = Object.freeze({
  settings: { ...BASE_TEXTAREA_STYLE, minHeight: '48px' },
  'settings-multiline': { ...BASE_TEXTAREA_STYLE, minHeight: '84px', resize: 'vertical' },
});

export const AmbientTextarea = forwardRef<HTMLTextAreaElement, AmbientTextareaProps>(
  function AmbientTextarea({ variant = 'settings', style, className, ...props }, ref) {
    const ambientClass = ['ambient', 'ambient-control', 'amb-field', 'amb-chamfer', className].filter(Boolean).join(' ');
    const materialStyle = AMBIENT_TEXTAREA_VARIANT_STYLE_TABLE[variant] ?? AMBIENT_TEXTAREA_VARIANT_STYLE_TABLE.settings;
    return (
      <textarea
        ref={ref}
        className={ambientClass}
        style={{
          ...materialStyle,
          ...stripAmbientFieldMaterial(style),
        }}
        {...props}
      />
    );
  },
);
