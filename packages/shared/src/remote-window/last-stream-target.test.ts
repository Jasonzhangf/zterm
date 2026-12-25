import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../connection/remote-window-protocol';
import {
  LAST_STREAM_TARGET_STORAGE_KEY,
  canonicalAppIdentityMatches,
  extractCanonicalAppName,
  matchRememberedStreamTarget,
  matchSavedStreamSessionTarget,
  normalizeCanonicalAppName,
  resolveCanonicalAppTarget,
  resolveStreamTargetSelectionDecision,
  writeRememberedStreamTarget,
  type RememberedStreamTarget,
} from './last-stream-target';

function makeTarget(id: string, ownerName: string, title: string, pid = 100): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    videoTarget: {
      kind: 'app-window',
      appBundleId: pid === 0 ? 'com.zterm.desktop' : `app.${ownerName.toLowerCase()}`,
      pid,
      windowId: pid === 0 ? 'display:1' : id,
      ownerName,
      title,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
    },
    inputTarget: {
      kind: pid === 0 ? 'desktop-display' : 'app-window',
      pid,
      windowId: pid === 0 ? 'display:1' : id,
      appBundleId: pid === 0 ? 'com.zterm.desktop' : `app.${ownerName.toLowerCase()}`,
    } as RemoteWindowStreamTargetManifest['inputTarget'],
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-12-10T00:00:00Z',
    },
    capabilities: {
      supportedInputEvents: ['pointer-click'],
      supportsResize: true,
    },
  };
}

