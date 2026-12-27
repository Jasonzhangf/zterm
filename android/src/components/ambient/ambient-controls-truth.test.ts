import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { DESIGN_TOKENS } from '@zterm/shared/react/design-tokens';
import { SHELL_PALETTE } from '@zterm/shared/react/shell-palette';

const root = process.cwd();

function read(relativePath: string) {
  return readFileSync(join(root, relativePath), 'utf8');
}

const AMBIENT_OWNER_FILES = [
  'src/components/ambient/AmbientButton.tsx',
  'src/components/ambient/AmbientInput.tsx',
  'src/components/ambient/AmbientSelect.tsx',
  'src/components/ambient/AmbientTextarea.tsx',
];

describe('flat control ownership truth', () => {
  it('uses the local stage color around the remote image in either skin', () => {
    const css = read('src/index.css');
    expect(css.match(/--zterm-video-bg:[^;]+;/g)).toEqual(['--zterm-video-bg: var(--zterm-stage-bg);']);
  });

  it('keeps the shared control owner present and exported', () => {
    expect(existsSync(join(root, 'src/components/ambient/AmbientButton.tsx'))).toBe(true);
    expect(existsSync(join(root, 'src/components/ambient/AmbientInput.tsx'))).toBe(true);
    expect(existsSync(join(root, 'src/components/ambient/AmbientSelect.tsx'))).toBe(true);
    expect(existsSync(join(root, 'src/components/ambient/AmbientTextarea.tsx'))).toBe(true);
    const barrel = read('src/components/ambient/index.ts');
    expect(barrel).toContain('AmbientButton');
    expect(barrel).toContain("export type { AmbientButtonProps, AmbientButtonVariant }");
    expect(barrel).toContain('AmbientInput');
    expect(barrel).toContain('AmbientSelect');
    expect(barrel).toContain('AmbientTextarea');
  });

  it('keeps migrated page buttons consuming AmbientButton instead of local variant styles', () => {
    const connectionsPage = read('src/pages/ConnectionsPage.tsx');
    const connectionsSavedSection = read('src/pages/ConnectionsSavedServersSection.tsx');
    const connectionsWorkspaceSection = read('src/pages/ConnectionsWorkspacePickerSection.tsx');
    const connectionsPageSurfaces = [
      connectionsPage,
      connectionsSavedSection,
      connectionsWorkspaceSection,
    ].join('\n');
    const connectionPropertiesPage = read('src/pages/ConnectionPropertiesPage.tsx');
    expect(connectionsPage).toContain("import { AmbientButton } from '../components/ambient';");
    expect(connectionsPage).not.toMatch(/<button\b/);
    expect(connectionsSavedSection).not.toMatch(/<button\b/);
    expect(connectionsWorkspaceSection).not.toMatch(/<button\b/);
    expect(connectionsPageSurfaces).toContain('variant="settings"');
    expect(connectionsPageSurfaces).toContain('variant="accent"');
    expect(connectionsPageSurfaces).toContain('variant="accent-wide"');
    expect(connectionsPageSurfaces).toContain('variant="active-session"');
    expect(connectionsPageSurfaces).toContain('variant="saved-open"');
    expect(connectionPropertiesPage).toContain("from '../components/ambient'");
    expect(connectionPropertiesPage).toContain('AmbientButton');
    expect(connectionPropertiesPage).toContain('AmbientTextarea');
    expect(connectionPropertiesPage).not.toMatch(/<button\b/);
    expect(connectionPropertiesPage).toContain('variant="back"');
    expect(connectionPropertiesPage).toContain('variant="save"');
    expect(connectionPropertiesPage).toContain('variant="compact-accent"');
    expect(connectionPropertiesPage).toContain('variant="option"');
    expect(connectionPropertiesPage).toContain('variant="option-strong"');
    expect(connectionPropertiesPage).toContain('variant="discover"');
    expect(connectionPropertiesPage).toContain('variant="outline"');
  });

  it('keeps SettingsPage consuming shared controls instead of local control styles', () => {
    const settingsPage = read('src/pages/SettingsPage.tsx');
    expect(settingsPage).toContain(
      "import {\n  AmbientButton,\n  AmbientInput,\n  AmbientSelect,\n} from '../components/ambient';",
    );
    expect(settingsPage).not.toMatch(/<(?:button|input|select|textarea)\b/);
    expect(settingsPage).toContain('variant="settings-back"');
    expect(settingsPage).toContain('variant="settings-save"');
    expect(settingsPage).toContain('variant="settings-segment"');
    expect(settingsPage).toContain('variant="settings-toggle"');
    expect(settingsPage).toContain('variant="settings-skin-option"');
    expect(settingsPage).toContain('<AmbientInput');
    expect(settingsPage).toContain('<AmbientSelect');
    expect(settingsPage).not.toContain('AmbientTextarea');
  });

  it('keeps remaining live terminal surfaces consuming shared controls', () => {
    const files = [
      'src/components/terminal/TerminalQuickBar.tsx',
      'src/components/tmux/TmuxSessionPickerSheet.tsx',
      'src/components/terminal/SessionScheduleSheet.tsx',
      'src/components/terminal/FileTransferSheet.tsx',
      'src/components/terminal/AttachmentDrawer.tsx',
      'src/components/terminal/ResourceBottomSheet.tsx',
      'src/components/terminal/RemoteScreenshotSheet.tsx',
      'src/components/terminal/RemoteWindowMorePanel.tsx',
      'src/components/terminal/RemoteWindowOverlayController.tsx',
      'src/components/terminal/RemoteWindowTargetPicker.tsx',
      'src/components/terminal/RemoteWindowLockedToolbar.tsx',
      'src/components/terminal/RemoteWindowAppSwitch.tsx',
    ];
    for (const file of files) {
      const source = read(file);
      expect(source).not.toMatch(/<(?:\/?)(?:button|input|select|textarea)\b/);
    }
  });

  it('keeps the shared owner free of business imports and skeuomorphic material tokens', () => {
    const owner = read('src/components/ambient/AmbientButton.tsx');
    expect(owner).not.toMatch(/from ['"](?:\.\.\/)+(?:contexts|server|components\/TerminalView)/);
    expect(owner).not.toMatch(/from ['"].*(?:session|transport|mirror|renderer|buffer)/i);
    for (const file of AMBIENT_OWNER_FILES) {
      const source = read(file);
      expect(source, `${file} must not reference legacy skeu tokens`).not.toContain('--zterm-skeu-');
      expect(source, `${file} must not emit inline shadows`).not.toMatch(/boxShadow|textShadow|backdropFilter/);
      expect(source, `${file} must not emit gradients`).not.toMatch(/(?:linear|radial|conic)-gradient\(/);
    }
  });

  it('replaces ambient.css with the flat control stylesheet and keeps class wiring', () => {
    const indexCss = read('src/index.css');
    expect(indexCss).toContain('@import "./zterm-controls.css";');
    expect(existsSync(join(root, 'src/ambient.css'))).toBe(false);

    const controlsCss = read('src/zterm-controls.css');
    for (const token of [
      '--amb-panel-bg',
      '--amb-panel-surface',
      '--amb-panel-active',
      '--amb-panel-text',
      '--amb-panel-muted',
      '--amb-panel-border',
      '--amb-panel-accent',
      '--amb-panel-accent-border',
      '--amb-panel-shadow',
    ]) {
      expect(controlsCss, `zterm-controls.css missing ${token}`).toContain(`${token}:`);
    }
    expect(controlsCss).toContain('--amb-panel-bg: var(--zterm-panel-bg);');
    expect(controlsCss).toContain('--amb-panel-shadow: transparent;');
    expect(controlsCss).toContain('.amb-button');
    expect(controlsCss).toContain('.amb-field');
    expect(controlsCss).toContain('.amb-select');
    expect(controlsCss).toContain('min-height: 32px');
    expect(controlsCss).toContain('outline: 2px solid var(--design-focus');
    expect(controlsCss).not.toMatch(/box-shadow|backdrop-filter|(?:linear|radial|conic)-gradient\(/);

    for (const file of AMBIENT_OWNER_FILES) {
      const owner = read(file);
      expect(owner).toContain("'ambient-control'");
      expect(owner).toContain("'amb-chamfer'");
    }
  });

  it('routes shared control surfaces through flat settings tokens', () => {
    for (const file of AMBIENT_OWNER_FILES) {
      const owner = read(file);
      expect(owner).toMatch(/var\(--zterm-settings-(?:surface|field)/);
      expect(owner).toContain('var(--zterm-settings-border)');
      expect(owner).toContain('var(--zterm-settings-text)');
    }
    const button = read('src/components/ambient/AmbientButton.tsx');
    expect(button).toContain('var(--zterm-settings-accent)');
    expect(button).toContain('var(--zterm-settings-accent-text)');
    expect(button).toContain('var(--zterm-settings-accent-soft)');
    expect(button).toContain("borderRadius: '8px'");

    const controlsCss = read('src/zterm-controls.css');
    expect(controlsCss).not.toContain('--zterm-skeu-');
    expect(controlsCss).not.toContain('data-terminal-shell-skin="black"');
  });

  it('removes the raised control depth option and persisted setting', () => {
    const indexCss = read('src/index.css');
    expect(indexCss).not.toContain('data-control-depth');
    expect(read('src/pages/useAppThemeCssVars.ts')).not.toContain('controlDepth');
    expect(read('src/pages/SettingsPage.tsx')).not.toContain('raisedControls');
    expect(read('../packages/shared/src/connection/bridge-settings.ts')).not.toContain('raisedControls');
  });

  it('keeps quickbar and the floating panel on ambient tokens without local color literals', () => {
    const quickBar = read('src/components/terminal/TerminalQuickBar.tsx');
    expect(quickBar).toContain('className="zterm-neo-quickbar"');
    expect(read('src/components/terminal/FloatingQuickMenuOverlay.tsx')).toContain(
      'className="ambient ambient-control amb-surface zterm-quick-input-panel"',
    );
    expect(quickBar).toContain('var(--zterm-panel-bg)');
    expect(quickBar).not.toContain('mobileTheme');
    expect(quickBar).not.toMatch(/\brgba\s*\(/);
  });

  it('derives settings themes and shell palettes from the DESIGN.md baseline tokens', () => {
    expect(SHELL_PALETTE.light.panelBg).toBe(DESIGN_TOKENS.light.background);
    expect(SHELL_PALETTE.light.panelSurface).toBe(DESIGN_TOKENS.light.surface);
    expect(SHELL_PALETTE.light.panelActive).toBe(DESIGN_TOKENS.light.selection);
    expect(SHELL_PALETTE.black.panelBg).toBe(DESIGN_TOKENS.dark.background);
    expect(SHELL_PALETTE.black.panelSurface).toBe(DESIGN_TOKENS.dark.surface);
    expect(SHELL_PALETTE.black.panelActive).toBe(DESIGN_TOKENS.dark.selection);

    const mobileUi = read('src/lib/mobile-ui.ts');
    expect(mobileUi).toContain('DESIGN_TOKENS[skin]');
    expect(mobileUi).toContain("shadow: 'none'");
    expect(mobileUi).not.toContain("'#16191f'");
    expect(mobileUi).not.toContain("'#20252d'");

    const indexCss = read('src/index.css');
    expect(indexCss).toContain('--zterm-panel-accent: #1a1c1e;');
    expect(indexCss).toContain('--zterm-panel-accent: #eceef0;');
    expect(indexCss).not.toContain('--zterm-panel-accent: #128354;');
    expect(indexCss).not.toContain('linear-gradient(');
    expect(indexCss).not.toContain('box-shadow');
    expect(indexCss).not.toContain('backdrop-filter');
  });

  it('shows focus rings only after keyboard tab navigation', () => {
    const indexCss = read('src/index.css');
    for (const selector of ['button', '[role="button"]', 'input', 'textarea', 'select', 'a', 'summary', 'label']) {
      expect(indexCss).toContain(
        `[data-zterm-input-modality="keyboard"] ${selector}:focus-visible`,
      );
    }
    for (const selector of [
      '.zterm-neo-header button',
      '.zterm-neo-quickbar > button',
      '.zterm-neo-quickbar [data-quickbar-shell-row="true"] button',
    ]) {
      expect(indexCss).toContain(
        `[data-zterm-input-modality="keyboard"] ${selector}:focus-visible`,
      );
      expect(indexCss).not.toMatch(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:focus-visible`, 'm'));
    }
    expect(read('src/main.tsx')).toContain('installInputModalityRuntime();');
  });

  it('keeps the black skin on a layered graphite ramp instead of flat black', () => {
    const indexCss = read('src/index.css');
    const blackStart = indexCss.indexOf('[data-terminal-shell-skin="black"] {');
    expect(blackStart).toBeGreaterThanOrEqual(0);
    const blackEnd = indexCss.indexOf('}', blackStart);
    const blackBlock = indexCss.slice(blackStart, blackEnd);

    const tokenValue = (name: string) => {
      const role = { 'zterm-panel-bg': 'panelBg', 'zterm-panel-surface': 'panelSurface', 'zterm-panel-active': 'panelActive' }[name] as keyof typeof SHELL_PALETTE.black | undefined;
      if (role) {
        expect(blackBlock).toContain(`--${name}: var(--black-${role});`);
        return SHELL_PALETTE.black[role];
      }
      const match = blackBlock.match(new RegExp(`--${name}: (#[0-9a-f]{6});`));
      expect(match, `missing --${name}`).not.toBeNull();
      return match?.[1] ?? '';
    };
    const relativeLuminance = (hex: string) => {
      const linear = [1, 3, 5].map((offset) => {
        const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    };

    const ramp = ['shell-bg', 'stage-bg', 'panel-bg', 'panel-surface', 'panel-active'].map((tier) => ({
      tier,
      value: tokenValue(`zterm-${tier}`),
    }));
    for (const step of ramp) {
      expect(step.value, `${step.tier} must stay off pure black`).not.toBe('#000000');
    }
    for (let index = 1; index < ramp.length; index += 1) {
      const previous = relativeLuminance(ramp[index - 1].value);
      const current = relativeLuminance(ramp[index].value);
      expect(current, `${ramp[index].tier} must read above ${ramp[index - 1].tier}`).toBeGreaterThan(
        previous * 1.15,
      );
    }
    expect(relativeLuminance(ramp[0].value), 'black shell must be deeper than the old graphite tier').toBeLessThan(
      relativeLuminance('#16191f'),
    );
    expect(blackBlock).toContain('--zterm-neo-raised-bg: var(--zterm-panel-surface);');
    expect(blackBlock).toContain('--zterm-neo-header-bg: var(--zterm-panel-surface);');
  });

  it('does not use theme accents as solid primary-control fills in page-local styles', () => {
    const files = [
      'src/App.tsx',
      'src/components/settings/AppUpdateSection.tsx',
      'src/components/settings/ConnectionConfigSection.tsx',
      'src/components/terminal/AttachmentDrawer.tsx',
      'src/components/terminal/FileTransferSheet.tsx',
      'src/components/terminal/RemoteScreenshotSheet.tsx',
      'src/components/terminal/RenameDialog.tsx',
      'src/components/terminal/ResourceBottomSheet.tsx',
      'src/components/terminal/SessionScheduleSheet.tsx',
      'src/components/terminal/TerminalQuickBar.tsx',
      'src/components/terminal/ZtermDialog.tsx',
      'src/components/terminal/remote-window-overlay-styles.ts',
      'src/components/tmux/TmuxSessionPickerSheet.tsx',
      'src/pages/ConnectionsPage.tsx',
    ];
    const forbidden = [
      /background(?:Color)?:\s*['"]var\(--zterm-(?:settings|panel)-accent\)['"]/,
      /background(?:Color)?:\s*['"]var\(--zterm-(?:settings|panel)-accent-soft\)['"]/,
      /background(?:Color)?:\s*mobileTheme\.colors\.accentSoft/,
      /actionButtonStyle\(\s*SHEET_ACCENT\s*,/,
    ];
    for (const file of files) {
      const source = read(file);
      for (const pattern of forbidden) {
        expect(source, `${file} must not paint page-local accent fills`).not.toMatch(pattern);
      }
    }
  });
});