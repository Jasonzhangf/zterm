import { useState } from 'react';
import { TERMINAL_THEME_OPTIONS, getTerminalThemePreset } from '@zterm/shared';
import type { BridgeSettings } from '../../lib/bridge-settings';
import { terminalThemeLabel } from '../../lib/mobile-ui';
import { SettingsSectionTitle, settingsSectionStyle } from './SettingsSection';
import { AmbientButton } from '../ambient';

interface TerminalThemeSectionProps {
  previewThemeId: (id: BridgeSettings['terminalThemeId']) => string;
  terminalThemeId: BridgeSettings['terminalThemeId'];
  onSelectTheme: (themeId: BridgeSettings['terminalThemeId']) => void;
}

export function TerminalThemeSection({
  previewThemeId,
  terminalThemeId,
  onSelectTheme,
}: TerminalThemeSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const selectedTerminalTheme = getTerminalThemePreset(terminalThemeId);

  return (
    <div style={settingsSectionStyle()} data-testid="terminal-theme-section">
      <AmbientButton
        variant="settings-disclosure"
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        <SettingsSectionTitle>终端配色</SettingsSectionTitle>
        <span
          data-testid="terminal-theme-summary"
          style={{
            minWidth: 0,
            fontSize: '13px',
            color: 'var(--zterm-settings-muted)',
            fontWeight: 700,
            overflowWrap: 'anywhere',
          }}
        >
          {terminalThemeLabel(selectedTerminalTheme)} · {expanded ? '收起 ▴' : '展开 ▾'}
        </span>
      </AmbientButton>
      {expanded ? (
        <div
          data-testid="terminal-theme-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
            gap: '10px',
          }}
        >
          {TERMINAL_THEME_OPTIONS.map((theme) => {
            const active = terminalThemeId === theme.id;
            const preview = getTerminalThemePreset(previewThemeId(theme.id));
            return (
              <AmbientButton
                key={theme.id}
                type="button"
                aria-pressed={active}
                data-theme-id={theme.id}
                data-testid={`terminal-theme-card-${theme.id}`}
                onClick={() => onSelectTheme(theme.id)}
                style={{
                  width: '100%',
                  height: 'auto',
                  minWidth: 0,
                  minHeight: '44px',
                  boxSizing: 'border-box',
                  display: 'block',
                  padding: '10px 12px',
                  borderRadius: '14px',
                  border: active
                    ? '2px solid var(--zterm-settings-accent)'
                    : '1px solid var(--zterm-settings-border)',
                  backgroundColor: active
                    ? 'color-mix(in srgb, var(--zterm-settings-accent) 10%, var(--zterm-settings-surface))'
                    : 'var(--zterm-settings-surface)',
                  color: 'var(--zterm-settings-text)',
                  textShadow: 'none',
                  textAlign: 'left',
                  whiteSpace: 'normal',
                  overflowWrap: 'anywhere',
                }}
              >
                <div
                  data-testid={`terminal-theme-card-header-${theme.id}`}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '4px 8px',
                  }}
                >
                  <span style={{ minWidth: 0, fontSize: '14px', fontWeight: 800 }}>{terminalThemeLabel(theme)}</span>
                  {active ? (
                    <span style={{ fontSize: '12px', fontWeight: 800, color: 'var(--zterm-settings-accent)' }}>
                      已选中
                    </span>
                  ) : null}
                </div>

                <div
                  data-testid={`terminal-theme-colors-${theme.id}`}
                  style={{
                    marginTop: '8px',
                    display: 'grid',
                    gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
                    overflow: 'hidden',
                    borderRadius: '6px',
                  }}
                >
                  {preview.colors.map((color, index) => (
                    <div key={`${theme.id}-${index}`} style={{ height: '8px', backgroundColor: color }} />
                  ))}
                </div>
                <div
                  data-testid={`terminal-theme-sample-${theme.id}`}
                  style={{
                    marginTop: '6px',
                    padding: '6px 8px',
                    borderRadius: '6px',
                    fontSize: '12px',
                    lineHeight: 1.4,
                    color: preview.foreground,
                    backgroundColor: preview.background,
                    whiteSpace: 'normal',
                    overflowWrap: 'anywhere',
                  }}
                >
                  ls ~/workspace$
                </div>
              </AmbientButton>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
