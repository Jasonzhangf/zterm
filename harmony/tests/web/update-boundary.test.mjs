import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('Harmony updater refuses explicit APK operations without IO', () => {
  const result = spawnSync(fileURLToPath(new URL('../../../android/node_modules/.bin/tsx', import.meta.url)), ['--eval', `
    import assert from 'node:assert/strict';
    (async () => {
      Object.assign(globalThis, { __APP_VERSION__: '0.1.0', __APP_BASE_VERSION__: '0.1.0', __APP_BUILD_NUMBER__: '1', __APP_VERSION_CODE__: '1', __APP_PACKAGE_NAME__: 'com.zterm.harmony' });
      let effects = 0;
      globalThis.fetch = async () => { effects++; throw new Error('network forbidden'); };
      Object.defineProperty(globalThis, 'localStorage', { get() { effects++; throw new Error('storage forbidden'); } });
      const { useAppUpdate } = require('./harmony/scripts/harmony-update.ts');
      const update = useAppUpdate();
      assert.equal(update.runtimeVersionCode, 1);
      assert.equal(update.preferences.autoCheckOnLaunch, false);
      assert.equal(update.otaButtonView.disabled, true);
      assert.equal(update.otaButtonView.action, 'none');
      update.applyRelayManifestSource('https://invalid.example');
      assert.equal(update.setPreferences({}).ok, false);
      for (const name of ['checkForUpdates', 'startUpdate', 'startBackgroundUpdate', 'installReadyUpdate', 'rollbackToPreviousVersion']) {
        await assert.rejects(update[name](), /鸿蒙版暂不提供应用内升级/);
      }
      assert.equal(effects, 0);
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: fileURLToPath(new URL('../../../', import.meta.url)), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
