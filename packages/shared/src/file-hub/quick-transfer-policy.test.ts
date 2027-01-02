import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DIRECT_INBOX_DIR,
  EXTERNAL_DROP_OUTCOME_RULES,
  HUB_TARGET_SEND_MODE_TABLE,
  REMOTE_FILE_EXECUTABLE_EXTENSIONS,
  REMOTE_FILE_OPEN_DISPOSITION_RULES,
  decideExternalDropOutcome,
  decideHubTargetSendMode,
  decideRemoteFileOpenDisposition,
  filterFileHubItemsByAudience,
  formatFileHubShortTime,
  resolveCollisionFreeFileName,
  sortFileHubItems,
  FILE_HUB_SORT_RULES,
} from './quick-transfer-policy';

describe('quick-transfer-policy', () => {
  it('covers every external drop outcome row with and without active remote panel', () => {
    expect(EXTERNAL_DROP_OUTCOME_RULES).toHaveLength(8);
    expect(decideExternalDropOutcome(true, 'open-remote')).toBe('upload-and-open-remote');
    expect(decideExternalDropOutcome(true, 'paste-path-remote')).toBe('upload-and-paste-path');
    expect(decideExternalDropOutcome(true, 'send-hub')).toBe('open-hub-target-picker');
    expect(decideExternalDropOutcome(true, 'cancel')).toBe('cancel');

    expect(decideExternalDropOutcome(false, 'open-remote')).toBe('open-hub-target-picker');
    expect(decideExternalDropOutcome(false, 'paste-path-remote')).toBe('open-hub-target-picker');
    expect(decideExternalDropOutcome(false, 'send-hub')).toBe('open-hub-target-picker');
    expect(decideExternalDropOutcome(false, 'cancel')).toBe('cancel');
  });

  it('classifies executable/installer extensions to reveal-in-manager and normal files to open-default-app', () => {
    expect(REMOTE_FILE_OPEN_DISPOSITION_RULES).toHaveLength(2);
    expect(REMOTE_FILE_EXECUTABLE_EXTENSIONS).toEqual([
      'sh', 'command', 'bash', 'zsh', 'csh', 'fish',
      'exe', 'bat', 'cmd', 'com', 'ps1', 'vbs', 'msi',
      'dmg', 'pkg', 'app', 'apk', 'hap', 'deb', 'rpm',
      'run', 'appimage', 'jar', 'scr', 'pif',
    ]);

    for (const ext of REMOTE_FILE_EXECUTABLE_EXTENSIONS) {
      expect(decideRemoteFileOpenDisposition(`payload.${ext}`)).toBe('reveal-in-manager');
      expect(decideRemoteFileOpenDisposition(`PAYLOAD.${ext.toUpperCase()}`)).toBe('reveal-in-manager');
    }
    expect(decideRemoteFileOpenDisposition('/Applications/Tool.app/')).toBe('reveal-in-manager');
    expect(decideRemoteFileOpenDisposition('report.pdf')).toBe('open-default-app');
    expect(decideRemoteFileOpenDisposition('photo.PNG')).toBe('open-default-app');
    expect(decideRemoteFileOpenDisposition('README')).toBe('open-default-app');
    expect(decideRemoteFileOpenDisposition('.bashrc')).toBe('open-default-app');
    expect(decideRemoteFileOpenDisposition('notes.txt')).toBe('open-default-app');
    expect(decideRemoteFileOpenDisposition('archive.tar.gz')).toBe('open-default-app');
    expect(decideRemoteFileOpenDisposition('trailing.')).toBe('open-default-app');
  });

  it('resolves collision-free filenames case-insensitively including extensionless, dot, and compound files', () => {
    expect(resolveCollisionFreeFileName([], 'report.pdf')).toBe('report.pdf');
    expect(resolveCollisionFreeFileName(['report.pdf'], 'report.pdf')).toBe('report (2).pdf');
    expect(resolveCollisionFreeFileName(new Set(['REPORT.PDF', 'report (2).pdf']), 'report.pdf')).toBe('report (3).pdf');
    expect(resolveCollisionFreeFileName(['readme'], 'README')).toBe('README (2)');
    expect(resolveCollisionFreeFileName(['.env'], '.env')).toBe('.env (2)');
    expect(resolveCollisionFreeFileName(['.env.local'], '.env.local')).toBe('.env (2).local');
    expect(resolveCollisionFreeFileName(['backup.tar.gz', 'backup (2).tar.gz'], 'backup.tar.gz')).toBe('backup (3).tar.gz');
    expect(resolveCollisionFreeFileName(['notes.'], 'notes.')).toBe('notes. (2)');
    expect(resolveCollisionFreeFileName(['a.txt'], '/tmp/sub/a.txt')).toBe('a (2).txt');
  });

  it('filters file hub items by audience when showAll is false and shows everything when true', () => {
    const items = [
      { id: '1', targets: undefined },
      { id: '2', targets: [] },
      { id: '3', targets: ['all'] },
      { id: '4', targets: ['*'] },
      { id: '5', targets: ['Mac-Studio', 'ipad'] },
      { id: '6', targets: ['other-device'] },
      { id: '7', targets: ['  phone-1  '] },
    ] as const;

    expect(filterFileHubItemsByAudience(items, ['mac-studio', 'PHONE-1'], false).map((x) => x.id)).toEqual([
      '1', '2', '3', '4', '5', '7',
    ]);
    expect(filterFileHubItemsByAudience(items, ['mac-studio'], true).map((x) => x.id)).toEqual([
      '1', '2', '3', '4', '5', '6', '7',
    ]);
    expect(filterFileHubItemsByAudience(items, [], false).map((x) => x.id)).toEqual([
      '1', '2', '3', '4',
    ]);
  });

  it('sorts file hub items by time or natural name in asc/desc without mutating input', () => {
    expect(FILE_HUB_SORT_RULES).toHaveLength(4);
    const items = [
      { itemId: 'c', fileName: 'img10.png', createdAt: '2026-12-20T10:00:00Z' },
      { itemId: 'a', fileName: 'alpha.pdf', createdAt: '2026-12-22T08:00:00Z' },
      { itemId: 'b', fileName: 'img2.png', createdAt: '2026-12-21T09:00:00Z' },
      { itemId: 'd', fileName: 'Beta.txt' },
    ] as const;

    const originalOrder = items.map((i) => i.itemId);
    expect(sortFileHubItems(items, 'time', 'desc').map((i) => i.itemId)).toEqual(['a', 'b', 'c', 'd']);
    expect(sortFileHubItems(items, 'time', 'asc').map((i) => i.itemId)).toEqual(['d', 'c', 'b', 'a']);
    expect(sortFileHubItems(items, 'name', 'asc').map((i) => i.fileName)).toEqual([
      'alpha.pdf',
      'Beta.txt',
      'img2.png',
      'img10.png',
    ]);
    expect(sortFileHubItems(items, 'name', 'desc').map((i) => i.fileName)).toEqual([
      'img10.png',
      'img2.png',
      'Beta.txt',
      'alpha.pdf',
    ]);
    expect(items.map((i) => i.itemId)).toEqual(originalOrder);
    expect(formatFileHubShortTime('2026-12-25T10:05:00')).toBe('12-25 10:05');
    expect(formatFileHubShortTime('')).toBe('');
    expect(formatFileHubShortTime('not-a-date')).toBe('');
  });

  it('decides hub vs direct peer send mode via table lookup and supports table swap', () => {
    expect(DEFAULT_DIRECT_INBOX_DIR).toBe('~/Downloads/zterm-inbox');
    expect(Object.keys(HUB_TARGET_SEND_MODE_TABLE)).toHaveLength(8);

    expect(decideHubTargetSendMode({ isHubTarget: true, targetOnline: true, hasDirectHost: true })).toEqual({
      mode: 'hub-shared',
      route: 't2s-shared-hub',
      fallbackFromOffline: false,
    });
    expect(decideHubTargetSendMode({ isHubTarget: false, targetOnline: true, hasDirectHost: true })).toEqual({
      mode: 'direct-peer-host',
      route: 'direct-lan-p2p',
      fallbackFromOffline: false,
    });
    expect(decideHubTargetSendMode({ isHubTarget: false, targetOnline: true, hasDirectHost: false })).toEqual({
      mode: 'hub-targeted-push',
      route: 't2s-shared-hub',
      fallbackFromOffline: false,
    });
    expect(decideHubTargetSendMode({ isHubTarget: false, targetOnline: false, hasDirectHost: true })).toEqual({
      mode: 'hub-offline-stage',
      route: 't2s-shared-hub',
      fallbackFromOffline: true,
    });

    const swapped = {
      ...HUB_TARGET_SEND_MODE_TABLE,
      'peer:online:host': { mode: 'hub-targeted-push' as const, route: 't2s-shared-hub' as const, fallbackFromOffline: false },
    };
    expect(decideHubTargetSendMode({ isHubTarget: false, targetOnline: true, hasDirectHost: true }, swapped)).toEqual({
      mode: 'hub-targeted-push',
      route: 't2s-shared-hub',
      fallbackFromOffline: false,
    });
  });
});
