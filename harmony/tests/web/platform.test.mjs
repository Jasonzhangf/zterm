import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { webDirectory } from '../../scripts/verify-web.mjs';

test('production Harmony assets use AppScope identity and exclude APK update flows', async () => {
  const { app } = JSON.parse(await readFile(new URL('../../AppScope/app.json5', import.meta.url), 'utf8'));
  const assets = join(webDirectory, 'assets');
  const text = (await Promise.all((await readdir(assets)).filter(name => name.endsWith('.js')).map(name => readFile(join(assets, name), 'utf8')))).join('\n');
  assert(text.includes(app.bundleName), 'AppScope bundleName missing from production assets');
  assert(text.includes(app.versionName), 'AppScope versionName missing from production assets');
  assert(text.includes('HarmonyOS 版本'), 'Harmony identity UI missing');
  assert(text.includes('鸿蒙版暂不提供应用内升级'), 'Explicit unsupported upgrade UI missing');
  for (const forbidden of ['更新清单地址', '启动时自动检查更新', 'downloadAndInstall', 'backupCurrentApk', 'startBackgroundDownload', 'installDownloadedApk', 'rollbackToBackup']) {
    assert(!text.includes(forbidden), `Android update flow retained: ${forbidden}`);
  }
});
