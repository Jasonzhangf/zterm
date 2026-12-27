import {
  forwardRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type PointerEvent } from 'react';

export type AmbientButtonVariant =
  | 'quickbar'
  | 'settings'
  | 'settings-disclosure'
  | 'settings-back'
  | 'settings-save'
  | 'settings-segment'
  | 'settings-toggle'
  | 'settings-skin-option'
  | 'terminal-pane-menu'
  | 'terminal-route-badge'
  | 'accent'
  | 'accent-wide'
  | 'active-session'
  | 'saved-open'
  | 'back'
  | 'save'
  | 'compact-accent'
  | 'compact-accent-shadow'
  | 'option'
  | 'option-strong'
  | 'discover'
  | 'outline';

export interface AmbientButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: AmbientButtonVariant;
  selected?: boolean;
}

const commonButtonStyle: CSSProperties = {
  border: '1px solid var(--zterm-settings-border)',
  backgroundColor: 'var(--zterm-settings-surface)',
  color: 'var(--zterm-settings-text)',
  transition: 'background-color 140ms ease, border-color 140ms ease, color 140ms ease' };

const accentButtonStyle: CSSProperties = {
  border: '1px solid var(--zterm-settings-accent)',
  backgroundColor: 'var(--zterm-settings-accent)',
  color: 'var(--zterm-settings-accent-text)' };

interface AmbientButtonVariantSpec {
  readonly accent?: boolean;
  readonly selectableSurface?: boolean;
  readonly selectableBorder?: boolean;
  readonly style: CSSProperties;
}

export const AMBIENT_BUTTON_VARIANT_SPEC_TABLE: Readonly<
  Record<AmbientButtonVariant, AmbientButtonVariantSpec>
