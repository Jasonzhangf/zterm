// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppUpdateSection } from './AppUpdateSection';
import type { AppUpdateSectionProps } from './AppUpdateSection';

describe('AppUpdateSection', () => {
  it('keeps machine order and URL selection stable across refresh, latency and online changes', () => {
    const machine = (id: string, label: string) => ({
      id,
      label,
      manifestUrl: `https://${id}.example/updates/latest.json`,
      manifestSource: 'server-connected' as const,
    });
    const air = machine('air', 'Air | 80ms');
    const studioB = machine('studio-b', 'Studio (Tailscale) | 5ms');
    const studioA = machine('studio-a', 'Studio | 200ms');
    const props: AppUpdateSectionProps = {
      currentVersionName: '0.1.6.3602',
      currentVersionCode: 1100036020,
      updateDraft: { manifestUrl: '', autoCheckOnLaunch: false, ignoreUntilManualCheck: false },
      latestManifest: null,
      updateChecking: false,
      updateInstalling: false,
      updateError: null,
      hasNewVersion: false,
      hasUpdateIgnorePolicy: false,
      onUpdateDraftChange: vi.fn(),
      onCheckForUpdate: vi.fn(),
      onInstallUpdate: vi.fn(),
      onResetUpdateIgnorePolicy: vi.fn(),
    };
    const candidates = [studioB, air, studioA];
    Object.freeze(candidates);
    const { rerender } = render(<AppUpdateSection {...props} manifestCandidates={candidates} />);
    const buttons = () => Array.from(screen.getByTestId('settings-update-machine-grid').querySelectorAll('button'));
    const order = () => buttons().map((button) => button.title);
    expect(order()).toEqual([air.label, studioA.label, studioB.label]);
    expect(buttons()[0].style.height).toBe('auto');
    expect(buttons()[0].querySelector('span')!.style.overflowWrap).toBe('anywhere');

    // Click a same-name server through the public button and apply its draft update.
    fireEvent.click(buttons()[2]);
    const change = vi.mocked(props.onUpdateDraftChange);
    expect(change).toHaveBeenCalledTimes(1);
    const selectedDraft = change.mock.calls[0][0](props.updateDraft);
    expect(selectedDraft).toMatchObject({
      manifestUrl: studioB.manifestUrl,
      manifestSource: 'server-connected',
      explicitlySelected: true,
    });
    const refreshedAir = { ...air, label: 'Air | 1ms' };
    const refreshedB = { ...studioB, label: 'Studio (Tailscale) | 900ms' };
    const refreshedA = { ...studioA, label: 'Studio | 2ms' };
    const refresh = (manifestCandidates: AppUpdateSectionProps['manifestCandidates']) => rerender(
      <AppUpdateSection {...props} updateDraft={selectedDraft} manifestCandidates={manifestCandidates} />,
    );
    refresh([refreshedB, refreshedA, refreshedAir]);
    expect(order()).toEqual([refreshedAir.label, refreshedA.label, refreshedB.label]);
    expect(buttons().map((button) => button.textContent)).toEqual(['○ Air', '○ Studio', '● Studio']);
    const selectedNode = buttons()[2];

    // An offline machine disappears; the remaining identities retain their order and selection.
    refresh([refreshedB, refreshedAir]);
    expect(order()).toEqual([refreshedAir.label, refreshedB.label]);
    expect(buttons()[1]).toBe(selectedNode);
    expect(buttons()[1].textContent).toBe('● Studio');
    refresh([refreshedA, refreshedB, refreshedAir]);
    expect(order()).toEqual([refreshedAir.label, refreshedA.label, refreshedB.label]);
    expect(buttons()[2]).toBe(selectedNode);
    expect(buttons()[2].textContent).toBe('● Studio');
    expect(change).toHaveBeenCalledTimes(1);
    fireEvent.click(buttons()[1]);
    expect(change.mock.calls[1][0](selectedDraft).manifestUrl).toBe(studioA.manifestUrl);
    expect(candidates.map((candidate) => candidate.id)).toEqual(['studio-b', 'air', 'studio-a']);
  });

  it('shows current version before latest manifest info', () => {
    render(
      <AppUpdateSection
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updateDraft={{
          manifestUrl: '',
          autoCheckOnLaunch: false,
          skippedVersionCode: undefined,
          ignoreUntilManualCheck: false,
          lastCheckedAt: undefined,
          lastSeenVersionCode: undefined,
        }}
        latestManifest={{
          versionName: '0.1.1.1591',
          versionCode: 1011591,
          apkUrl: 'zterm-0.1.1.1591.apk',
          sha256: 'abc',
          notes: [],
        }}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion
        hasUpdateIgnorePolicy={false}
        onUpdateDraftChange={vi.fn()}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        rollbackBackup={null}
        isRollingBack={false}
        onRollback={vi.fn()}
      />,
    );

    expect(screen.getByText('当前版本 0.1.1.1590')).toBeTruthy();
    expect(screen.getByText('最新版本 0.1.1.1591')).toBeTruthy();
    expect(screen.getByText('内部版本号 versionCode 1011590')).toBeTruthy();
    expect(screen.getByText('最新内部版本号 versionCode 1011591')).toBeTruthy();
  });

  it('does not synthesize a current daemon shortcut without projected candidates', () => {
    render(
      <AppUpdateSection
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updateDraft={{
          manifestUrl: '',
          autoCheckOnLaunch: false,
          skippedVersionCode: undefined,
          ignoreUntilManualCheck: false,
          lastCheckedAt: undefined,
          lastSeenVersionCode: undefined,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onUpdateDraftChange={vi.fn()}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        rollbackBackup={null}
        isRollingBack={false}
        onRollback={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: '使用当前 daemon 地址' })).toBeNull();
  });

  it('fills manifest url from an explicit relay update route candidate', () => {
    const onUpdateDraftChange = vi.fn();

    render(
      <AppUpdateSection
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updateDraft={{
          manifestUrl: '',
          autoCheckOnLaunch: false,
          skippedVersionCode: undefined,
          ignoreUntilManualCheck: false,
          lastCheckedAt: undefined,
          lastSeenVersionCode: undefined,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        manifestCandidates={[
          {
            id: 'relay-public',
            label: 'Relay 公网',
            manifestUrl: 'https://relay.codewhisper.cc:18443/relay/updates/latest.json',
            manifestSource: 'relay-injected',
          },
          {
            id: 'daemon-direct',
            label: 'Mac Studio daemon',
            manifestUrl: 'http://100.66.1.82:3333/updates/latest.json',
            manifestSource: 'server-connected',
          },
        ]}
        onUpdateDraftChange={onUpdateDraftChange}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        rollbackBackup={null}
        isRollingBack={false}
        onRollback={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '使用 Relay 公网' }));
    expect(onUpdateDraftChange).toHaveBeenCalledTimes(1);
    expect(onUpdateDraftChange.mock.calls[0][0]({
      manifestUrl: '',
      manifestSource: 'none',
      autoCheckOnLaunch: false,
      ignoreUntilManualCheck: false,
    })).toMatchObject({
      manifestUrl: 'https://relay.codewhisper.cc:18443/relay/updates/latest.json',
      manifestSource: 'relay-injected',
    });
  });

  it('shows rollback button when rollback backup exists and triggers onRollback', () => {
    const onRollback = vi.fn();

    render(
      <AppUpdateSection
        currentVersionName="0.1.1.1590"
        currentVersionCode={1011590}
        updateDraft={{
          manifestUrl: '',
          autoCheckOnLaunch: false,
          skippedVersionCode: undefined,
          ignoreUntilManualCheck: false,
          lastCheckedAt: undefined,
          lastSeenVersionCode: undefined,
          rollbackBackup: null,
        }}
        latestManifest={null}
        updateChecking={false}
        updateInstalling={false}
        updateError={null}
        hasNewVersion={false}
        hasUpdateIgnorePolicy={false}
        onUpdateDraftChange={vi.fn()}
        onCheckForUpdate={vi.fn()}
        onInstallUpdate={vi.fn()}
        onResetUpdateIgnorePolicy={vi.fn()}
        rollbackBackup={{
          versionCode: 1011589,
          versionName: '0.1.1.1589',
          filePath: '/tmp/rollback.apk',
          sha256: 'abc',
          backedUpAt: 123456789,
        }}
        isRollingBack={false}
        onRollback={onRollback}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '回退到 0.1.1.1589' }));
    expect(onRollback).toHaveBeenCalledTimes(1);
  });
});
