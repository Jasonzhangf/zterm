import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const androidRoot = resolve(__dirname, '../../native/android/app/src/main');

describe('Android background power policy', () => {
  it('declares explicit persistent-background execution for the Android host daemon', () => {
    const manifest = readFileSync(resolve(androidRoot, 'AndroidManifest.xml'), 'utf8');
    const diagnostics = readFileSync(
      resolve(androidRoot, 'java/com/zterm/android/AndroidHostDiagnostics.java'),
      'utf8',
    );

    expect(manifest).toContain('android.permission.WAKE_LOCK');
    expect(manifest).toContain('android.permission.FOREGROUND_SERVICE_SPECIAL_USE');
    expect(manifest).toContain('android:foregroundServiceType="specialUse"');
    expect(manifest).toContain('android:name=".AndroidDaemonHostService"');
    expect(manifest).toContain('android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS');
    expect(diagnostics).toContain('isIgnoringBatteryOptimizations');
  });

  it('keeps Android transport and network ownership in the connection service', () => {
    const source = readFileSync(resolve(androidRoot, 'java/com/zterm/android/AndroidConnectionService.java'), 'utf8');

    expect(source).toContain('PowerManager.PARTIAL_WAKE_LOCK');
    expect(source).toContain('setReferenceCounted(false)');
    expect(source).toContain('wakeLock.acquire(timeoutMs)');
    expect(source).toContain('registerNetworkCallback');
    expect(source).toContain('networkGeneration');
    expect(source).toContain('retireForNetworkChange');
    expect(source).toContain('onBind');
    expect(source).toContain('START_REDELIVER_INTENT');
    expect(source).toContain('WebSocket');
  });

  it('retires the default network only for VPN overlay endpoint changes', () => {
    const source = readFileSync(resolve(androidRoot, 'java/com/zterm/android/AndroidConnectionService.java'), 'utf8');

    expect(source).toContain('hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)');
    expect(source).toContain('vpn-overlay-added');
    expect(source).toContain('vpn-overlay-removed');
    expect(source).toContain('if (hasVpn == activeNetworkHasVpn) {');
    expect(source).toContain('retireForNetworkChange(reason)');
  });

  it('does not auto-start native execution for zero sessions from activity stop', () => {
    const source = readFileSync(resolve(androidRoot, 'java/com/zterm/android/MainActivity.java'), 'utf8');

    expect(source).not.toContain('pauseTimers()');
    expect(source).not.toContain('getBridge().getWebView().onPause()');
    expect(source).toContain('setRendererPriorityPolicy');
    expect(source).toContain('RENDERER_PRIORITY_IMPORTANT');
    expect(source).toContain('RENDERER_PRIORITY_IMPORTANT,\n                    false');
    expect(source).not.toContain('getStaticWebView');
  });

  it('does not register the legacy WebView heartbeat owner', () => {
    const source = readFileSync(resolve(androidRoot, 'java/com/zterm/android/MainActivity.java'), 'utf8');

    expect(source).not.toContain('BackgroundService');
  });
});
