import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { buildDisplayVersion, computeNormalVersionCode } from '../../../android/scripts/app-version.mjs';
import { webDirectory } from '../../scripts/verify-web.mjs';

test('production Harmony assets use AppScope identity and exclude APK update flows', async () => {
  const { app } = JSON.parse(await readFile(new URL('../../AppScope/app.json5', import.meta.url), 'utf8'));
  const androidPackage = JSON.parse(await readFile(new URL('../../../android/package.json', import.meta.url), 'utf8'));
  const { buildNumber } = JSON.parse(await readFile(new URL('../../../android/.build-meta.json', import.meta.url), 'utf8'));
  const expectedVersionName = buildDisplayVersion(androidPackage.version, buildNumber);
  const expectedVersionCode = computeNormalVersionCode(buildNumber);
  assert.equal(app.versionName, expectedVersionName, 'HAP versionName must match Android version/buildNumber rules');
  assert.equal(app.versionCode, expectedVersionCode, 'HAP versionCode must match Android version/buildNumber rules');
  const assets = join(webDirectory, 'assets');
  const text = (await Promise.all((await readdir(assets)).filter(name => name.endsWith('.js')).map(name => readFile(join(assets, name), 'utf8')))).join('\n');
  assert(text.includes(app.bundleName), 'AppScope bundleName missing from production assets');
  assert(text.includes(expectedVersionName), 'Android versionName missing from Settings production assets');
  assert(text.includes(String(buildNumber)), 'Android buildNumber missing from Settings production assets');
  assert(text.includes(String(expectedVersionCode)), 'Android versionCode missing from Settings production assets');
  assert(text.includes('HarmonyOS 版本'), 'Harmony identity UI missing');
  assert(text.includes('鸿蒙版暂不提供应用内升级'), 'Explicit unsupported upgrade UI missing');
  assert(text.includes('检查更新'), 'Harmony Web-OTA check button missing');
  assert(text.includes('当前已是最新版本'), 'Harmony Web-OTA up-to-date notice missing');
  for (const forbidden of [
    '更新清单地址',
    '启动时自动检查更新',
    'AppUpdatePlugin',
    'canRequestPackageInstalls',
    'openInstallPermissionSettings',
    'backupCurrentApk',
    'startBackgroundDownload',
    'installDownloadedApk',
    'rollbackToBackup',
    'Android 被控端',
    'libzterm_daemon_lite',
    'AndroidDaemonHost',
  ]) {
    assert(!text.includes(forbidden), `Android-only flow retained in Harmony bundle: ${forbidden}`);
  }
});
