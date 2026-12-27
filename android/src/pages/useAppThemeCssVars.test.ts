import { expect, it } from 'vitest';
import { resolveSettingsTheme } from '../lib/mobile-ui';
import { buildAppRootContainerStyle } from './useAppThemeCssVars';

it('projects the dark info role independently of the settings accent', () => {
  expect(buildAppRootContainerStyle(resolveSettingsTheme('black'))).toMatchObject({
    '--zterm-dialog-info': '#86b8dc',
    '--zterm-dialog-info-soft': 'rgba(134,184,220,0.14)',
    '--zterm-dialog-info-border': 'rgba(134,184,220,0.38)',
  });
});
