import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const tsxBin = fileURLToPath(new URL('../../../android/node_modules/.bin/tsx', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

test('Harmony updater refuses explicit APK operations without IO when native bridge is absent', () => {
  const result = spawnSync(tsxBin, ['--eval', `
    import assert from 'node:assert/strict';
    (async () => {
      Object.assign(globalThis, { __APP_VERSION__: '0.1.0', __APP_BASE_VERSION__: '0.1.0', __APP_BUILD_NUMBER__: '1', __APP_VERSION_CODE__: '1', __APP_PACKAGE_NAME__: 'com.zterm.mobile' });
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
  `], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('Harmony updater delegates check, download, apply, rollback, and manifest normalization to native ZTermHarmonyOta bridge', () => {
  const result = spawnSync(tsxBin, ['--eval', `
    import assert from 'node:assert/strict';
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    const calls = [];
    const status = {
      bundledVersionCode: 1100037800,
      bundledVersionName: '0.1.6.3780',
      activeVersionCode: 0,
      activeVersionName: '',
      effectiveVersionCode: 1100037800,
      effectiveVersionName: '0.1.6.3780',
      source: 'bundled',
      canRollback: true,
      previousVersionCode: 1100037790,
      previousVersionName: '0.1.6.3779',
      manifestUrl: 'https://relay.example/relay/updates/harmony-web-latest.json',
      autoCheck: true,
      checking: false,
      downloading: false,
      downloadedBytes: 0,
      totalBytes: 1000,
      percent: 0,
      readyVersionCode: 1100037810,
      readyVersionName: '0.1.6.3781',
      availableManifest: {
        versionName: '0.1.6.3781',
        versionCode: 1100037810,
        buildNumber: 3781,
        zipUrl: 'zterm-harmony-web-0.1.6.3781.zip',
        sha256: 'a'.repeat(64),
        size: 1000,
        publishedAt: '2026-12-26T00:00:00.000Z',
        notes: [],
      },
      lastCheckedAt: 123,
      lastError: '',
    };
    const bridge = {
      getStatusJson: () => JSON.stringify(status),
      setManifestUrl: (url) => calls.push(['setManifestUrl', url]),
      setAutoCheck: (enabled) => calls.push(['setAutoCheck', enabled]),
      checkForUpdates: (auto) => calls.push(['checkForUpdates', auto]),
      downloadAvailableUpdate: () => calls.push(['downloadAvailableUpdate']),
      applyReadyUpdate: () => calls.push(['applyReadyUpdate']),
      rollbackToPrevious: () => calls.push(['rollbackToPrevious']),
      confirmBootHealthy: () => calls.push(['confirmBootHealthy']),
    };
    Object.assign(globalThis, {
      __APP_VERSION__: '0.1.6.3780',
      __APP_BASE_VERSION__: '0.1.6.3780',
      __APP_BUILD_NUMBER__: '3780',
      __APP_VERSION_CODE__: '1100037800',
      __APP_PACKAGE_NAME__: 'com.zterm.mobile',
      window: { ZTermHarmonyOta: bridge },
    });
    const { useAppUpdate } = require('./harmony/scripts/harmony-update.ts');
    let captured;
    function Probe() {
      captured = useAppUpdate();
      return React.createElement('div', null, captured.otaButtonView.label);
    }
    renderToStaticMarkup(React.createElement(Probe));
    assert.equal(captured.runtimeVersionCode, 1100037800);
    assert.equal(captured.hasNewVersion, true);
    assert.equal(captured.readyUpdatePromptVisible, true);
    assert.equal(captured.otaButtonView.action, 'downloadAndInstall');
    captured.applyRelayManifestSource('https://relay.codewhisper.cc:18443/relay/updates/latest.json');
    captured.setPreferences({ autoCheckOnLaunch: false });
    void captured.checkForUpdates();
    void captured.installReadyUpdate();
    void captured.rollbackToPreviousVersion();
    assert.deepEqual(calls, [
      ['setManifestUrl', 'https://relay.codewhisper.cc:18443/relay/updates/harmony-web-latest.json'],
      ['setAutoCheck', false],
      ['checkForUpdates', false],
      ['applyReadyUpdate'],
      ['rollbackToPrevious'],
    ]);
  `], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('Harmony update section renders explicit check button, up-to-date feedback, and install CTA when available', () => {
  const result = spawnSync(tsxBin, ['--eval', `
    import assert from 'node:assert/strict';
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    const makeStatus = (overrides = {}) => ({
      source: 'ota',
      effectiveVersionName: '0.1.6.3805',
      effectiveVersionCode: 1100038050,
      percent: 0,
      readyVersionName: '',
      canRollback: false,
      lastCheckedAt: Date.UTC(2026, 11, 26, 10, 30),
      ...overrides,
    });
    const baseProps = {
      currentVersionName: '0.1.6.3805',
      currentVersionCode: 1100038050,
      updateDraft: { manifestUrl: '', autoCheckOnLaunch: true, ignoreUntilManualCheck: false },
      latestManifest: null,
      updateChecking: false,
      updateInstalling: false,
      updateError: null,
      hasNewVersion: false,
      hasUpdateIgnorePolicy: false,
      manifestCandidates: [],
      onUpdateDraftChange: () => {},
      onCheckForUpdate: () => {},
      onInstallUpdate: () => {},
      onResetUpdateIgnorePolicy: () => {},
      configExporting: false,
      configImporting: false,
    };
    Object.assign(globalThis, {
      React,
      __APP_VERSION__: '0.1.6.3805',
      __APP_BASE_VERSION__: '0.1.6.3805',
      __APP_BUILD_NUMBER__: '3805',
      __APP_VERSION_CODE__: '1100038050',
      __APP_PACKAGE_NAME__: 'com.zterm.mobile',
    });
    const { AppUpdateSection } = require('./harmony/scripts/harmony-update-section.tsx');

    // Up-to-date state
    globalThis.window = { ZTermHarmonyOta: { getStatusJson: () => JSON.stringify(makeStatus()) } };
    const upToDateHtml = renderToStaticMarkup(React.createElement(AppUpdateSection, {
      ...baseProps,
      otaButtonView: { label: '检查更新', tone: 'neutral', disabled: false, action: 'check', tooltip: '' },
    }));
    assert(upToDateHtml.includes('检查更新'));
    assert(upToDateHtml.includes('当前已是最新版本'));
    assert(!upToDateHtml.includes('harmony-ota-install-button'));

    // Update available state
    globalThis.window = { ZTermHarmonyOta: { getStatusJson: () => JSON.stringify(makeStatus({ readyVersionName: '0.1.6.3806' })) } };
    const availableHtml = renderToStaticMarkup(React.createElement(AppUpdateSection, {
      ...baseProps,
      hasNewVersion: true,
      latestManifest: {
        versionName: '0.1.6.3806',
        versionCode: 1100038060,
        apkUrl: 'zterm-harmony-web-0.1.6.3806.zip',
        sha256: 'a'.repeat(64),
        notes: [],
        publishedAt: '2026-12-27T01:00:00Z',
      },
      otaButtonView: { label: '立即应用 0.1.6.3806', tone: 'info', disabled: false, action: 'downloadAndInstall', tooltip: '' },
    }));
    assert(availableHtml.includes('检查更新'));
    assert(availableHtml.includes('立即应用 0.1.6.3806'));
    assert(availableHtml.includes('最新版本 0.1.6.3806'));
    assert(!availableHtml.includes('当前已是最新版本'));
  `], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
