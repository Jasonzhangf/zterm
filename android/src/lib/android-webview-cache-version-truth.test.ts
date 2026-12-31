import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const mainActivitySource = readFileSync(
  resolve(__dirname, '../../native/android/app/src/main/java/com/zterm/android/MainActivity.java'),
  'utf8',
);

describe('Android WebView asset cache version truth', () => {
  it('delivers the actual native PiP script before the document root exists and routes via typed native bridge', () => {
    const source = mainActivitySource.split('private void dispatchPipStateToWebView')[1]
      .split('String flag = ')[1].split('wv.post(')[0];
    const changes: boolean[] = [];
    const window = {
      __ztermPipActive: false,
      __ztermNativeBridge: { emitPipState: (active: boolean) => changes.push(active) },
    };
    const document = { documentElement: null as null | { dataset: Record<string, string> } };
    const dispatch = (active: boolean) => {
      const script = runInNewContext('const flag = ' + source.replaceAll('String ', 'const ') + 'script', { active });
      runInNewContext(script, { document, window });
    };
    dispatch(false);
    document.documentElement = { dataset: {} };
    dispatch(true);
    expect(document.documentElement.dataset.ztermPip).toBe('1');
    dispatch(false);
    expect(document.documentElement.dataset.ztermPip).toBeUndefined();
    expect(changes).toEqual([false, true, false]);
    expect(mainActivitySource).not.toContain('zterm-pip-change');
    expect(mainActivitySource).not.toContain('zterm-remote-android-back');
    expect(mainActivitySource).not.toContain('zterm-safe-area-change');
    expect(mainActivitySource).not.toContain('zterm-ime-insets-change');
    expect(mainActivitySource).not.toContain('CustomEvent');
  });

  it('clears only WebView asset caches after native versionCode changes', () => {
    expect(mainActivitySource).toContain('clearWebViewAssetCacheAfterUpgrade();');
    expect(mainActivitySource).toContain('getLongVersionCode()');
    expect(mainActivitySource).toContain('PREF_VERSION_CODE');
    expect(mainActivitySource).toContain('WebView/Default/HTTP Cache');
    expect(mainActivitySource).toContain('getCodeCacheDir()');
  });

  it('does not delete WebView localStorage or app data while invalidating stale assets', () => {
    expect(mainActivitySource).not.toContain('app_webview');
    expect(mainActivitySource).not.toContain('Local Storage');
    expect(mainActivitySource).not.toContain('getDataDir()');
    expect(mainActivitySource).not.toContain('clearApplicationUserData');
  });
});
