import { describe, expect, it } from 'vitest';
import {
  APP_UPDATE_OTA_TRANSITION_TABLE,
  APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS,
  APP_UPDATE_GLOBAL_DELIVERY_POLICY_TABLE,
  APP_UPDATE_DOWNLOAD_COMPLETION_POLICY_TABLE,
  applyAppUpdateOtaEvent,
  createInitialAppUpdateOtaMemory,
  decideAppUpdateDeliveryAction,
  decideAppUpdateDownloadCompletionAction,
  enabledAppUpdateOtaOperations,
} from './app-update-ota-fsm';

describe('app-update-ota-fsm', () => {
  it('projects the progress row destination into the update plan', () => {
    const row = APP_UPDATE_OTA_TRANSITION_TABLE.find(r => r.on === 'DOWNLOAD_PROGRESS')!;
    const original = row.to;
    const memory = { ...createInitialAppUpdateOtaMemory('1', 0), state: 'DOWNLOADING' as const };
    try {
      Object.assign(row, { to: 'ERROR' });
      expect(applyAppUpdateOtaEvent(memory, { type: 'DOWNLOAD_PROGRESS', percent: 20 }, { nowMs: 1 }).plan?.nextState)
        .toBe('ERROR');
    } finally {
      Object.assign(row, { to: original });
    }
  });

  it('enforces linear OTA flow through RESTARTING and blocks concurrent re-entry', () => {
    let mem = createInitialAppUpdateOtaMemory('0.1.0.49', 100);
    mem = applyAppUpdateOtaEvent(mem, { type: 'CHECK_START' }, { nowMs: 200 }).memory;
    expect(mem.state).toBe('CHECKING');

    // Duplicate check during CHECKING is refused with zero mutation
    const dup = applyAppUpdateOtaEvent(mem, { type: 'CHECK_START' }, { nowMs: 210 });
    expect(dup.refusedReason).toBeTruthy();
    expect(dup.memory).toBe(mem);

    mem = applyAppUpdateOtaEvent(
      mem,
      { type: 'CHECK_AVAILABLE', versionName: '0.1.0.50', versionCode: 1100000500, packageUrl: 'https://example/pkg.tar.gz' },
      { nowMs: 300 },
    ).memory;
    expect(mem.state).toBe('UPDATE_AVAILABLE');

    mem = applyAppUpdateOtaEvent(mem, { type: 'DOWNLOAD_START' }, { nowMs: 400 }).memory;
    expect(mem.state).toBe('DOWNLOADING');
    expect(enabledAppUpdateOtaOperations(mem).find((o) => o.op === 'downloadAndInstall')?.enabled).toBe(false);

    mem = applyAppUpdateOtaEvent(mem, { type: 'DOWNLOAD_COMPLETE' }, { nowMs: 500 }).memory;
    expect(mem.state).toBe('VERIFYING_AND_EXTRACTING');
    expect(enabledAppUpdateOtaOperations(mem).find((o) => o.op === 'cancel')?.enabled).toBe(false);

    mem = applyAppUpdateOtaEvent(mem, { type: 'EXTRACT_COMPLETE' }, { nowMs: 600 }).memory;
    expect(mem.state).toBe('INSTALLING');

    const installed = applyAppUpdateOtaEvent(mem, { type: 'INSTALL_COMPLETE' }, { nowMs: 700 });
    expect(installed.memory.state).toBe('RESTARTING');
    expect(installed.plan?.shouldForceRelaunch).toBe(true);
    expect(installed.plan?.shouldReleaseLock).toBe(true);
  });

  it('governs global 30-min periodic check, silent background download, and startup upgrade prompt', () => {
    expect(APP_UPDATE_PERIODIC_CHECK_INTERVAL_MS).toBe(1_800_000);

    // Startup with staged package prompts the user to choose whether to upgrade.
    expect(decideAppUpdateDeliveryAction({
      trigger: 'startup', suppressed: false, hasStagedReadyPackage: true, updateAvailable: true, alreadyDownloading: false,
    })).toBe('prompt-staged-upgrade');
    // Startup suppressed stays silent.
    expect(decideAppUpdateDeliveryAction({
      trigger: 'startup', suppressed: true, hasStagedReadyPackage: true, updateAvailable: true, alreadyDownloading: false,
    })).toBe('none');
    // Startup without staged package but with update starts silent download.
    expect(decideAppUpdateDeliveryAction({
      trigger: 'startup', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: false,
    })).toBe('silent-background-download');
    // Periodic check never interrupts when package is already staged or downloading.
    expect(decideAppUpdateDeliveryAction({
      trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: true, updateAvailable: true, alreadyDownloading: false,
    })).toBe('none');
    expect(decideAppUpdateDeliveryAction({
      trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: true,
    })).toBe('none');
    // Periodic check downloads silently when an update is found.
    expect(decideAppUpdateDeliveryAction({
      trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: false,
    })).toBe('silent-background-download');
    // Manual checks prompt immediately.
    expect(decideAppUpdateDeliveryAction({
      trigger: 'manual', suppressed: true, hasStagedReadyPackage: true, updateAvailable: true, alreadyDownloading: false,
    })).toBe('prompt-staged-upgrade');
    expect(decideAppUpdateDeliveryAction({
      trigger: 'manual', suppressed: true, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: false,
    })).toBe('prompt-manual-update');
    expect(decideAppUpdateDeliveryAction({
      trigger: 'manual', suppressed: false, hasStagedReadyPackage: false, updateAvailable: false, alreadyDownloading: false,
    })).toBe('none');

    // Silent downloads stage for next startup; manual downloads prompt immediately.
    expect(decideAppUpdateDownloadCompletionAction(true)).toBe('stage-for-next-startup');
    expect(decideAppUpdateDownloadCompletionAction(false)).toBe('prompt-install-immediately');

    // Cold table replacement proof.
    const replaced = APP_UPDATE_GLOBAL_DELIVERY_POLICY_TABLE.map((row) =>
      row.trigger === 'periodic-background' && row.action === 'silent-background-download'
        ? { ...row, action: 'none' as const }
        : row,
    );
    expect(decideAppUpdateDeliveryAction({
      trigger: 'periodic-background', suppressed: false, hasStagedReadyPackage: false, updateAvailable: true, alreadyDownloading: false,
    }, replaced)).toBe('none');
    expect(decideAppUpdateDownloadCompletionAction(
      true,
      APP_UPDATE_DOWNLOAD_COMPLETION_POLICY_TABLE.map((row) => ({ ...row, action: 'prompt-install-immediately' as const })),
    )).toBe('prompt-install-immediately');
  });
});