describe('last-stream-target matcher table', () => {
  const desktop = makeTarget('app-window:0:display:1', '桌面全屏', '主显示器', 0);
  const antigravity = makeTarget('app-window:500:9001', 'Antigravity', 'zterm', 500);
  const chatgpt = makeTarget('app-window:600:9002', 'ChatGPT', 'Chat', 600);

  it('matches exact streamTargetId first', () => {
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:600:9002',
      ownerName: 'ChatGPT',
      title: 'Chat',
      updatedAtMs: 1,
    };
    expect(matchRememberedStreamTarget([desktop, antigravity, chatgpt], remembered)?.streamTargetId).toBe('app-window:600:9002');
  });

  it('matches by ownerName after app restart changes pid and windowId', () => {
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:111:2222',
      ownerName: 'Antigravity',
      title: 'old-title',
      isDesktop: false,
      updatedAtMs: 1,
    };
    expect(matchRememberedStreamTarget([desktop, antigravity, chatgpt], remembered)?.streamTargetId).toBe('app-window:500:9001');
  });

  it('matches desktop display when remembered target was desktop', () => {
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:0:display:99',
      isDesktop: true,
      updatedAtMs: 1,
    };
    expect(matchRememberedStreamTarget([antigravity, desktop], remembered)?.streamTargetId).toBe('app-window:0:display:1');
  });

  it('does not pick arbitrary window when multiple same-app candidates remain (order-independent)', () => {
    const winA = makeTarget('app-window:500:101', 'Antigravity', 'project-alpha', 500);
    const winB = makeTarget('app-window:500:102', 'Antigravity', 'project-beta', 500);
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:500:999',
      ownerName: 'Antigravity',
      title: 'closed-project',
      isDesktop: false,
      updatedAtMs: 1,
    };
    expect(matchRememberedStreamTarget([winA, winB], remembered)).toBeNull();
    expect(matchRememberedStreamTarget([winB, winA], remembered)).toBeNull();
    // Ambiguous remembered match must also suppress auto-falling back to an unrelated default window
    expect(
      resolveStreamTargetSelectionDecision({
        targets: [winA, winB, desktop],
        remembered,
        allowDefaultFallback: true,
        pickDefaultTarget: () => desktop,
      }),
    ).toBeNull();
  });

  it('preserves existing stored host records when storage read fails during writeRememberedStreamTarget', () => {
    const backing = new Map<string, string>([
      [
        LAST_STREAM_TARGET_STORAGE_KEY,
        JSON.stringify({
          other: { streamTargetId: 'app-window:9:9', ownerName: 'Terminal', updatedAtMs: 10 },
        }),
      ],
    ]);
    let failRead = true;
    const flakyStorage = {
      getItem: (k: string) => {
        if (failRead) throw new Error('transient read error');
        return backing.get(k) ?? null;
      },
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
      removeItem: (k: string) => {
        backing.delete(k);
      },
    };
    const committedOnFailure = writeRememberedStreamTarget('new', chatgpt, flakyStorage);
    expect(committedOnFailure).toBe(false);
    expect(JSON.parse(backing.get(LAST_STREAM_TARGET_STORAGE_KEY)!)).toEqual({
      other: { streamTargetId: 'app-window:9:9', ownerName: 'Terminal', updatedAtMs: 10 },
    });

    failRead = false;
    const committedOnHealthy = writeRememberedStreamTarget('new', chatgpt, flakyStorage);
    expect(committedOnHealthy).toBe(true);
    const saved = JSON.parse(backing.get(LAST_STREAM_TARGET_STORAGE_KEY)!);
    expect(Object.keys(saved).sort()).toEqual(['new', 'other']);
  });

  it('normalizes and matches canonical app names across restarts, aliases, multi-PID, and machines', () => {
    expect(extractCanonicalAppName('Antigravity · Fixing Multi-Window')).toBe('Antigravity');
    expect(extractCanonicalAppName('iTerm.app')).toBe('iTerm');
    expect(normalizeCanonicalAppName('Anti Gravity')).toBe(normalizeCanonicalAppName('Antigravity'));
    expect(normalizeCanonicalAppName('Gemini Desktop')).toBe(normalizeCanonicalAppName('Gemini'));
    expect(normalizeCanonicalAppName('Google Chrome', 'com.google.Chrome')).toBe(
      normalizeCanonicalAppName('Chrome', 'google-chrome'),
    );

    const antigravityLinux: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:9001:42', 'Anti Gravity', 'zterm workspace', 9001),
      videoTarget: {
        ...makeTarget('app-window:9001:42', 'Anti Gravity', 'zterm workspace', 9001).videoTarget,
        appBundleId: undefined,
      },
    };
    const antigravitySecondary: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:9002:43', 'Antigravity', 'old project', 9002),
      videoTarget: {
        ...makeTarget('app-window:9002:43', 'Antigravity', 'old project', 9002).videoTarget,
        appBundleId: undefined,
      },
    };
    const geminiHost: RemoteWindowStreamTargetManifest = makeTarget(
      'app-window:300:99',
      'Gemini',
      'Daily Brief',
      300,
    );

    // Restores even though saved had stale runtime pid:wid, different bundleId, and alias spelling.
    const matchedAntigravity = resolveCanonicalAppTarget({
      saved: {
        targetRef: 'app-window:111:222',
        appBundleId: 'com.google.antigravity',
        appName: 'Antigravity',
        title: 'zterm workspace',
      },
      targets: [antigravitySecondary, antigravityLinux, geminiHost],
    });
    expect(matchedAntigravity?.streamTargetId).toBe('app-window:9001:42');

    // Matches front-to-back canonical app even with alias spelling and no window title.
    const matchedGemini = resolveCanonicalAppTarget({
      saved: {
        targetRef: 'app-window:555:666',
        appName: 'Gemini Desktop',
      },
      targets: [antigravityLinux, geminiHost],
    });
    expect(matchedGemini?.streamTargetId).toBe('app-window:300:99');

    // Respects reserved sibling slots.
    expect(
      resolveCanonicalAppTarget({
        saved: { appName: 'Antigravity' },
        targets: [antigravityLinux, antigravitySecondary],
        reserved: new Set(['app-window:9001:42']),
      })?.streamTargetId,
    ).toBe('app-window:9002:43');

    // Bare ambiguous title without explicit owner/appName returns undefined on unrelated owner.
    expect(
      canonicalAppIdentityMatches(
        { title: 'HumanAgent' },
        { ownerName: 'Google Chrome', title: 'HumanAgent', targetRef: 'app-window:1640:18842' },
      ),
    ).toBeUndefined();
  });

  it('prefers live on-screen window over stale off-screen exact targetRef or earlier off-screen sibling', () => {
    const offscreenProfiles: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:443:51', 'iTerm2', 'Profiles', 443),
      videoTarget: {
        ...makeTarget('app-window:443:51', 'iTerm2', 'Profiles', 443).videoTarget,
        appBundleId: 'com.googlecode.iterm2',
        isOnScreen: false,
      },
    };
    const onscreenMain: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:443:40', 'iTerm2', 'Default (tmux)', 443),
      videoTarget: {
        ...makeTarget('app-window:443:40', 'iTerm2', 'Default (tmux)', 443).videoTarget,
        appBundleId: 'com.googlecode.iterm2',
        isOnScreen: true,
      },
    };

    expect(
      resolveCanonicalAppTarget({
        saved: {
          targetRef: 'app-window:443:51',
          appBundleId: 'com.googlecode.iterm2',
          ownerName: 'iTerm2',
          title: 'Profiles',
        },
        targets: [offscreenProfiles, onscreenMain],
      })?.streamTargetId,
    ).toBe('app-window:443:40');

    expect(
      resolveCanonicalAppTarget({
        saved: {
          appBundleId: 'com.googlecode.iterm2',
          ownerName: 'iTerm2',
          title: 'Profiles',
        },
        targets: [offscreenProfiles, onscreenMain],
      })?.streamTargetId,
    ).toBe('app-window:443:40');
  });

  it('prefers live on-screen sibling over off-screen exact-ID ghost in recovery matchers', () => {
    const offscreenProfiles: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:443:51', 'iTerm2', 'Profiles', 443),
      videoTarget: {
        ...makeTarget('app-window:443:51', 'iTerm2', 'Profiles', 443).videoTarget,
        appBundleId: 'com.googlecode.iterm2',
        isOnScreen: false,
      },
    };
    const onscreenMain: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:443:40', 'iTerm2', 'Default (tmux)', 443),
      videoTarget: {
        ...makeTarget('app-window:443:40', 'iTerm2', 'Default (tmux)', 443).videoTarget,
        appBundleId: 'com.googlecode.iterm2',
        isOnScreen: true,
      },
    };
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:443:51',
      appBundleId: 'com.googlecode.iterm2',
      ownerName: 'iTerm2',
      title: 'Profiles',
      updatedAtMs: 1,
    };

    expect(matchRememberedStreamTarget([offscreenProfiles, onscreenMain], remembered)?.streamTargetId)
      .toBe('app-window:443:40');
    expect(matchRememberedStreamTarget([offscreenProfiles], remembered)?.streamTargetId)
      .toBe('app-window:443:51');

    const savedQuery = {
      streamTargetId: 'app-window:443:51',
      appBundleId: 'com.googlecode.iterm2',
      title: 'Profiles',
    };
    expect(matchSavedStreamSessionTarget([offscreenProfiles, onscreenMain], savedQuery)?.streamTargetId)
      .toBe('app-window:443:40');
    expect(matchSavedStreamSessionTarget([offscreenProfiles], savedQuery)?.streamTargetId)
      .toBe('app-window:443:51');

    expect(
      resolveStreamTargetSelectionDecision({
        targets: [offscreenProfiles, onscreenMain],
        activeTargetId: 'app-window:443:51',
        remembered,
      })?.streamTargetId,
    ).toBe('app-window:443:40');
    expect(
      resolveStreamTargetSelectionDecision({
        targets: [offscreenProfiles],
        activeTargetId: 'app-window:443:51',
        remembered,
      })?.streamTargetId,
    ).toBe('app-window:443:51');
  });

  it('never writes ephemeral virtual display targets to host remembered target storage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const virtualDisplay: RemoteWindowStreamTargetManifest = {
      ...makeTarget('app-window:0:display:virtual:800x1066', 'ZTerm', '触控扩展屏', 0),
      videoTarget: {
        ...makeTarget('app-window:0:display:virtual:800x1066', 'ZTerm', '触控扩展屏', 0).videoTarget,
        appBundleId: 'com.zterm.virtual-display',
        windowId: 'display:virtual:800x1066',
      },
    };
    expect(writeRememberedStreamTarget('macbookair', virtualDisplay, storage)).toBe(false);
    expect(store.size).toBe(0);
  });
});
