// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAppThemeCssVars } from '../../../android/src/pages/useAppThemeCssVars';
import { SystemBarsBridge } from '../../entry/src/main/ets/theme/SystemBarsBridge';

// Execute the script actually registered by the production ArkWeb page.
const page = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../entry/src/main/ets/pages/Index.ets'), 'utf8');
const script = page.match(/const SYSTEM_BARS_SCRIPT = `([\s\S]*?)`;/)?.[1];

function ThemeConsumer({ skin }: { skin: string }) {
  useAppThemeCssVars(skin);
  return null;
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'ZTermSystemBars');
  Reflect.deleteProperty(window, 'ZTermHarmonySystemBars');
});

it('forwards the shared theme on mount, changes and remount without retaining a second palette', () => {
  expect(script, 'ArkWeb must install the existing Web theme notification interface').toBeTruthy();
  const applyTheme = vi.fn();
  Object.assign(window, { ZTermHarmonySystemBars: { applyTheme } });
  window.eval(script!);
  const view = render(<ThemeConsumer skin="black" />);
  expect(applyTheme).toHaveBeenLastCalledWith(false, '#16191f', '#f2f5fa');
  view.rerender(<ThemeConsumer skin="light" />);
  expect(applyTheme).toHaveBeenLastCalledWith(true, '#f0f2f4', '#111315');
  view.unmount();
  render(<ThemeConsumer skin="blue" />);
  expect(applyTheme).toHaveBeenLastCalledWith(false, '#16191f', '#f2f5fa');
  expect(applyTheme).toHaveBeenCalledTimes(3);
});

it('serializes native updates and reports failures while allowing the next explicit notification', async () => {
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  const apply = vi.fn().mockImplementationOnce(() => first).mockRejectedValueOnce(new Error('window unavailable')).mockResolvedValue(undefined);
  const report = vi.fn();
  const bridge = new SystemBarsBridge(apply, report);
  bridge.applyTheme(false, '#16191f', '#f2f5fa');
  bridge.applyTheme(true, '#f0f2f4', '#111315');
  bridge.applyTheme(false, '#16191f', '#f2f5fa');
  await Promise.resolve();
  expect(apply).toHaveBeenCalledTimes(1);
  release();
  await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(3));
  expect(report).toHaveBeenCalledWith('window unavailable');
  expect(apply).toHaveBeenLastCalledWith(false, '#16191f', '#f2f5fa');
});

it('rejects malformed bridge input without native effects', async () => {
  const apply = vi.fn();
  const report = vi.fn();
  const bridge = new SystemBarsBridge(apply, report);
  bridge.applyTheme(true, 'transparent', '#111315');
  bridge.applyTheme(false, '#16191f', '');
  bridge.applyTheme('false' as unknown as boolean, '#16191f', '#f2f5fa');
  await Promise.resolve();
  expect(apply).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledTimes(3);
});

it('does not install the Web facade in another origin or a child frame', () => {
  for (const origin of ['https://example.com', 'http://zterm.localhost:8080']) {
    const other: Record<string, unknown> = {};
    other.top = other;
    runInNewContext(script!, { location: { origin }, window: other });
    expect(other.ZTermSystemBars).toBeUndefined();
  }
  const child = { top: {} };
  runInNewContext(script!, { location: { origin: 'http://zterm.localhost' }, window: child });
  expect('ZTermSystemBars' in child).toBe(false);
});

it('projects both system bars and the native safe-area background from the same notification', async () => {
  // Run the production native callback with only the ArkUI window replaced.
  // Device rendering and the ArkTS compiler remain separate acceptance gates.
  const body = page.match(/new SystemBarsBridge\(async \([^\n]+\) => \{([\s\S]*?)\n  \}, \(message/)?.[1];
  expect(body).toBeTruthy();
  const apply = new Function('window', `return async function(light, background, foreground) { ${body} };`);
  const effects: string[] = [];
  const target = {
    setWindowBackgroundColor: vi.fn(() => effects.push('window-background')),
    setWindowSystemBarProperties: vi.fn().mockImplementation(async () => { effects.push('system-bars'); }),
  };
  const native = { findWindow: vi.fn().mockReturnValue(target) };
  const owner = { getUIContext: () => ({ getWindowName: () => 'zterm-test-window' }), themeBackground: 'transparent' };
  for (const [light, background, foreground] of [[false, '#16191f', '#f2f5fa'], [true, '#f0f2f4', '#111315']] as const) {
    await apply(native).call(owner, light, background, foreground);
    expect(native.findWindow).toHaveBeenLastCalledWith('zterm-test-window');
    expect(target.setWindowBackgroundColor).toHaveBeenLastCalledWith(background);
    expect(target.setWindowSystemBarProperties).toHaveBeenLastCalledWith({
      statusBarColor: background, navigationBarColor: background,
      statusBarContentColor: foreground, navigationBarContentColor: foreground,
      isStatusBarLightIcon: !light, isNavigationBarLightIcon: !light,
      enableStatusBarAnimation: false, enableNavigationBarAnimation: false,
    });
    expect(effects.slice(-2)).toEqual(['system-bars', 'window-background']);
    expect(owner.themeBackground).toBe(background);
  }
});
