import { describe, expect, it } from 'vitest';
import { resolveStandardTmuxSocketArgs } from '../../electron/standard-tmux-socket';

const HOME_FIXTURE = '/Users/zterm-fixture';

describe('mac standard tmux socket args', () => {
  it.each([
    ['targets the shared standard socket when it exists', () => resolveStandardTmuxSocketArgs({ platform: 'darwin', homeDir: HOME_FIXTURE, uid: 501, hasStandardSocket: true, }), ['-S', `${HOME_FIXTURE}/.tmux/run/tmux-501/default`]],
    ['falls back to the tmux CLI default when the standard socket is absent', () => resolveStandardTmuxSocketArgs({ platform: 'darwin', homeDir: HOME_FIXTURE, uid: 501, hasStandardSocket: false, }), []],
    ['falls back to the tmux CLI default when HOME is missing', () => resolveStandardTmuxSocketArgs({ platform: 'darwin', homeDir: undefined, uid: 501, hasStandardSocket: true, }), []],
    ['falls back to the tmux CLI default when the uid is unavailable', () => resolveStandardTmuxSocketArgs({ platform: 'linux', homeDir: HOME_FIXTURE, uid: undefined, hasStandardSocket: true, }), []],
    ['falls back to the tmux CLI default on non-unix platforms', () => resolveStandardTmuxSocketArgs({ platform: 'win32', homeDir: HOME_FIXTURE, uid: 501, hasStandardSocket: true, }), []],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toEqual(expected);
  });









});