> = Object.freeze({
  quickbar: { style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 } },
  settings: {
    style: {
      minWidth: '44px',
      height: '40px',
      padding: '0 10px',
      borderRadius: '8px',
      fontSize: '14px',
      fontWeight: 650,
      flex: '0 0 auto',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '6px' } },
  'settings-disclosure': {
    style: {
      width: '100%',
      minWidth: 0,
      height: 'auto',
      minHeight: '44px',
      boxSizing: 'border-box',
      padding: '10px 12px',
      borderRadius: '8px',
      backgroundColor: 'var(--zterm-settings-surface)',
      color: 'var(--zterm-settings-text)',
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px 12px',
      textAlign: 'left',
      whiteSpace: 'normal',
      overflowWrap: 'anywhere' } },
  'settings-back': {
    style: { width: '44px', height: '44px', borderRadius: '8px', fontSize: '22px', cursor: 'pointer' } },
  'settings-save': {
    accent: true,
    style: {
      minWidth: 'clamp(84px, 18vw, 96px)',
      height: '44px',
      borderRadius: '8px',
      fontWeight: 600,
      fontSize: '14px',
      padding: '0 14px',
      cursor: 'pointer' } },
  'settings-segment': {
    selectableSurface: true,
    style: { flex: 1, minHeight: '40px', borderRadius: '8px', fontWeight: 600, cursor: 'pointer' } },
  'settings-toggle': {
    selectableSurface: true,
    style: {
      minHeight: '40px',
      width: '100%',
      borderRadius: '8px',
      fontWeight: 600,
      fontSize: '15px',
      cursor: 'pointer',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '8px' } },
  'settings-skin-option': {
    selectableSurface: true,
    selectableBorder: true,
    style: { minHeight: '64px', borderRadius: '8px', cursor: 'pointer', textAlign: 'left', padding: '10px 12px' } },
  'terminal-pane-menu': {
    selectableSurface: true,
    selectableBorder: true,
    style: {
      minHeight: '34px',
      borderRadius: '10px',
      fontSize: '12px',
      fontWeight: 600,
      textAlign: 'left',
      padding: '0 12px' } },
  'terminal-route-badge': {
    style: {
      position: 'absolute',
      right: '32px',
      top: '50%',
      transform: 'translateY(-50%)',
      zIndex: 2,
      minHeight: '32px',
      padding: '0 8px',
      borderRadius: '6px',
      fontSize: '11px',
      fontWeight: 650,
      lineHeight: 1.2,
      cursor: 'pointer' } },
  accent: {
    accent: true,
    style: {
      width: '40px',
      height: '40px',
      borderRadius: '8px',
      lineHeight: 1,
      flex: '0 0 auto',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center' } },
  'accent-wide': {
    accent: true,
    style: {
      marginTop: '6px',
      minHeight: '40px',
      padding: '0 14px',
      borderRadius: '8px',
      fontSize: '14px',
      fontWeight: 600,
      display: 'inline-flex',
      alignItems: 'center',
      gap: '8px',
      cursor: 'pointer' } },
  'active-session': {
    selectableSurface: true,
    selectableBorder: true,
    style: {
      width: '100%',
      minHeight: '68px',
      padding: '10px 12px',
      borderRadius: '8px',
      display: 'grid',
      gridTemplateColumns: 'auto 1fr auto',
      alignItems: 'center',
      gap: '12px',
      textAlign: 'left',
      minWidth: 0 } },
  'saved-open': {
    style: {
      flex: '1 1 12rem',
      minHeight: '72px',
      padding: '10px 12px',
      border: '1px solid transparent',
      backgroundColor: 'transparent',
      color: 'inherit',
      display: 'grid',
      gridTemplateColumns: 'auto minmax(0, 1fr)',
      alignItems: 'center',
      gap: '12px',
      textAlign: 'left',
      minWidth: 0 } },
  back: {
    style: { width: '44px', height: '44px', borderRadius: '8px', fontSize: '22px', cursor: 'pointer' } },
  save: {
    accent: true,
    style: {
      minWidth: '84px',
      height: '44px',
      borderRadius: '8px',
      fontWeight: 600,
      fontSize: '14px',
      padding: '0 14px',
      cursor: 'pointer' } },
  'compact-accent': {
    accent: true,
    style: { borderRadius: '8px', minHeight: '38px', padding: '0 12px', fontWeight: 650, fontSize: '14px', cursor: 'pointer' } },
  'compact-accent-shadow': {
    accent: true,
    style: { borderRadius: '8px', minHeight: '38px', padding: '0 14px', fontWeight: 600, fontSize: '14px', cursor: 'pointer' } },
  option: {
    selectableSurface: true,
    style: { borderRadius: '8px', padding: '10px 12px', cursor: 'pointer', textAlign: 'left' } },
  'option-strong': {
    selectableSurface: true,
    style: { borderRadius: '8px', padding: '10px 12px', cursor: 'pointer', fontWeight: 600 } },
  discover: {
    accent: true,
    style: { minWidth: '120px', minHeight: '38px', borderRadius: '8px', fontWeight: 600, cursor: 'pointer' } },
  outline: {
    style: {
      minHeight: '38px',
      borderRadius: '8px',
      border: '1px solid var(--zterm-settings-border)',
      backgroundColor: 'var(--zterm-settings-surface)',
      color: 'var(--zterm-settings-text)',
      fontWeight: 600,
      padding: '0 14px',
      cursor: 'pointer' } } });

function hasFlatMaterial(variant: AmbientButtonVariant, style: CSSProperties | undefined) {
  return (
    variant === 'saved-open'
    || style?.background === 'transparent'
    || style?.background === 'none'
    || style?.backgroundColor === 'transparent'
    || style?.backgroundColor === 'none'
  );
}

function resolveVariantStyle(
  variant: AmbientButtonVariant,
  selected: boolean,
): CSSProperties {
  const spec = AMBIENT_BUTTON_VARIANT_SPEC_TABLE[variant] ?? AMBIENT_BUTTON_VARIANT_SPEC_TABLE.settings;
  return {
    ...(spec.accent ? accentButtonStyle : null),
    ...spec.style,
    ...(spec.selectableBorder
      ? {
          border: `1px solid ${
            selected ? 'var(--zterm-settings-accent-border)' : 'var(--zterm-settings-border)'
          }` }
      : null),
    ...(spec.selectableSurface
      ? {
          backgroundColor: selected ? 'var(--zterm-settings-accent-soft)' : 'var(--zterm-settings-surface)',
          color: 'var(--zterm-settings-text)' }
      : null) };
}

export const AmbientButton = forwardRef<HTMLButtonElement, AmbientButtonProps>(
  function AmbientButton(
    {
      variant = 'settings',
      selected = false,
      style,
      type = 'button',
      disabled,
      className,
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      ...props
    },
    ref,
  ) {
    const ambientClass = ['ambient', 'ambient-control', 'amb-button', 'ambx-control', 'amb-chamfer', className]
      .filter(Boolean)
      .join(' ');
    const flatMaterial = hasFlatMaterial(variant, style);
    const [pressed, setPressed] = useState(false);
    const geometryOverride: CSSProperties = {};
        if ((style?.width !== undefined && style?.minWidth === undefined)) geometryOverride.minWidth = 0;
        if ((style?.height !== undefined && style?.minHeight === undefined)) geometryOverride.minHeight = 0;
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled}
        data-selected={selected ? 'true' : undefined}
        data-amb-flat={flatMaterial ? 'true' : undefined}
        data-amb-pressed={pressed && !flatMaterial ? 'true' : undefined}
        className={variant === 'quickbar' ? ['stream-action', className].filter(Boolean).join(' ') : ambientClass}
        onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
                    if ((!disabled && !flatMaterial)) {
            setPressed(true);
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }
          onPointerDown?.(event);
        }}
        onPointerUp={(event: PointerEvent<HTMLButtonElement>) => {
          setPressed(false);
                    if ((event.currentTarget.hasPointerCapture?.(event.pointerId))) event.currentTarget.releasePointerCapture?.(event.pointerId);
          onPointerUp?.(event);
        }}
        onPointerCancel={(event: PointerEvent<HTMLButtonElement>) => {
          setPressed(false);
                    if ((event.currentTarget.hasPointerCapture?.(event.pointerId))) event.currentTarget.releasePointerCapture?.(event.pointerId);
          onPointerCancel?.(event);
        }}
        onLostPointerCapture={() => setPressed(false)}
        style={{
          ...(variant === 'quickbar' ? null : commonButtonStyle),
          ...resolveVariantStyle(variant, selected),
          ...geometryOverride,
          ...(variant === 'settings-save' && disabled ? { opacity: 0.72 } : null),
          ...style,
          cursor: disabled ? 'not-allowed' : 'pointer' }}
        {...props}
      />
    );
  },
);
