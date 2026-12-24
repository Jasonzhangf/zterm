import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractApkSmokeBridgeDebugTargetFromLocalStorageSnapshot,
  extractApkSmokeBridgeDebugTargetFromStorageDump,
} from '../../test-support/android-apk-smoke-device-bridge-target';

describe('android apk smoke device bridge target parser', () => {
  it('keeps the real-device verifier on the requested bridge host instead of clicking an arbitrary saved connection', () => {
    const script = readFileSync(
      join(process.cwd(), 'scripts', 'terminal-real-device-evidence.ts'),
      'utf8',
    );

    expect(script).toContain(
      "candidate.getAttribute('data-testid') === 'saved-connection-open'",
    );
    expect(script).toContain('(candidate.textContent || \'\').includes');
    expect(script).not.toContain("settings.targetHost = '127.0.0.1'");
    expect(script).toContain('resolveDaemonDeviceHost()');
    expect(script).toContain(
      'Number((value as Record<string, unknown>).targetServerCount) < 1',
    );
    expect(script.indexOf('await emitDebugInputThroughImeAnchor(serial, inputSample)'))
      .toBeLessThan(script.indexOf('const afterInputPng = capturePng(serial)'));
  });

  it('prefers the active open tab target from localStorage dump truth', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromStorageDump([
      'random-prefix zterm:active-session',
      'session-live-2',
      'zterm:open-tabs',
      JSON.stringify([
        {
          sessionId: 'session-live-1',
          bridgeHost: '100.66.1.81',
          bridgePort: 3333,
          authToken: 'token-a',
          sessionName: 'main',
        },
        {
          sessionId: 'session-live-2',
          bridgeHost: '100.66.1.82',
          bridgePort: 4444,
          authToken: 'token-b',
          sessionName: 'logs',
          daemonHostId: 'daemon-b',
        },
      ]),
    ].join('\n'));

    expect(parsed.activeSessionId).toBe('session-live-2');
    expect(parsed.target).toEqual(expect.objectContaining({
      source: 'active-open-tab',
      bridgeHost: '100.66.1.82',
      bridgePort: 4444,
      authToken: 'token-b',
      sessionId: 'session-live-2',
      daemonHostId: 'daemon-b',
    }));
  });

  it('falls back to bridge settings default server when no active open tab is present', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromStorageDump([
      'zterm:bridge-settings',
      JSON.stringify({
        targetHost: '',
        targetPort: 3333,
        targetAuthToken: '',
        servers: [
          {
            id: 'preset-1',
            name: 'Tailscale',
            targetHost: '100.66.1.90',
            targetPort: 3333,
            authToken: 'token-server',
            relayHostId: 'daemon-ts',
          },
        ],
        defaultServerId: 'preset-1',
      }),
    ].join('\n'));

    expect(parsed.target).toEqual(expect.objectContaining({
      source: 'bridge-settings-server',
      bridgeHost: '100.66.1.90',
      bridgePort: 3333,
      authToken: 'token-server',
      daemonHostId: 'daemon-ts',
    }));
  });

  it('extracts bridge target from fragmented WebView LevelDB open-tab truth', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromStorageDump([
      'zterm:active-sessiondR',
      'l-1778548350941-m0zaq5ut(',
      '_RV)D35242-gfbyoilv(',
      ']R)L4465921-yq0l9dr6(',
      '[)',
      '_http://localhost',
      'zterm:open-tabs7R',
      '[{"sessionId":',
      'd-1778544465921-yq0l9dr6","N*',
      '1b74bfc3-0e73-4b34-a4fb-bdd312dcf0bf","connectionName":"100.66.1.82  demo-route-shell","bridgeHost":"100.66.1.82","bridgePort":3333,"daemonHostId":"daemon-Macstudio.l!<-128564413166185',
      's',
      'r>',
      '0authToken":"w!9-412345!lautoCommand":"","createdAt":!6,493887470},{h%1',
    ].join('\n'));

    expect(parsed.target).toEqual(expect.objectContaining({
      source: 'open-tab',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      authToken: 'w!9-412345!l',
      sessionId: 'session-1778544465921-yq0l9dr6',
    }));
  });

  it('keeps fragmented open-tab host/port but falls back to bridge-settings auth token when open-tab token is binary-polluted', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromStorageDump([
      'bridge-settings',
      ':l{"targetHost":"100.66.1.82",',
      '$Port":3333',
      '0AuthToken":"wterm-redacted-test-token","xCacheLines":3000}',
      '_http://localhost',
      'zterm:open-tabs7R',
      '[{"sessionId":',
      'd-1778544465921-yq0l9dr6","N*',
      '1b74bfc3-0e73-4b34-a4fb-bdd312dcf0bf","connectionName":"100.66.1.82  demo-route-shell","bridgeHost":"100.66.1.82","bridgePort":3333,"daemonHostId":"daemon-Macstudio.local-128564413166185f",',
      '0authToken":"w!9-412345!lautoCommand":"","createdAt":1778544465921',
    ].join('\n'));

    expect(parsed.target).toEqual(expect.objectContaining({
      source: 'open-tab',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      authToken: 'wterm-redacted-test-token',
      sessionId: 'session-1778544465921-yq0l9dr6',
    }));
  });

  it('does not resurrect stale fragmented open tabs when current open-tabs truth is empty', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromStorageDump([
      'zterm:active-session',
      "session-1782952800836-0hoooloi'_http://localhost",
      '_http://localhost',
      'zterm:open-tabs7R',
      '[{"sessionId":',
      'd-1778544465921-yq0l9dr6","bridgeHost":"100.66.1.82","bridgePort":3333,"authToken":"old-token","sessionName":"old"}',
      'bridge-settings',
      ':l{"targetHost":"100.66.1.82",',
      '$Port":3333',
      '0AuthToken":"wterm-redacted-test-token","xCacheLines":3000}',
      '_http://localhost',
      'zterm:open-tabs',
      'T[]',
    ].join('\n'));

    expect(parsed.activeSessionId).toBeNull();
    expect(parsed.target).toEqual(expect.objectContaining({
      source: 'bridge-settings-target',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      authToken: 'wterm-redacted-test-token',
    }));
    expect(parsed.target).not.toEqual(expect.objectContaining({
      sessionId: 'session-1778544465921-yq0l9dr6',
    }));
  });

  it('uses the active terminal-layout tab when localStorage has multiple open tabs', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromLocalStorageSnapshot({
      'zterm:open-tabs': JSON.stringify([
        {
          sessionId: 'session-1',
          bridgeHost: '100.66.1.81',
          bridgePort: 3333,
          authToken: 'token-a',
        },
        {
          sessionId: 'session-2',
          bridgeHost: '100.66.1.82',
          bridgePort: 4444,
          authToken: 'token-b',
        },
      ]),
      'zterm:terminal-layout': JSON.stringify({
        panes: [{
          id: 'pane-1',
          tabs: [
            { id: 'tab-1', sessionId: 'session-1' },
            { id: 'tab-2', sessionId: 'session-2' },
          ],
          activeTabId: 'tab-2',
        }],
        activePaneId: 'pane-1',
      }),
    });

    expect(parsed.activeSessionId).toBe('session-2');
    expect(parsed.target).toEqual(expect.objectContaining({
      source: 'active-open-tab',
      bridgeHost: '100.66.1.82',
      bridgePort: 4444,
      authToken: 'token-b',
      sessionId: 'session-2',
    }));
  });

  it('fails explicitly when current layout points to no open tab', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromLocalStorageSnapshot({
      'zterm:open-tabs': JSON.stringify([{
        sessionId: 'session-stale',
        bridgeHost: '100.66.1.81',
        bridgePort: 3333,
        authToken: 'stale-token',
      }]),
      'zterm:terminal-layout': JSON.stringify({
        panes: [{
          id: 'pane-1',
          tabs: [{ id: 'tab-1', sessionId: 'session-current' }],
          activeTabId: 'tab-1',
        }],
        activePaneId: 'pane-1',
      }),
    });

    expect(parsed.activeSessionId).toBe('session-current');
    expect(parsed.target).toBeNull();
  });

  it('uses bridge settings only when the current open-tab value is empty', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromLocalStorageSnapshot({
      'zterm:open-tabs': '[]',
      'zterm:bridge-settings': JSON.stringify({
        targetHost: '100.86.84.63',
        targetPort: 3333,
        targetAuthToken: 'settings-token',
      }),
    });

    expect(parsed.target).toEqual(expect.objectContaining({
      source: 'bridge-settings-target',
      bridgeHost: '100.86.84.63',
      bridgePort: 3333,
      authToken: 'settings-token',
    }));
  });

  it('returns null when no bridge-like payload exists in the dump', () => {
    const parsed = extractApkSmokeBridgeDebugTargetFromStorageDump('hello\nworld\nno json here');
    expect(parsed.activeSessionId).toBeNull();
    expect(parsed.target).toBeNull();
  });
});
