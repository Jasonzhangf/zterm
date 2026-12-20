import { describe, expect, it } from 'vitest';
import {
  BUFFER_POST_APPLY_FOLLOWUP_CHIPS,
  BUFFER_POST_APPLY_FOLLOWUP_TABLE,
} from './session-buffer-sync-chips';
import {
  SESSION_CLOSE_DISPOSITION_CHIPS,
  SESSION_CLOSE_DISPOSITION_TABLE,
  SESSION_CONNECT_REUSE_DISPOSITION_CHIPS,
  SESSION_CONNECT_REUSE_DISPOSITION_TABLE,
} from './session-lifecycle-policy-chips';
import {
  TARGET_NETWORK_PROBE_ADMISSION_CHIPS,
  TARGET_NETWORK_PROBE_ADMISSION_TABLE,
} from './session-transport-orchestration-chips';
import {
  SESSION_MUX_OPEN_INTENT_CHIPS,
  MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE,
} from './session-transport-mux-chips';
import {
  APP_UPDATE_CHECK_PROJECTION_CHIPS,
  APP_UPDATE_CHECK_PROJECTION_TABLE,
} from '../lib/app-update-chips';
import {
  REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS,
  REMOTE_WINDOW_STREAM_SETUP_TABLE,
} from '../lib/remote-window-overlay-chips';

describe('android session/update/overlay chips via l0TableDecide', () => {
  it('routes post-apply followup through overridden cold table row', () => {
    const input = {
      needsFollowTailCatchup: true,
      dispatchedVisibleNonGapRepair: false,
      needsVisibleRangeRepair: false,
    };
    expect(BUFFER_POST_APPLY_FOLLOWUP_CHIPS.run(BUFFER_POST_APPLY_FOLLOWUP_TABLE, input)).toBe(
      'tail-catchup',
    );
    const overridden = BUFFER_POST_APPLY_FOLLOWUP_TABLE.map((row) =>
      row.needsFollowTailCatchup ? { ...row, followup: 'done' as const } : row,
    );
    expect(BUFFER_POST_APPLY_FOLLOWUP_CHIPS.run(overridden, input)).toBe('done');
  });

  it('routes session connect reuse and close dispositions via cold table rows', () => {
    const reuseInput = {
      source: 'connect' as const,
      planAction: 'reuse-open' as const,
      planReason: 'matching-open-target',
      pendingTransportOpenStale: false,
    };
    expect(
      SESSION_CONNECT_REUSE_DISPOSITION_CHIPS.run(SESSION_CONNECT_REUSE_DISPOSITION_TABLE, reuseInput)
        .disposition,
    ).toBe('connect-reuse-open');
    const overriddenReuse = SESSION_CONNECT_REUSE_DISPOSITION_TABLE.map((row) =>
      row.source === 'connect' && row.reuseAction === 'reuse-open'
        ? { ...row, disposition: 'connect-open-new' as const }
        : row,
    );
    expect(
      SESSION_CONNECT_REUSE_DISPOSITION_CHIPS.run(overriddenReuse, reuseInput).disposition,
    ).toBe('connect-open-new');

    expect(
      SESSION_CLOSE_DISPOSITION_CHIPS.run(SESSION_CLOSE_DISPOSITION_TABLE, {
        preserveTargetTransport: false,
        socketOpen: true,
        channelMessageOpen: true,
        targetSessionCount: 1,
      }).shouldCloseControlSocket,
    ).toBe(true);
  });

  it('routes target network probe admission and mux open intent via cold table rows', () => {
    const probeInput = {
      hasSocket: true,
      isServiceOwned: false,
      foreground: true,
      readyState: 1,
      connectingStateValue: 0,
      openStateValue: 1,
    };
    expect(
      TARGET_NETWORK_PROBE_ADMISSION_CHIPS.run(TARGET_NETWORK_PROBE_ADMISSION_TABLE, probeInput),
    ).toBe('probe-foreground-open');
    const overriddenProbe = TARGET_NETWORK_PROBE_ADMISSION_TABLE.map((row) =>
      row.action === 'probe-foreground-open'
        ? { ...row, action: 'execute-target-probe' as const }
        : row,
    );
    expect(
      TARGET_NETWORK_PROBE_ADMISSION_CHIPS.run(overriddenProbe, probeInput),
    ).toBe('execute-target-probe');
    expect(
      TARGET_NETWORK_PROBE_ADMISSION_CHIPS.run(TARGET_NETWORK_PROBE_ADMISSION_TABLE, {
        ...probeInput,
        readyState: 0,
        isStaleConnecting: true,
      }),
    ).toBe('retire-stale-foreground-connecting');
    expect(
      TARGET_NETWORK_PROBE_ADMISSION_CHIPS.run(TARGET_NETWORK_PROBE_ADMISSION_TABLE, {
        ...probeInput,
        readyState: 0,
        isStaleConnecting: false,
      }),
    ).toBe('skip-foreground-connecting');

    expect(
      SESSION_MUX_OPEN_INTENT_CHIPS.run(MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE, {
        terminalBackend: 'rex',
        expectedSessionIdentity: '   ',
      }).failureReason,
    ).toBe('missing-identity');
  });

  it('routes app update check projection and overlay setup admission via cold table rows', () => {
    const updateInput = {
      manifestVersionCode: 200,
      runtimeVersionCode: 100,
      suppressedReason: 'skipped',
      manualCheck: false,
    };
    expect(
      APP_UPDATE_CHECK_PROJECTION_CHIPS.run(APP_UPDATE_CHECK_PROJECTION_TABLE, updateInput)
        .availableDisposition,
    ).toBe('retain-previous-available-manifest');
    const overriddenUpdate = APP_UPDATE_CHECK_PROJECTION_TABLE.map((row) =>
      row.updateAvailable && row.isUnsuppressed === false && row.manualCheck === false
        ? { ...row, availableDisposition: 'clear-available-manifest' as const }
        : row,
    );
    expect(
      APP_UPDATE_CHECK_PROJECTION_CHIPS.run(overriddenUpdate, updateInput).availableDisposition,
    ).toBe('clear-available-manifest');

    const setupInput = {
      phase: 'targetLocked' as const,
      rawStreamId: 'stream-1',
      currentStreamId: 'stream-1',
      currentStreamStatus: 'streaming',
    };
    expect(
      REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS.run(REMOTE_WINDOW_STREAM_SETUP_TABLE, setupInput)
        .action,
    ).toBe('noop-already-active-stream');
  });
});
