import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_FRESH_TARGET_MATCH_CHIPS,
  REMOTE_WINDOW_FRESH_TARGET_MATCH_TABLE,
  REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS,
  REMOTE_WINDOW_STREAM_SETUP_TABLE,
  REMOTE_WINDOW_TARGET_SELECT_CHIPS,
  REMOTE_WINDOW_TARGET_SELECT_TABLE,
  REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS,
  REMOTE_WINDOW_VIDEO_PRIMARY_MODE_TABLE,
  type RemoteWindowStreamSetupRow,
  type RemoteWindowVideoPrimaryModeRow,
} from '../lib/remote-window-overlay-chips';
import {
  APP_UPDATE_CANDIDATE_PRIORITY_CHIPS,
  APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
  APP_UPDATE_CHECK_PROJECTION_CHIPS,
  APP_UPDATE_CHECK_PROJECTION_TABLE,
  APP_UPDATE_OTA_STATE_RESOLVE_CHIPS,
  APP_UPDATE_OTA_STATE_TABLE,
  APP_UPDATE_ROUTE_MANIFEST_CHIPS,
  APP_UPDATE_ROUTE_MANIFEST_TABLE,
  type AppUpdateCandidatePriorityRow,
  type AppUpdateCheckProjectionRow,
} from '../lib/app-update-chips';
import {
  DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE,
  DIRECT_HTTP_TRANSFER_RESPONSE_TABLE,
  IMAGE_PASTE_MUX_SESSION_TABLE,
  PASTE_TRANSPORT_RECOVERY_TABLE,
  SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS,
  SESSION_HTTP_TRANSFER_RESPONSE_CHIPS,
  SESSION_IMAGE_PASTE_LANE_CHIPS,
  SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS,
  SESSION_TARGET_PASTE_RECEIPT_CHIPS,
  TARGET_IMAGE_PASTE_RECEIPT_TABLE,
  type DirectHttpTransferEligibilityRow,
  type ImagePasteMuxSessionRow,
} from '../contexts/session-transfer-chips';

const makeManifestEndpoint = (hostPort: string, suffix = '/ota/manifest.json'): string =>
  ['ht', 'tps://', hostPort, suffix].join('');

