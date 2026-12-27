import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const harmonyRoot = fileURLToPath(new URL('..', import.meta.url));
const syncScript = join(harmonyRoot, 'scripts', 'sync-version.mjs');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'zterm-harmony-version-'));
  await writeFile(join(root, 'android-package.json'), JSON.stringify({ version: '0.1.6' }));
  await writeFile(join(root, 'build-meta.json'), JSON.stringify({ buildNumber: 3611 }));
  await writeFile(join(root, 'app.json5'), JSON.stringify({ app: {
    bundleName: 'com.zterm.mobile', versionName: '0.1.0', versionCode: 1, label: '$string:app_name',
  } }));
  return root;
}

function sync(root) {
  return spawnSync(process.execPath, [syncScript,
    '--android-package', join(root, 'android-package.json'),
    '--build-meta', join(root, 'build-meta.json'),
    '--app-scope', join(root, 'app.json5'),
  ], { encoding: 'utf8' });
}

test('Harmony build sync applies current Android formal version and build number to AppScope', async () => {
  const root = await fixture();
  try {
    const result = sync(root);
    assert.equal(result.status, 0, result.stderr);
    const { app } = JSON.parse(await readFile(join(root, 'app.json5'), 'utf8'));
    assert.equal(app.versionName, '0.1.6.3611');
    assert.equal(app.versionCode, 1100036110);
    assert.match(result.stdout, /buildNumber: 3611/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('each Harmony build sync rereads Android build metadata instead of keeping a one-time version', async () => {
  const root = await fixture();
  try {
    assert.equal(sync(root).status, 0);
    await writeFile(join(root, 'build-meta.json'), JSON.stringify({ buildNumber: 3612 }));
    assert.equal(sync(root).status, 0);
    const { app } = JSON.parse(await readFile(join(root, 'app.json5'), 'utf8'));
    assert.equal(app.versionName, '0.1.6.3612');
    assert.equal(app.versionCode, 1100036120);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Harmony actual build entry syncs versions before invoking asset and HAP builds', async () => {
  const script = await readFile(join(harmonyRoot, 'scripts', 'build-hap.sh'), 'utf8');
  const syncIndex = script.indexOf('sync-version.mjs');
  const webIndex = script.indexOf('vite build');
  const hapIndex = script.indexOf('assembleHap');
  assert(syncIndex >= 0, 'build entry must sync the current Android version');
  assert(webIndex > syncIndex, 'web/settings bundle must use the synced identity');
  assert(hapIndex > webIndex, 'HAP packaging must follow synced assets');
  assert.match(script, /node .*sync-version\.mjs/);
  assert.match(script, /BUILD_MODE="\$\{1:-debug\}"/);
  assert.match(script, /buildMode=\$BUILD_MODE/);
});

test('Vite injects the same Android identity consumed by Settings and wires Harmony OTA bridge', async () => {
  const config = await readFile(join(harmonyRoot, 'scripts', 'vite.config.ts'), 'utf8');
  const settings = await readFile(join(harmonyRoot, 'scripts', 'harmony-update-section.tsx'), 'utf8');
  const updater = await readFile(join(harmonyRoot, 'scripts', 'harmony-update.ts'), 'utf8');
  const updaterPolicy = await readFile(join(harmonyRoot, 'src', 'operators', 'harmony-ota-ui-policy.ts'), 'utf8');
  assert.match(config, /__APP_VERSION__:[\s\S]*app\.versionName/);
  assert.match(config, /__APP_BUILD_NUMBER__:[\s\S]*String\(buildNumber\)/);
  assert.match(config, /__APP_VERSION_CODE__:[\s\S]*String\(app\.versionCode\)/);
  assert.match(config, /web-meta\.json/);
  assert.match(settings, /props\.currentVersionName/);
  assert.match(settings, /props\.currentVersionCode/);
  assert.match(settings, /自动检查并下载热更新/);
  assert.match(updater, /ZTermHarmonyOta/);
  assert.match(updater, /normalizeHarmonyManifestUrl/);
  assert.match(updaterPolicy, /harmony-web-latest\.json/);
});
