import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
const { getPlugins } = require('../../android/node_modules/@capacitor/cli/dist/plugin.js');
const { getIOSPlugins } = require('../../android/node_modules/@capacitor/cli/dist/ios/common.js');
const { generateIOSPackageJSON } = require('../../android/node_modules/@capacitor/cli/dist/util/iosplugin.js');

describe('iOS App plugin integration', () => {
  it('links the official App plugin against the same Capacitor major as the native shell', () => {
    const manifest = JSON.parse(read('package.json'));
    expect(manifest.dependencies['@capacitor/app']).toBe('8.1.2');
    expect(manifest.dependencies['@capacitor/core']).toBe('8.5.0');
    expect(manifest.dependencies['@capacitor/ios']).toBe('8.5.0');
    const spm = read('App/CapApp-SPM/Package.swift');
    expect(spm).toContain('.package(name: "CapacitorApp", path: "../../node_modules/@capacitor/app")');
    expect(spm).toContain('.product(name: "CapacitorApp", package: "CapacitorApp")');
  });

  it('generates App registration through the Capacitor copy/sync entry while preserving native forwarding', async () => {
    const target = mkdtempSync(join(tmpdir(), 'zterm-iosplugin-'));
    try {
      const config = {
        app: {
          rootDir: new URL('../', import.meta.url).pathname,
          package: JSON.parse(read('package.json')),
          extConfig: {},
        },
        ios: { name: 'ios', nativeTargetDirAbs: target },
      };
      writeFileSync(join(target, 'capacitor.config.json'), '{}');
      await generateIOSPackageJSON(config, await getIOSPlugins(await getPlugins(config, 'ios')));
      expect(JSON.parse(readFileSync(join(target, 'capacitor.config.json'), 'utf8')).packageClassList)
        .toEqual(['AppPlugin']);
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
    const delegate = read('App/App/AppDelegate.swift');
    const storyboard = read('App/App/Base.lproj/Main.storyboard');
    expect(storyboard).toContain('customClass="CAPBridgeViewController"');
    expect(delegate).toContain('ApplicationDelegateProxy.shared.application(app, open: url, options: options)');
    expect(delegate).toContain('ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)');
    expect(delegate).toContain('lifecycleEmitter.emit("background-entered")');
    expect(delegate).toContain('lifecycleEmitter.emit("foreground-resume")');
  });
});
