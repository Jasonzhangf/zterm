import type { CSSProperties, ReactNode } from 'react';

export const settingsViewportPadding = 'clamp(12px, min(2.8vw, 2.8cqi), 24px)';
export const settingsCardPadding = 'clamp(12px, min(3vw, 3cqi), 18px)';
export const settingsInputPadding = '0 clamp(10px, 2.4cqi, 16px)';
export const settingsCardGrid: CSSProperties = {
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))',
  alignItems: 'start',
  gap: '12px',
  minWidth: 0,
};

export function settingsSectionStyle(): CSSProperties {
  return {
    borderRadius: '18px',
    padding: settingsCardPadding,
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    width: '100%',
    boxSizing: 'border-box',
    minWidth: 0,
    overflowWrap: 'anywhere',
  };
}

export function settingsInputStyle(): CSSProperties {
  return {
    width: '100%',
    minHeight: '44px',
    borderRadius: '12px',
    border: '1px solid var(--zterm-settings-border, #d5dde6)',
    backgroundColor: 'var(--zterm-settings-field, #ffffff)',
    color: 'var(--zterm-settings-text)',
    fontSize: '15px',
    padding: settingsInputPadding,
    boxSizing: 'border-box',
    minWidth: 0,
  };
}

export function SettingsSectionTitle({ children }: { children: ReactNode }) {
  return <div style={{ fontSize: '16px', fontWeight: 800 }}>{children}</div>;
}
