import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDisplayVersion, computeNormalVersionCode } from '../../android/scripts/app-version.mjs';

const harmonyRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(harmonyRoot, '..');

function argsToPaths(args) {
  const paths = {
    androidPackage: resolve(repoRoot, 'android/package.json'),
    buildMeta: resolve(repoRoot, 'android/.build-meta.json'),
    appScope: resolve(harmonyRoot, 'AppScope/app.json5'),
  };
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    const pathKey = {
      '--android-package': 'androidPackage',
      '--build-meta': 'buildMeta',
      '--app-scope': 'appScope',
    }[key];
    if (!pathKey || !value) throw new Error('usage: sync-version.mjs [--android-package path] [--build-meta path] [--app-scope path]');
    paths[pathKey] = resolve(value);
  }
  return paths;
}

try {
  const paths = argsToPaths(process.argv.slice(2));
  const androidPackage = JSON.parse(readFileSync(paths.androidPackage, 'utf8'));
  const buildMeta = JSON.parse(readFileSync(paths.buildMeta, 'utf8'));
  const appScope = JSON.parse(readFileSync(paths.appScope, 'utf8'));
  const buildNumber = Number(buildMeta.buildNumber);
  if (typeof androidPackage.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(androidPackage.version)) {
    throw new Error(`invalid Android package version: ${String(androidPackage.version)}`);
  }
  if (!Number.isSafeInteger(buildNumber) || buildNumber < 1000) {
    throw new Error(`invalid Android buildNumber: ${String(buildMeta.buildNumber)}`);
  }
  if (!appScope.app || typeof appScope.app.bundleName !== 'string') {
    throw new Error('Harmony AppScope application identity is missing.');
  }

  const versionName = buildDisplayVersion(androidPackage.version, buildNumber);
  const versionCode = computeNormalVersionCode(buildNumber);
  appScope.app.versionName = versionName;
  appScope.app.versionCode = versionCode;
  writeFileSync(paths.appScope, `${JSON.stringify(appScope, null, 2)}\n`);
  console.log(`[harmony-version-synced] ${versionName} / ${versionCode} (buildNumber: ${buildNumber})`);
} catch (error) {
  console.error(`[harmony-version] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
