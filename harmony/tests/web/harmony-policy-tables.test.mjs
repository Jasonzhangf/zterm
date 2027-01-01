import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const tsxBin = fileURLToPath(new URL('../../../android/node_modules/.bin/tsx', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

function runTsx(script) {
  const result = spawnSync(tsxBin, ['--eval', script], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

test('HarmonyWebOtaPolicy covers all 9 rule tables and table-swap flips decisions', () => {
  runTsx(`
    import assert from 'node:assert/strict';
    import { existsSync, readFileSync } from 'node:fs';
    import { dirname, resolve } from 'node:path';
    import ts from 'typescript';

    const etsCache = new Map();
    function loadEts(relPath) {
      const absPath = resolve(relPath);
      if (etsCache.has(absPath)) return etsCache.get(absPath).exports;
      const src = readFileSync(absPath, 'utf8');
      const transpiled = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const mod = { exports: {} };
      etsCache.set(absPath, mod);
      const localRequire = (spec) => {
        if (spec.startsWith('.')) {
          const base = resolve(dirname(absPath), spec);
          const found = [base, base + '.ets', base + '.ts', base + '.js'].find((candidate) => existsSync(candidate));
          if (found) return loadEts(found);
        }
        return require(spec);
      };
      new Function('exports', 'module', 'require', transpiled)(mod.exports, mod, localRequire);
      return mod.exports;
    }

    const ota = loadEts('harmony/entry/src/main/ets/policy/HarmonyWebOtaPolicy.ets');

    // 1. Boot reconcile
    assert.equal(ota.decideBootReconcileAction({
      bundledVersionCode: 200, activeVersionCode: 100, hasActiveDir: true, activeDirHasIndex: true,
      pendingVerifyVersionCode: 0, pendingVerifyFailures: 0, maxBootFailures: 2,
    }), 'CLEAR_BUNDLED_SUPERSEDED');
    assert.equal(ota.decideBootReconcileAction({
      bundledVersionCode: 100, activeVersionCode: 200, hasActiveDir: true, activeDirHasIndex: false,
      pendingVerifyVersionCode: 0, pendingVerifyFailures: 0, maxBootFailures: 2,
    }), 'CLEAR_MISSING_ACTIVE_DIR');
    assert.equal(ota.decideBootReconcileAction({
      bundledVersionCode: 100, activeVersionCode: 200, hasActiveDir: true, activeDirHasIndex: true,
      pendingVerifyVersionCode: 200, pendingVerifyFailures: 1, maxBootFailures: 2,
    }), 'ROLLBACK_BOOT_LOOP');
    assert.equal(ota.decideBootReconcileAction({
      bundledVersionCode: 100, activeVersionCode: 200, hasActiveDir: true, activeDirHasIndex: true,
      pendingVerifyVersionCode: 200, pendingVerifyFailures: 0, maxBootFailures: 2,
    }), 'RECORD_BOOT_ATTEMPT');
    assert.equal(ota.decideBootReconcileAction({
      bundledVersionCode: 100, activeVersionCode: 200, hasActiveDir: true, activeDirHasIndex: true,
      pendingVerifyVersionCode: 0, pendingVerifyFailures: 0, maxBootFailures: 2,
    }), 'KEEP_ACTIVE');
    // Table swap: raise boot-loop threshold to 5
    assert.equal(ota.decideBootReconcileAction({
      bundledVersionCode: 100, activeVersionCode: 200, hasActiveDir: true, activeDirHasIndex: true,
      pendingVerifyVersionCode: 200, pendingVerifyFailures: 1, maxBootFailures: 2,
    }, [
      { pendingVerifyMatches: true, failureLimitReached: true, minFailuresOverride: 5, action: 'ROLLBACK_BOOT_LOOP' },
      { action: 'RECORD_BOOT_ATTEMPT' },
    ]), 'RECORD_BOOT_ATTEMPT');

    // 2. Rollback target
    assert.deepEqual(ota.decideRollbackTarget({ hasActiveDir: false, hasValidPreviousDir: true, bundledVersionCode: 10 }), { canRollback: false, target: 'NONE' });
    assert.deepEqual(ota.decideRollbackTarget({ hasActiveDir: true, hasValidPreviousDir: true, bundledVersionCode: 10 }), { canRollback: true, target: 'RESTORE_PREVIOUS' });
    assert.deepEqual(ota.decideRollbackTarget({ hasActiveDir: true, hasValidPreviousDir: false, bundledVersionCode: 10 }), { canRollback: true, target: 'RESTORE_BUNDLED' });
    assert.deepEqual(ota.decideRollbackTarget({ hasActiveDir: true, hasValidPreviousDir: false, bundledVersionCode: 0 }), { canRollback: false, target: 'NONE' });
    // Table swap: disable rollback
    assert.deepEqual(ota.decideRollbackTarget({ hasActiveDir: true, hasValidPreviousDir: true, bundledVersionCode: 10 }, [
      { canRollback: false, target: 'NONE' },
    ]), { canRollback: false, target: 'NONE' });

    // 3. Auto check
    assert.equal(ota.decideAutoCheckAction({ disposed: true, autoCheck: true, reason: 'launch', elapsedSinceForegroundCheckMs: 0, cooldownMs: 10 }), 'SKIP');
    assert.equal(ota.decideAutoCheckAction({ disposed: false, autoCheck: false, reason: 'launch', elapsedSinceForegroundCheckMs: 0, cooldownMs: 10 }), 'SKIP');
    assert.equal(ota.decideAutoCheckAction({ disposed: false, autoCheck: true, reason: 'launch', elapsedSinceForegroundCheckMs: 0, cooldownMs: 10 }), 'SCHEDULE_LAUNCH_DELAY');
    assert.equal(ota.decideAutoCheckAction({ disposed: false, autoCheck: true, reason: 'foreground', elapsedSinceForegroundCheckMs: 5, cooldownMs: 10 }), 'SKIP');
    assert.equal(ota.decideAutoCheckAction({ disposed: false, autoCheck: true, reason: 'foreground', elapsedSinceForegroundCheckMs: 10, cooldownMs: 10 }), 'CHECK_IMMEDIATE');
    assert.equal(ota.decideAutoCheckAction({ disposed: false, autoCheck: true, reason: 'launch', elapsedSinceForegroundCheckMs: 0, cooldownMs: 10 }, [
      { reason: 'launch', action: 'CHECK_IMMEDIATE' },
    ]), 'CHECK_IMMEDIATE');

    // 4. Manifest check outcome
    assert.equal(ota.decideManifestCheckOutcome({ statusCode: 500, manifestValid: true, manifestVersionCode: 2, currentVersionCode: 1, autoDownload: true, alreadyReady: false }), 'HTTP_ERROR');
    assert.equal(ota.decideManifestCheckOutcome({ statusCode: 200, manifestValid: false, manifestVersionCode: 2, currentVersionCode: 1, autoDownload: true, alreadyReady: false }), 'INVALID_MANIFEST');
    assert.equal(ota.decideManifestCheckOutcome({ statusCode: 200, manifestValid: true, manifestVersionCode: 2, currentVersionCode: 1, autoDownload: true, alreadyReady: false }), 'AVAILABLE_AUTO_DOWNLOAD');
    assert.equal(ota.decideManifestCheckOutcome({ statusCode: 200, manifestValid: true, manifestVersionCode: 2, currentVersionCode: 1, autoDownload: false, alreadyReady: false }), 'AVAILABLE_NOTIFY_ONLY');
    assert.equal(ota.decideManifestCheckOutcome({ statusCode: 200, manifestValid: true, manifestVersionCode: 1, currentVersionCode: 1, autoDownload: true, alreadyReady: false }), 'UP_TO_DATE');
    assert.equal(ota.decideManifestCheckOutcome({ statusCode: 200, manifestValid: true, manifestVersionCode: 2, currentVersionCode: 1, autoDownload: true, alreadyReady: false }, [
      { isNewer: true, outcome: 'AVAILABLE_NOTIFY_ONLY' },
    ]), 'AVAILABLE_NOTIFY_ONLY');

    // 5. Stage gate
    assert.equal(ota.decideStageGateAction({ statusCode: 404, shaMatches: true, stageHasIndexHtml: true }), 'HTTP_ERROR');
    assert.equal(ota.decideStageGateAction({ statusCode: 200, shaMatches: false, stageHasIndexHtml: true }), 'SHA_MISMATCH');
    assert.equal(ota.decideStageGateAction({ statusCode: 200, shaMatches: true, stageHasIndexHtml: false }), 'MISSING_INDEX_HTML');
    assert.equal(ota.decideStageGateAction({ statusCode: 200, shaMatches: true, stageHasIndexHtml: true }), 'ACTIVATE');
    assert.equal(ota.decideStageGateAction({ statusCode: 200, shaMatches: false, stageHasIndexHtml: true }, [
      { action: 'ACTIVATE' },
    ]), 'ACTIVATE');

    // 6. Asset serve policy
    assert.deepEqual(ota.decideAssetServePolicy({ hasActiveDir: true, hasBaseDir: true, hasTraversal: false, matchesAllowedPattern: true, path: 'index.html' }), { allow: true, noStore: true });
    assert.deepEqual(ota.decideAssetServePolicy({ hasActiveDir: true, hasBaseDir: true, hasTraversal: false, matchesAllowedPattern: true, path: 'assets/app.js' }), { allow: true, noStore: false });
    assert.deepEqual(ota.decideAssetServePolicy({ hasActiveDir: true, hasBaseDir: true, hasTraversal: true, matchesAllowedPattern: true, path: '../secret' }), { allow: false, noStore: false });
    assert.deepEqual(ota.decideAssetServePolicy({ hasActiveDir: true, hasBaseDir: true, hasTraversal: false, matchesAllowedPattern: true, path: 'assets/app.js' }, [
      { allow: true, noStore: true },
    ]), { allow: true, noStore: true });

    // 7. Effective OTA source
    assert.deepEqual(ota.resolveEffectiveOtaSource({ activeVersionCode: 20, bundledVersionCode: 10, hasActiveName: true, hasActiveDir: true }), { source: 'ota', useActiveCode: true, useActiveName: true });
    assert.deepEqual(ota.resolveEffectiveOtaSource({ activeVersionCode: 20, bundledVersionCode: 10, hasActiveName: false, hasActiveDir: true }), { source: 'ota', useActiveCode: true, useActiveName: false });
    assert.deepEqual(ota.resolveEffectiveOtaSource({ activeVersionCode: 20, bundledVersionCode: 10, hasActiveName: true, hasActiveDir: false }), { source: 'bundled', useActiveCode: true, useActiveName: true });
    assert.deepEqual(ota.resolveEffectiveOtaSource({ activeVersionCode: 10, bundledVersionCode: 20, hasActiveName: true, hasActiveDir: true }), { source: 'bundled', useActiveCode: false, useActiveName: false });
    assert.deepEqual(ota.resolveEffectiveOtaSource({ activeVersionCode: 20, bundledVersionCode: 10, hasActiveName: true, hasActiveDir: true }, [
      { source: 'bundled', useActiveCode: false, useActiveName: false },
    ]), { source: 'bundled', useActiveCode: false, useActiveName: false });

    // 8. Download URL mode
    assert.equal(ota.resolveDownloadUrlMode({ zipUrl: 'https://x/a.zip', hasBaseSlash: true }), 'AS_IS');
    assert.equal(ota.resolveDownloadUrlMode({ zipUrl: 'a.zip', hasBaseSlash: false }), 'AS_IS');
    assert.equal(ota.resolveDownloadUrlMode({ zipUrl: '/a.zip', hasBaseSlash: true }), 'JOIN_TRIM_LEADING_SLASH');
    assert.equal(ota.resolveDownloadUrlMode({ zipUrl: 'a.zip', hasBaseSlash: true }), 'JOIN_DIRECT');
    assert.equal(ota.resolveDownloadUrlMode({ zipUrl: 'a.zip', hasBaseSlash: true }, [
      { mode: 'AS_IS' },
    ]), 'AS_IS');

    // 9. Manifest validation
    assert.equal(ota.isManifestPayloadValid({ versionName: '0.1.6', versionCode: 10, zipUrl: 'a.zip', sha256: 'a'.repeat(64) }), true);
    assert.equal(ota.isManifestPayloadValid({ versionName: '0.1.6', versionCode: 10, zipUrl: 'a.zip', sha256: 'short' }), false);
    assert.equal(ota.isManifestPayloadValid({ versionName: '', versionCode: 10, zipUrl: 'a.zip', sha256: 'a'.repeat(64) }), false);
    assert.equal(ota.isManifestPayloadValid({ versionName: '0.1.6', versionCode: 10, zipUrl: 'a.zip', sha256: 'short' }, [
      { valid: true },
    ]), true);
  `);
});

test('HarmonyFileAndShellPolicy covers file sanitization, collision naming, routing, and table swaps', () => {
  runTsx(`
    import assert from 'node:assert/strict';
    import { existsSync, readFileSync } from 'node:fs';
    import { dirname, resolve } from 'node:path';
    import ts from 'typescript';

    const etsCache = new Map();
    function loadEts(relPath) {
      const absPath = resolve(relPath);
      if (etsCache.has(absPath)) return etsCache.get(absPath).exports;
      const src = readFileSync(absPath, 'utf8');
      const transpiled = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const mod = { exports: {} };
      etsCache.set(absPath, mod);
      const localRequire = (spec) => {
        if (spec.startsWith('.')) {
          const base = resolve(dirname(absPath), spec);
          const found = [base, base + '.ets', base + '.ts', base + '.js'].find((candidate) => existsSync(candidate));
          if (found) return loadEts(found);
        }
        return require(spec);
      };
      new Function('exports', 'module', 'require', transpiled)(mod.exports, mod, localRequire);
      return mod.exports;
    }

    const p = loadEts('harmony/entry/src/main/ets/policy/HarmonyFileAndShellPolicy.ets');

    // Pure filename helpers
    assert.equal(p.sanitizeBaseName('dir\\\\sub/bad:name?.txt'), 'bad_name_.txt');
    assert.equal(p.sanitizeBaseName('..'), 'download.bin');
    assert.deepEqual(p.splitNameAndExtension('report.pdf'), { stem: 'report', ext: '.pdf' });
    assert.deepEqual(p.splitNameAndExtension('README'), { stem: 'README', ext: '' });
    assert.equal(p.resolveCollisionFreeName(['report.pdf', 'report (2).pdf'], 'report.pdf'), 'report (3).pdf');
    assert.equal(p.resolveCollisionFreeName(['other.pdf'], 'report.pdf'), 'report.pdf');
    assert.equal(p.inferDropName('file:///tmp/my%20file.png?x=1', 'fallback'), 'my file.png');
    assert.equal(p.inferDropMime('bundle.wasm', 'application/octet-stream'), 'application/wasm');
    assert.equal(p.isImageFileName('photo.HEIC'), true);
    assert.equal(p.isImageFileName('notes.txt'), false);

    // File save & open/share & UTD rules + swaps
    assert.equal(p.decideSaveFileInputAction({ isString: false, trimmedLength: 0 }), 'REJECT_MISSING_NAME');
    assert.equal(p.decideSaveFileInputAction({ isString: true, trimmedLength: 3 }), 'SAVE');
    assert.equal(p.decideOpenOrShareAction({ isPathString: true, trimmedPathLength: 0, fileSizeValid: true, mode: 'open' }), 'REJECT_MISSING_PATH');
    assert.equal(p.decideOpenOrShareAction({ isPathString: true, trimmedPathLength: 4, fileSizeValid: false, mode: 'open' }), 'REJECT_INVALID_FILE');
    assert.equal(p.decideOpenOrShareAction({ isPathString: true, trimmedPathLength: 4, fileSizeValid: true, mode: 'share' }), 'SHARE_WITH_VIEW_FALLBACK');
    assert.equal(p.decideOpenOrShareAction({ isPathString: true, trimmedPathLength: 4, fileSizeValid: true, mode: 'open' }), 'VIEW_ONLY');
    assert.equal(p.decideOpenOrShareAction({ isPathString: true, trimmedPathLength: 4, fileSizeValid: true, mode: 'share' }, [
      { mode: 'share', action: 'VIEW_ONLY' },
    ]), 'VIEW_ONLY');

    assert.equal(p.decideUtdLookupPlan({ mimeType: 'image/png', hasExtension: true }), 'MIME_THEN_EXT_THEN_GENERIC');
    assert.equal(p.decideUtdLookupPlan({ mimeType: 'application/octet-stream', hasExtension: true }), 'EXT_THEN_GENERIC');
    assert.equal(p.decideUtdLookupPlan({ mimeType: '', hasExtension: false }), 'GENERIC_ONLY');

    // Drop record classification + swap
    const types = { plainTextType: 'text', hyperlinkType: 'link', imageType: 'img', fileType: 'file', fileUriType: 'fileUri' };
    assert.equal(p.classifyDropRecordKind('text', types), 'TEXT');
    assert.equal(p.classifyDropRecordKind('link', types), 'HYPERLINK');
    assert.equal(p.classifyDropRecordKind('general.image', types), 'IMAGE');
    assert.equal(p.classifyDropRecordKind('fileUri', types), 'FILE');
    assert.equal(p.classifyDropRecordKind('unknown', types), 'IGNORE');
    assert.equal(p.classifyDropRecordKind('text', types, [{ match: 'DEFAULT', kind: 'IGNORE' }]), 'IGNORE');

    // Local resource routing + swap
    assert.equal(p.routeLocalResourceRequest({ startsWithAppOrigin: false, path: 'index.html', hasDropBridge: false, hasMime: true }), 'PASS_THROUGH');
    assert.equal(p.routeLocalResourceRequest({ startsWithAppOrigin: true, path: '__harmony_drop/1', hasDropBridge: true, hasMime: false }), 'SERVE_DROP');
    assert.equal(p.routeLocalResourceRequest({ startsWithAppOrigin: true, path: '../etc/passwd', hasDropBridge: false, hasMime: true }), 'NOT_FOUND');
    assert.equal(p.routeLocalResourceRequest({ startsWithAppOrigin: true, path: 'assets/app.js', hasDropBridge: false, hasMime: true }), 'SERVE_APP_ASSET');
    assert.equal(p.routeLocalResourceRequest({ startsWithAppOrigin: true, path: 'assets/app.js', hasDropBridge: false, hasMime: true }, [
      { route: 'NOT_FOUND' },
    ]), 'NOT_FOUND');

    // Back press & orientation + swaps
    assert.equal(p.decideBackPressAction({ remoteAndroidGestureCaptureActive: true, controllerAttached: true, pasteVisible: true, canGoBack: true }), 'DISPATCH_REMOTE_BACK');
    assert.equal(p.decideBackPressAction({ remoteAndroidGestureCaptureActive: false, controllerAttached: true, pasteVisible: true, canGoBack: true }), 'CANCEL_PASTE');
    assert.equal(p.decideBackPressAction({ remoteAndroidGestureCaptureActive: false, controllerAttached: true, pasteVisible: false, canGoBack: false }), 'SYSTEM_BACK');
    assert.equal(p.decideBackPressAction({ remoteAndroidGestureCaptureActive: false, controllerAttached: true, pasteVisible: false, canGoBack: true }), 'WEB_BACKWARD');
    assert.equal(p.decideBackPressAction({ remoteAndroidGestureCaptureActive: true, controllerAttached: true, pasteVisible: false, canGoBack: true }, [
      { action: 'SYSTEM_BACK' },
    ]), 'SYSTEM_BACK');

    assert.equal(p.resolveOrientationKey('landscape'), 'LANDSCAPE');
    assert.equal(p.resolveOrientationKey('portrait'), 'PORTRAIT');
    assert.equal(p.resolveOrientationKey('auto'), 'FOLLOW_DESKTOP');
    assert.equal(p.resolveOrientationKey('landscape', [{ key: 'PORTRAIT' }]), 'PORTRAIT');

    // Background connection task runs whenever required (including foreground, so HarmonyOS accepts startBackgroundRunning before onBackground) + table swap
    assert.equal(p.decideBackgroundConnectionTaskActive({ required: false, inForeground: true }), false);
    assert.equal(p.decideBackgroundConnectionTaskActive({ required: true, inForeground: true }), true);
    assert.equal(p.decideBackgroundConnectionTaskActive({ required: false, inForeground: false }), false);
    assert.equal(p.decideBackgroundConnectionTaskActive({ required: true, inForeground: false }), true);
    assert.equal(p.decideBackgroundConnectionTaskActive({ required: true, inForeground: true }, [
      { active: false },
    ]), false);
    assert.equal(p.decideBackgroundConnectionTaskActive({ required: false, inForeground: true }, [
      { inForeground: true, active: true },
    ]), true);

    // Transient suspend delay acts only as a fallback when entering background without an active continuous task + table swap
    assert.equal(p.decideSuspendDelayFallbackActive({ required: false, inForeground: false, continuousTaskRunning: false }), false);
    assert.equal(p.decideSuspendDelayFallbackActive({ required: true, inForeground: true, continuousTaskRunning: false }), false);
    assert.equal(p.decideSuspendDelayFallbackActive({ required: true, inForeground: false, continuousTaskRunning: true }), false);
    assert.equal(p.decideSuspendDelayFallbackActive({ required: true, inForeground: false, continuousTaskRunning: false }), true);
    assert.equal(p.decideSuspendDelayFallbackActive({ required: true, inForeground: false, continuousTaskRunning: false }, [
      { active: false },
    ]), false);
    assert.equal(p.decideSuspendDelayFallbackActive({ required: true, inForeground: false, continuousTaskRunning: true }, [
      { required: true, active: true },
    ]), true);

    // PageHide keeps Web/media alive while connection task protection is required + table swap
    assert.equal(p.decidePageHideWebSuspendAction({ controllerAttached: false, keepConnectionAlive: false }), 'NONE');
    assert.equal(p.decidePageHideWebSuspendAction({ controllerAttached: false, keepConnectionAlive: true }), 'NONE');
    assert.equal(p.decidePageHideWebSuspendAction({ controllerAttached: true, keepConnectionAlive: true }), 'KEEP_ALIVE');
    assert.equal(p.decidePageHideWebSuspendAction({ controllerAttached: true, keepConnectionAlive: false }), 'SUSPEND_MEDIA_AND_WEB');
    assert.equal(p.decidePageHideWebSuspendAction({ controllerAttached: true, keepConnectionAlive: true }, [
      { action: 'SUSPEND_MEDIA_AND_WEB' },
    ]), 'SUSPEND_MEDIA_AND_WEB');
  `);
});

test('harmony-ota-ui-policy normalizes manifest URLs and projects UI state with table swaps', () => {
  runTsx(`
    import assert from 'node:assert/strict';
    import { normalizeHarmonyManifestUrl, projectHarmonyOtaUi } from './harmony/src/operators/harmony-ota-ui-policy.ts';

    assert.equal(normalizeHarmonyManifestUrl('   '), '');
    assert.equal(normalizeHarmonyManifestUrl('https://r.example/relay/updates/harmony-web-latest.json/'), 'https://r.example/relay/updates/harmony-web-latest.json');
    assert.equal(normalizeHarmonyManifestUrl('https://r.example/relay/updates/latest.json'), 'https://r.example/relay/updates/harmony-web-latest.json');
    assert.equal(normalizeHarmonyManifestUrl('https://r.example/relay/updates'), 'https://r.example/relay/updates/harmony-web-latest.json');
    assert.equal(normalizeHarmonyManifestUrl('https://r.example/relay'), 'https://r.example/relay/updates/harmony-web-latest.json');
    assert.equal(normalizeHarmonyManifestUrl('wss://relay.codewhisper.cc:18443/relay/ws/host?token=abc'), 'https://relay.codewhisper.cc:18443/relay/updates/harmony-web-latest.json');
    assert.equal(normalizeHarmonyManifestUrl('https://relay.codewhisper.cc:18443/relay/ws/host'), 'https://relay.codewhisper.cc:18443/relay/updates/harmony-web-latest.json');
    assert.equal(normalizeHarmonyManifestUrl('https://r.example/relay', [{ kind: 'DEFAULT', replacementSuffix: '/custom.json' }]), 'https://r.example/relay/custom.json');

    const base = {
      hasBridge: true, checking: false, downloading: false,
      downloadedBytes: 50, totalBytes: 100, percent: 50,
      readyVersionCode: 0, readyVersionName: '',
      hasNewVersion: false, availableVersionName: '',
      lastCheckedAt: 1000, hasError: false,
    };
    const upToDate = projectHarmonyOtaUi(base);
    assert.equal(upToDate.isUpToDate, true);
    assert.equal(upToDate.showAvailableModal, false);
    assert.equal(upToDate.otaButtonView.label, '检查更新');
    assert.equal(upToDate.otaButtonView.action, 'check');

    const downloading = projectHarmonyOtaUi({ ...base, downloading: true, hasNewVersion: true, availableVersionCode: 3, availableVersionName: '0.1.6.3808' });
    assert.equal(downloading.updateStage, 'downloading');
    assert.equal(downloading.showAvailableModal, false);
    assert.equal(downloading.backgroundDownload.status, 'downloading');
    assert.equal(downloading.backgroundDownload.versionCode, 3);
    assert.equal(downloading.backgroundDownload.versionName, '0.1.6.3808');
    assert.equal(downloading.otaButtonView.label, '下载更新中 50%');
    assert.equal(downloading.isUpToDate, false);

    const ready = projectHarmonyOtaUi({ ...base, readyVersionCode: 2, readyVersionName: '0.1.6.3807', hasNewVersion: true });
    assert.equal(ready.updateStage, 'ready');
    assert.equal(ready.showAvailableModal, false);
    assert.equal(ready.backgroundDownload.percent, 100);
    assert.equal(ready.backgroundDownload.versionCode, 2);
    assert.equal(ready.backgroundDownload.versionName, '0.1.6.3807');
    assert.equal(ready.otaButtonView.label, '立即应用 0.1.6.3807');

    const available = projectHarmonyOtaUi({ ...base, hasNewVersion: true, availableVersionCode: 3, availableVersionName: '0.1.6.3808' });
    assert.equal(available.showAvailableModal, true);
    assert.equal(available.otaButtonView.label, '下载更新 0.1.6.3808');
    assert.equal(available.otaButtonView.action, 'downloadAndInstall');

    const dismissed = projectHarmonyOtaUi({ ...base, hasNewVersion: true, dismissedAvailable: true, availableVersionName: '0.1.6.3808' });
    assert.equal(dismissed.showAvailableModal, false);

    // Table swap: force check label and suppress modal even when available
    const swapped = projectHarmonyOtaUi({ ...base, hasNewVersion: true, readyVersionCode: 2, readyVersionName: '0.1.6.3807' }, [
      { stage: 'idle', downloadStatus: 'idle', buttonAction: 'check', buttonTone: 'neutral', buttonDisabled: true, showAvailableModal: false, labelKind: 'CHECK', tooltip: 'locked' },
    ]);
    assert.equal(swapped.updateStage, 'idle');
    assert.equal(swapped.showAvailableModal, false);
    assert.equal(swapped.otaButtonView.label, '检查更新');
    assert.equal(swapped.otaButtonView.disabled, true);
  `);
});

test('HarmonyFileAndShellPolicy classifies device form factors and builds continuation profiles with table swaps', () => {
  runTsx(`
    import assert from 'node:assert/strict';
    import { existsSync, readFileSync } from 'node:fs';
    import { dirname, resolve } from 'node:path';
    import ts from 'typescript';

    const etsCache = new Map();
    function loadEts(relPath) {
      const absPath = resolve(relPath);
      if (etsCache.has(absPath)) return etsCache.get(absPath).exports;
      const src = readFileSync(absPath, 'utf8');
      const transpiled = ts.transpileModule(src, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const mod = { exports: {} };
      etsCache.set(absPath, mod);
      const localRequire = (spec) => {
        if (spec.startsWith('.')) {
          const base = resolve(dirname(absPath), spec);
          const found = [base, base + '.ets', base + '.ts', base + '.js'].find((candidate) => existsSync(candidate));
          if (found) return loadEts(found);
        }
        return require(spec);
      };
      new Function('exports', 'module', 'require', transpiled)(mod.exports, mod, localRequire);
      return mod.exports;
    }

    const p = loadEts('harmony/entry/src/main/ets/policy/HarmonyFileAndShellPolicy.ets');
    assert.equal(p.normalizeHarmonyDeviceType('2in1'), '2in1');
    assert.equal(p.normalizeHarmonyDeviceType('unknown'), 'default');
    assert.deepEqual(p.buildHarmonyDeviceProfile('phone', 390, 844, '1'), {
      deviceType: 'phone', formFactor: 'phone', widthVp: 390, heightVp: 844, landscape: false, windowStatus: '1',
    });
    assert.deepEqual(p.buildHarmonyDeviceProfile('phone', 680, 720, '2'), {
      deviceType: 'phone', formFactor: 'foldable-wide', widthVp: 680, heightVp: 720, landscape: false, windowStatus: '2',
    });
    assert.deepEqual(p.buildHarmonyDeviceProfile('tablet', 900, 1200, '1'), {
      deviceType: 'tablet', formFactor: 'tablet', widthVp: 900, heightVp: 1200, landscape: false, windowStatus: '1',
    });
    assert.deepEqual(p.buildHarmonyDeviceProfile('2in1', 1440, 900, '1'), {
      deviceType: '2in1', formFactor: 'desktop', widthVp: 1440, heightVp: 900, landscape: true, windowStatus: '1',
    });
    assert.equal(p.decideHarmonyDeviceFormFactor(
      { deviceType: 'phone', widthVp: 390, heightVp: 844 },
      [{ match: 'DEFAULT', formFactor: 'desktop' }],
    ), 'desktop');

    // Keyboard show policy + table swap
    assert.equal(p.decideHarmonyKeyboardShowAction({ nativeAttached: true, keyboardHeightPx: 320, isRemoteIme: true }), 'KEEP_NATIVE_ATTACHED');
    assert.equal(p.decideHarmonyKeyboardShowAction({ nativeAttached: true, keyboardHeightPx: 0, isRemoteIme: true }), 'TRY_ARKWEB_THEN_FALLBACK');
    assert.equal(p.decideHarmonyKeyboardShowAction({ nativeAttached: false, keyboardHeightPx: 320, isRemoteIme: true }), 'TRY_ARKWEB_THEN_FALLBACK');
    assert.equal(p.decideHarmonyKeyboardShowAction({ nativeAttached: true, keyboardHeightPx: 320, isRemoteIme: false }), 'TRY_ARKWEB_THEN_FALLBACK');
    assert.equal(p.decideHarmonyKeyboardShowAction(
      { nativeAttached: true, keyboardHeightPx: 320, isRemoteIme: true },
      [{ action: 'TRY_ARKWEB_THEN_FALLBACK' }],
    ), 'TRY_ARKWEB_THEN_FALLBACK');

    // Render-exited recovery policy + table swap
    assert.equal(p.decideRenderExitedRecoveryAction({ controllerAttached: false, inForeground: true, attemptsInWindow: 0, maxAttempts: 3, elapsedSinceLastMs: -1, cooldownMs: 1500 }), 'COOLDOWN_SKIP');
    assert.equal(p.decideRenderExitedRecoveryAction({ controllerAttached: true, inForeground: true, attemptsInWindow: 3, maxAttempts: 3, elapsedSinceLastMs: 5000, cooldownMs: 1500 }), 'EXHAUSTED_SKIP');
    assert.equal(p.decideRenderExitedRecoveryAction({ controllerAttached: true, inForeground: false, attemptsInWindow: 0, maxAttempts: 3, elapsedSinceLastMs: -1, cooldownMs: 1500 }), 'DEFER_TO_FOREGROUND');
    assert.equal(p.decideRenderExitedRecoveryAction({ controllerAttached: true, inForeground: true, attemptsInWindow: 1, maxAttempts: 3, elapsedSinceLastMs: 500, cooldownMs: 1500 }), 'COOLDOWN_SKIP');
    assert.equal(p.decideRenderExitedRecoveryAction({ controllerAttached: true, inForeground: true, attemptsInWindow: 1, maxAttempts: 3, elapsedSinceLastMs: 2000, cooldownMs: 1500 }), 'REFRESH_NOW');
    assert.equal(p.decideRenderExitedRecoveryAction(
      { controllerAttached: true, inForeground: true, attemptsInWindow: 0, maxAttempts: 3, elapsedSinceLastMs: -1, cooldownMs: 1500 },
      [{ action: 'DEFER_TO_FOREGROUND' }],
    ), 'DEFER_TO_FOREGROUND');
  `);
});
