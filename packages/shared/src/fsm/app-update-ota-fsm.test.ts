import { describe, expect, it } from 'vitest';
import {
  applyAppUpdateOtaEvent,
  createInitialAppUpdateOtaMemory,
  enabledAppUpdateOtaOperations,
} from './app-update-ota-fsm';

describe('app-update-ota-fsm', () => {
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
});