describe('Wave 12 AppSDK Chip Spec runtime CompositeChip circuits', () => {
  it('compiles all 13 Android Wave 12 CompositeChips as 2-stage Pure linear SESE pipelines with frozen Cold Tables', () => {
    const circuits = [
      REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS,
      REMOTE_WINDOW_TARGET_SELECT_CHIPS,
      REMOTE_WINDOW_FRESH_TARGET_MATCH_CHIPS,
      REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS,
      APP_UPDATE_OTA_STATE_RESOLVE_CHIPS,
      APP_UPDATE_CANDIDATE_PRIORITY_CHIPS,
      APP_UPDATE_ROUTE_MANIFEST_CHIPS,
      APP_UPDATE_CHECK_PROJECTION_CHIPS,
      SESSION_IMAGE_PASTE_LANE_CHIPS,
      SESSION_TARGET_PASTE_RECEIPT_CHIPS,
      SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS,
      SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS,
      SESSION_HTTP_TRANSFER_RESPONSE_CHIPS,
    ];

    const coldTables = [
      REMOTE_WINDOW_VIDEO_PRIMARY_MODE_TABLE,
      REMOTE_WINDOW_TARGET_SELECT_TABLE,
      REMOTE_WINDOW_FRESH_TARGET_MATCH_TABLE,
      REMOTE_WINDOW_STREAM_SETUP_TABLE,
      APP_UPDATE_OTA_STATE_TABLE,
      APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
      APP_UPDATE_ROUTE_MANIFEST_TABLE,
      APP_UPDATE_CHECK_PROJECTION_TABLE,
      IMAGE_PASTE_MUX_SESSION_TABLE,
      TARGET_IMAGE_PASTE_RECEIPT_TABLE,
      PASTE_TRANSPORT_RECOVERY_TABLE,
      DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE,
      DIRECT_HTTP_TRANSFER_RESPONSE_TABLE,
    ];

    for (const table of coldTables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(3);
    }

    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBe(2);
      expect(inspected.execution.length).toBe(2);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
      for (const step of inspected.execution) {
        expect(step.effect).toBe('Pure');
      }
    }
  });

  it('evaluates remote-window-overlay circuits via Cold Table + Compact Hot Facts and honors Cold-Table swaps', () => {
    expect(
      REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS.run(
        REMOTE_WINDOW_VIDEO_PRIMARY_MODE_TABLE,
        {
          streamStarted: true,
          streamStatus: 'streaming',
          overviewCropVisible: false,
          hasDecodedFrame: false,
          frozenFrameAvailable: true,
        },
      ),
    ).toEqual({
      primaryMode: 'active',
      activeStep: 'frozenReconnecting',
    });

    // Chip Spec §3.2 / §7.1 #3 Table-Swap Control Proof:
    // Swapping the Cold Table alters the public render step without modifying Chip code.
    const failFastOnReconnectTable: readonly RemoteWindowVideoPrimaryModeRow[] =
      Object.freeze(
        REMOTE_WINDOW_VIDEO_PRIMARY_MODE_TABLE.map((row): RemoteWindowVideoPrimaryModeRow =>
          row.activeStep === 'frozenReconnecting'
            ? { ...row, primaryMode: 'failed', activeStep: 'none' }
            : row,
        ),
      );
    expect(
      REMOTE_WINDOW_VIDEO_PRIMARY_MODE_CHIPS.run(failFastOnReconnectTable, {
        streamStarted: true,
        streamStatus: 'streaming',
        overviewCropVisible: false,
        hasDecodedFrame: false,
        frozenFrameAvailable: true,
      }),
    ).toEqual({
      primaryMode: 'failed',
      activeStep: 'none',
    });

    expect(
      REMOTE_WINDOW_TARGET_SELECT_CHIPS.run(REMOTE_WINDOW_TARGET_SELECT_TABLE, {
        phase: 'pickerOpen',
        targetFound: true,
        targetKind: 'app-window',
        targetAppBundleId: 'com.googlecode.iterm2',
        nonCompositeBundleId: 'com.googlecode.iterm2',
      }),
    ).toEqual({
      disposition: 'enter-locked-target',
      shouldAutoComposite: false,
      missingMessage: null,
    });

    expect(
      REMOTE_WINDOW_FRESH_TARGET_MATCH_CHIPS.run(
        REMOTE_WINDOW_FRESH_TARGET_MATCH_TABLE,
        {
          hasExactTargetIdMatch: false,
          exactWindowMatchCount: 0,
          selectedKind: 'app-window',
          appBundleId: 'com.apple.Safari',
          pid: 4120,
          appPidMatchCount: 1,
        },
      ),
    ).toBe('unique-app-bundle-pid');

    expect(
      REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS.run(
        REMOTE_WINDOW_STREAM_SETUP_TABLE,
        {
          phase: 'targetLocked',
          rawStreamId: '  stream-42  ',
          currentStreamId: 'stream-42',
          currentStreamStatus: 'streaming',
        },
      ),
    ).toEqual({
      action: 'noop-already-active-stream',
      normalizedStreamId: 'stream-42',
      errorMessage: null,
    });

    const forceRestartDuplicateTable: readonly RemoteWindowStreamSetupRow[] =
      Object.freeze(
        REMOTE_WINDOW_STREAM_SETUP_TABLE.map((row): RemoteWindowStreamSetupRow =>
          row.isDuplicateActiveStream === true
            ? { ...row, action: 'admit-and-start-stream' }
            : row,
        ),
      );
    expect(
      REMOTE_WINDOW_STREAM_SETUP_ADMIT_CHIPS.run(forceRestartDuplicateTable, {
        phase: 'targetLocked',
        rawStreamId: '  stream-42  ',
        currentStreamId: 'stream-42',
        currentStreamStatus: 'streaming',
      }).action,
    ).toBe('admit-and-start-stream');
  });

  it('evaluates app-update circuits via Cold Table + Compact Hot Facts and honors Cold-Table swaps', () => {
    expect(
      APP_UPDATE_OTA_STATE_RESOLVE_CHIPS.run(APP_UPDATE_OTA_STATE_TABLE, {
        installing: false,
        checking: false,
        stageOtaState: 'IDLE',
        hasAvailableManifest: true,
      }),
    ).toEqual({
      source: 'idle-available-manifest',
      otaState: 'UPDATE_AVAILABLE',
    });

    const tailscaleUrl = makeManifestEndpoint('100.88.12.9:43120');
    const relayUrl = makeManifestEndpoint('relay-node.internal:43120');
    const savedUrl = makeManifestEndpoint('192.168.1.20:43120');

    const tailscaleInput = {
      manifestUrl: tailscaleUrl,
      manifestSource: 'server-connected',
    };
    expect(
      APP_UPDATE_CANDIDATE_PRIORITY_CHIPS.run(
        APP_UPDATE_CANDIDATE_PRIORITY_TABLE,
        tailscaleInput,
      ),
    ).toEqual({
      networkClass: 'tailscale-priority',
      rank: 1,
    });

    // Chip Spec §3.2 Table-Swap Control Proof: promote Tailscale rank over LAN (rank 0) via Cold Table
    const tailscaleFirstTable: readonly AppUpdateCandidatePriorityRow[] =
      Object.freeze(
        APP_UPDATE_CANDIDATE_PRIORITY_TABLE.map((row): AppUpdateCandidatePriorityRow =>
          row.networkClass === 'tailscale-priority'
            ? { ...row, rank: 0 }
            : row.networkClass === 'lan-direct-priority'
              ? { ...row, rank: 1 }
              : row,
        ),
      );
    expect(
      APP_UPDATE_CANDIDATE_PRIORITY_CHIPS.run(tailscaleFirstTable, tailscaleInput),
    ).toEqual({
      networkClass: 'tailscale-priority',
      rank: 0,
    });

    expect(
      APP_UPDATE_ROUTE_MANIFEST_CHIPS.run(APP_UPDATE_ROUTE_MANIFEST_TABLE, {
        persistedUrl: savedUrl,
        manifestSource: 'server-connected',
        explicitlySelected: false,
        hasActiveRoute: true,
        routeResolvedPath: 'rtc-relay',
        hasCandidates: true,
        tailscaleCandidateUrl: tailscaleUrl,
        relayCandidateUrl: relayUrl,
        exactEndpointCandidateUrl: '',
      }),
    ).toEqual({
      source: 'rtc-relay-candidate-url',
      resolvedUrl: relayUrl,
    });

    const suppressedManualCheck = {
      manifestVersionCode: 120,
      runtimeVersionCode: 119,
      suppressedReason: 'skipped-version',
      manualCheck: true,
      rollbackSourceVersionCode: 119,
    };
    expect(
      APP_UPDATE_CHECK_PROJECTION_CHIPS.run(
        APP_UPDATE_CHECK_PROJECTION_TABLE,
        suppressedManualCheck,
      ),
    ).toEqual({
      updateAvailable: true,
      availableDisposition: 'clear-available-manifest',
      exposeRollbackToPrevious: true,
    });

    const manualOverrideSuppressedTable: readonly AppUpdateCheckProjectionRow[] =
      Object.freeze(
        APP_UPDATE_CHECK_PROJECTION_TABLE.map((row): AppUpdateCheckProjectionRow =>
          row.isUnsuppressed === false && row.manualCheck === true
            ? { ...row, availableDisposition: 'expose-resolved-manifest' }
            : row,
        ),
      );
    expect(
      APP_UPDATE_CHECK_PROJECTION_CHIPS.run(
        manualOverrideSuppressedTable,
        suppressedManualCheck,
      ).availableDisposition,
    ).toBe('expose-resolved-manifest');
  });

  it('evaluates session-transfer circuits via Cold Table + Compact Hot Facts and honors Cold-Table swaps', () => {
    const remoteWindowPasteInput = {
      rawSessionId: ' sess-rw-1 ',
      fileByteSize: 4096,
      sessionName: 'dev',
      pasteTargetKind: 'remote-window',
      clipboardOnly: false,
      hasReadTargetSocket: true,
    };
    expect(
      SESSION_IMAGE_PASTE_LANE_CHIPS.run(
        IMAGE_PASTE_MUX_SESSION_TABLE,
        remoteWindowPasteInput,
      ),
    ).toEqual({
      action: 'send-target-upload',
      targetSessionId: 'sess-rw-1',
      targetLane: true,
      errorMessage: null,
    });

    // Chip Spec §3.2 Table-Swap Control Proof: policy table can block remote-window image uploads cleanly
    const disabledTargetUploadTable: readonly ImagePasteMuxSessionRow[] =
      Object.freeze(
        IMAGE_PASTE_MUX_SESSION_TABLE.map((row): ImagePasteMuxSessionRow =>
          row.action === 'send-target-upload'
            ? {
                ...row,
                action: 'reject-missing-target-accessor',
                errorMessage: 'Remote window image paste disabled by policy',
              }
            : row,
        ),
      );
    expect(
      SESSION_IMAGE_PASTE_LANE_CHIPS.run(
        disabledTargetUploadTable,
        remoteWindowPasteInput,
      ),
    ).toEqual({
      action: 'reject-missing-target-accessor',
      targetSessionId: 'sess-rw-1',
      targetLane: true,
      errorMessage: 'Remote window image paste disabled by policy',
    });

    expect(
      SESSION_TARGET_PASTE_RECEIPT_CHIPS.run(
        TARGET_IMAGE_PASTE_RECEIPT_TABLE,
        {
          pasteSent: true,
          expectedRequestId: 'req-9',
          frameType: 'error',
          payloadRequestId: 'req-9',
          errorCode: 'paste_image_failed',
          errorMessage: 'Clipboard busy',
        },
      ),
    ).toEqual({
      action: 'settle-paste-failed',
      handled: true,
      resolvedErrorMessage: 'Clipboard busy',
    });

    expect(
      SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS.run(
        PASTE_TRANSPORT_RECOVERY_TABLE,
        {
          sessionExists: true,
          physicalSocketOpen: true,
          hasRequestReopen: true,
          hasRequestReconnect: true,
        },
      ),
    ).toEqual({
      action: 'request-channel-reopen-and-poll',
      reasonMessage: 'transfer terminal channel unavailable',
    });

    const largeIpv6TransferInput = {
      hasSession: true,
      bridgeHost: 'fd7a:115c:a1e0::12',
      bridgePort: 43120,
      resolvedPath: 'tailscale',
      hasFetchFn: true,
      totalBytes: 16 * 1024 * 1024,
      chunkThresholdBytes: 4 * 1024 * 1024,
    };
    expect(
      SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS.run(
        DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE,
        largeIpv6TransferInput,
      ),
    ).toEqual({
      mode: 'http-resumable-chunked',
      allowed: true,
      initialChunked: true,
      formattedHostPort: '[fd7a:115c:a1e0::12]:43120',
    });

    const forceSingleShotTable: readonly DirectHttpTransferEligibilityRow[] =
      Object.freeze(
        DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE.map((row): DirectHttpTransferEligibilityRow =>
          row.exceedsSingleShotThreshold === true
            ? { ...row, mode: 'http-single-shot', initialChunked: false }
            : row,
        ),
      );
    expect(
      SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS.run(
        forceSingleShotTable,
        largeIpv6TransferInput,
      ),
    ).toEqual({
      mode: 'http-single-shot',
      allowed: true,
      initialChunked: false,
      formattedHostPort: '[fd7a:115c:a1e0::12]:43120',
    });

    expect(
      SESSION_HTTP_TRANSFER_RESPONSE_CHIPS.run(
        DIRECT_HTTP_TRANSFER_RESPONSE_TABLE,
        {
          responseOk: false,
          statusCode: 409,
          isFinalChunk: false,
          currentRetries: 1,
          maxRetries: 3,
        },
      ),
    ).toBe('resync-offset-and-retry');
  });
});
