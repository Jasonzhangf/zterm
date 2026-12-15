import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
import type { AppUpdatePreferences } from '../lib/app-update';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { AppUpdateManifestCandidate } from '../lib/plugin-settings-update/settings-update-contract';

// ---------------------------------------------------------------------------
// 1. Settings Diagnostics Upload Target Plan (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SettingsDiagUploadPlanKind =
  | 'upload-to-relay-with-ws-fallback'
  | 'upload-to-relay-http-only'
  | 'upload-to-daemon-with-ws-fallback'
  | 'upload-to-daemon-http-only';

type SettingsDiagUploadTargetRow = {
  readonly isRelayTarget: boolean;
  readonly hasRelayWsChannel: boolean;
  readonly plan: SettingsDiagUploadPlanKind;
  readonly authSource: 'relay-token' | 'daemon-token';
  readonly attachRelayWs: boolean;
};

// @table:decisions module=settings_page_chips object=SettingsDiagnosticsUploadTargetPlan
export const SETTINGS_DIAG_UPLOAD_TARGET_TABLE: readonly SettingsDiagUploadTargetRow[] = [
  {
    isRelayTarget: true,
    hasRelayWsChannel: true,
    plan: 'upload-to-relay-with-ws-fallback',
    authSource: 'relay-token',
    attachRelayWs: true,
  },
  {
    isRelayTarget: true,
    hasRelayWsChannel: false,
    plan: 'upload-to-relay-http-only',
    authSource: 'relay-token',
    attachRelayWs: false,
  },
  {
    isRelayTarget: false,
    hasRelayWsChannel: true,
    plan: 'upload-to-daemon-with-ws-fallback',
    authSource: 'daemon-token',
    attachRelayWs: true,
  },
  {
    isRelayTarget: false,
    hasRelayWsChannel: false,
    plan: 'upload-to-daemon-http-only',
    authSource: 'daemon-token',
    attachRelayWs: false,
  },
];

export interface SettingsDiagUploadTargetInput {
  readonly reportServerUploadUrl?: string | null;
  readonly primaryDaemonCandidateUrl?: string | null;
  readonly defaultServerAuthToken?: string | null;
  readonly targetAuthToken?: string | null;
  readonly traversalRelay?: BridgeSettings['traversalRelay'] | null;
}

export interface SettingsDiagUploadRelayWsConfig {
  readonly wsDevicesUrl: string;
  readonly accessToken: string;
  readonly deviceId: string;
  readonly deviceName: string;
}

export interface SettingsDiagUploadTargetOutput {
  readonly plan: SettingsDiagUploadPlanKind;
  readonly serverBaseUrl: string;
  readonly authToken: string | null;
  readonly relayWs: SettingsDiagUploadRelayWsConfig | null;
}

interface NormalizedDiagUploadFacts {
  readonly input: SettingsDiagUploadTargetInput;
  readonly serverBaseUrl: string;
  readonly isRelayTarget: boolean;
  readonly hasRelayWsChannel: boolean;
}

export const SETTINGS_DIAG_UPLOAD_TARGET_CHIPS: CompositeChip<
  undefined,
  SettingsDiagUploadTargetInput,
  SettingsDiagUploadTargetOutput
> = bindTypedChips(
  'settings.diag_upload_target.chips',
  'settings_diag_upload_context',
  'settings_diag_upload_target_plan',
  [
    chip<
      undefined,
      SettingsDiagUploadTargetInput,
      NormalizedDiagUploadFacts
    >(
      'resolve_settings_diag_upload_endpoints',
      'settings_diag_upload_context',
      'normalized_settings_diag_upload_facts',
      'Pure',
      (_ctx, input) => {
        const relayBaseUrl = input.traversalRelay?.relayBaseUrl?.trim() || '';
        const serverBaseUrl =
          input.reportServerUploadUrl
          || input.primaryDaemonCandidateUrl
          || relayBaseUrl
          || '';
        const isRelayTarget = Boolean(relayBaseUrl && serverBaseUrl === relayBaseUrl);
        const hasRelayWsChannel = Boolean(
          input.traversalRelay?.wsDevicesUrl && input.traversalRelay?.accessToken,
        );
        return {
          input,
          serverBaseUrl,
          isRelayTarget,
          hasRelayWsChannel,
        };
      },
    ),
    chip<
      undefined,
      NormalizedDiagUploadFacts,
      SettingsDiagUploadTargetOutput
    >(
      'decide_settings_diag_upload_target_plan',
      'normalized_settings_diag_upload_facts',
      'settings_diag_upload_target_plan',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          SETTINGS_DIAG_UPLOAD_TARGET_TABLE,
          (candidate) =>
            candidate.isRelayTarget === facts.isRelayTarget
            && candidate.hasRelayWsChannel === facts.hasRelayWsChannel,
        );
        const relay = facts.input.traversalRelay;
        const authToken =
          row.authSource === 'relay-token'
            ? (relay?.accessToken || facts.input.targetAuthToken || null)
            : (facts.input.defaultServerAuthToken || facts.input.targetAuthToken || null);
        const relayWs =
          row.attachRelayWs && relay?.wsDevicesUrl && relay.accessToken
            ? {
                wsDevicesUrl: relay.wsDevicesUrl,
                accessToken: relay.accessToken,
                deviceId: relay.deviceId || 'zterm-android-diag',
                deviceName: relay.deviceName || 'Android Client',
              }
            : null;
        return {
          plan: row.plan,
          serverBaseUrl: facts.serverBaseUrl,
          authToken,
          relayWs,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Settings Update Manifest Auto-Sync (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SettingsUpdateManifestSyncAction =
  | 'preserve-current-draft'
  | 'apply-tailscale-candidate'
  | 'apply-relay-candidate'
  | 'fallback-props-preferences';

type SettingsUpdateManifestSyncRow = {
  readonly userEditedInSession: boolean;
  readonly pinnedByUserOrSelection: boolean | undefined;
  readonly hasTailscaleCandidate: boolean | undefined;
  readonly hasRelayCandidate: boolean | undefined;
  readonly action: SettingsUpdateManifestSyncAction;
};

// @table:decisions module=settings_page_chips object=SettingsUpdateManifestAutoSync
export const SETTINGS_UPDATE_MANIFEST_SYNC_TABLE: readonly SettingsUpdateManifestSyncRow[] = [
  {
    userEditedInSession: true,
    pinnedByUserOrSelection: undefined,
    hasTailscaleCandidate: undefined,
    hasRelayCandidate: undefined,
    action: 'preserve-current-draft',
  },
  {
    userEditedInSession: false,
    pinnedByUserOrSelection: true,
    hasTailscaleCandidate: undefined,
    hasRelayCandidate: undefined,
    action: 'preserve-current-draft',
  },
  {
    userEditedInSession: false,
    pinnedByUserOrSelection: false,
    hasTailscaleCandidate: true,
    hasRelayCandidate: undefined,
    action: 'apply-tailscale-candidate',
  },
  {
    userEditedInSession: false,
    pinnedByUserOrSelection: false,
    hasTailscaleCandidate: false,
    hasRelayCandidate: true,
    action: 'apply-relay-candidate',
  },
  {
    userEditedInSession: false,
    pinnedByUserOrSelection: false,
    hasTailscaleCandidate: false,
    hasRelayCandidate: false,
    action: 'fallback-props-preferences',
  },
];

export interface SettingsUpdateManifestSyncInput {
  readonly currentDraft: AppUpdatePreferences;
  readonly propsPreferences: AppUpdatePreferences;
  readonly userEditedInSession: boolean;
  readonly tailscaleCandidate: AppUpdateManifestCandidate | null;
  readonly relayCandidate: AppUpdateManifestCandidate | null;
}

export interface SettingsUpdateManifestSyncOutput {
  readonly action: SettingsUpdateManifestSyncAction;
  readonly nextDraft: AppUpdatePreferences;
}

export const SETTINGS_UPDATE_MANIFEST_SYNC_CHIPS: CompositeChip<
  undefined,
  SettingsUpdateManifestSyncInput,
  SettingsUpdateManifestSyncOutput
> = bindTypedChips(
  'settings.update_manifest_sync.chips',
  'settings_update_manifest_sync_input',
  'settings_update_manifest_sync_plan',
  [
    chip<
      undefined,
      SettingsUpdateManifestSyncInput,
      {
        readonly input: SettingsUpdateManifestSyncInput;
        readonly pinnedByUserOrSelection: boolean;
        readonly hasTailscaleCandidate: boolean;
        readonly hasRelayCandidate: boolean;
      }
    >(
      'inspect_settings_update_manifest_candidates',
      'settings_update_manifest_sync_input',
      'normalized_settings_manifest_sync_facts',
      'Pure',
      (_ctx, input) => ({
        input,
        pinnedByUserOrSelection:
          Boolean(input.currentDraft.manifestUrl.trim())
          && (
            input.currentDraft.manifestSource === 'user-saved'
            || Boolean(input.currentDraft.explicitlySelected)
          ),
        hasTailscaleCandidate: input.tailscaleCandidate !== null,
        hasRelayCandidate: input.relayCandidate !== null,
      }),
    ),
    chip<
      undefined,
      {
        readonly input: SettingsUpdateManifestSyncInput;
        readonly pinnedByUserOrSelection: boolean;
        readonly hasTailscaleCandidate: boolean;
        readonly hasRelayCandidate: boolean;
      },
      SettingsUpdateManifestSyncOutput
    >(
      'decide_settings_update_manifest_sync_action',
      'normalized_settings_manifest_sync_facts',
      'settings_update_manifest_sync_plan',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          SETTINGS_UPDATE_MANIFEST_SYNC_TABLE,
          (candidate) =>
            candidate.userEditedInSession === facts.input.userEditedInSession
            && (
              candidate.pinnedByUserOrSelection === undefined
              || candidate.pinnedByUserOrSelection === facts.pinnedByUserOrSelection
            )
            && (
              candidate.hasTailscaleCandidate === undefined
              || candidate.hasTailscaleCandidate === facts.hasTailscaleCandidate
            )
            && (
              candidate.hasRelayCandidate === undefined
              || candidate.hasRelayCandidate === facts.hasRelayCandidate
            ),
        );

        if (row.action === 'preserve-current-draft') {
          return {
            action: row.action,
            nextDraft: facts.input.currentDraft,
          };
        }
        if (row.action === 'apply-tailscale-candidate' && facts.input.tailscaleCandidate) {
          return {
            action: row.action,
            nextDraft: {
              ...facts.input.propsPreferences,
              manifestUrl: facts.input.tailscaleCandidate.manifestUrl,
              manifestSource: facts.input.tailscaleCandidate.manifestSource,
            },
          };
        }
        if (row.action === 'apply-relay-candidate' && facts.input.relayCandidate) {
          return {
            action: row.action,
            nextDraft: {
              ...facts.input.propsPreferences,
              manifestUrl: facts.input.relayCandidate.manifestUrl,
              manifestSource: facts.input.relayCandidate.manifestSource,
            },
          };
        }
        return {
          action: row.action,
          nextDraft: facts.input.propsPreferences,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Settings Live Preview Reconcile Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SettingsLivePreviewReconcileAction =
  | 'patch-appearance-fields-only'
  | 'replace-full-draft-and-sort-servers';

type SettingsLivePreviewReconcileRow = {
  readonly hasLivePreviewPatch: boolean;
  readonly action: SettingsLivePreviewReconcileAction;
};

// @table:decisions module=settings_page_chips object=SettingsLivePreviewReconcilePolicy
export const SETTINGS_LIVE_PREVIEW_RECONCILE_TABLE: readonly SettingsLivePreviewReconcileRow[] = [
  {
    hasLivePreviewPatch: true,
    action: 'patch-appearance-fields-only',
  },
  {
    hasLivePreviewPatch: false,
    action: 'replace-full-draft-and-sort-servers',
  },
];

export interface SettingsLivePreviewReconcileInput {
  readonly hasLivePreviewPatch: boolean;
}

export interface SettingsLivePreviewReconcileOutput {
  readonly action: SettingsLivePreviewReconcileAction;
}

export const SETTINGS_LIVE_PREVIEW_RECONCILE_CHIPS: CompositeChip<
  undefined,
  SettingsLivePreviewReconcileInput,
  SettingsLivePreviewReconcileOutput
> = bindTypedChips(
  'settings.live_preview_reconcile.chips',
  'settings_live_preview_state',
  'settings_live_preview_reconcile_plan',
  [
    chip<
      undefined,
      SettingsLivePreviewReconcileInput,
      SettingsLivePreviewReconcileInput
    >(
      'inspect_settings_live_preview_patch',
      'settings_live_preview_state',
      'normalized_settings_live_preview_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<
      undefined,
      SettingsLivePreviewReconcileInput,
      SettingsLivePreviewReconcileOutput
    >(
      'decide_settings_live_preview_reconcile',
      'normalized_settings_live_preview_facts',
      'settings_live_preview_reconcile_plan',
      'Pure',
      (_ctx, facts) => ({
        action: decideRow(
          SETTINGS_LIVE_PREVIEW_RECONCILE_TABLE,
          (row) => row.hasLivePreviewPatch === facts.hasLivePreviewPatch,
        ).action,
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Settings Save Commit Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SettingsSaveCommitOutcome =
  | 'bridge-save-failed'
  | 'update-preferences-save-failed'
  | 'all-saved';

type SettingsSaveCommitRow = {
  readonly bridgeSaveOk: boolean;
  readonly updateSaveOk: boolean | undefined;
  readonly outcome: SettingsSaveCommitOutcome;
  readonly nextSaveState: 'saved' | 'error';
};

// @table:decisions module=settings_page_chips object=SettingsSaveCommitDisposition
export const SETTINGS_SAVE_COMMIT_TABLE: readonly SettingsSaveCommitRow[] = [
  {
    bridgeSaveOk: false,
    updateSaveOk: undefined,
    outcome: 'bridge-save-failed',
    nextSaveState: 'error',
  },
  {
    bridgeSaveOk: true,
    updateSaveOk: false,
    outcome: 'update-preferences-save-failed',
    nextSaveState: 'error',
  },
  {
    bridgeSaveOk: true,
    updateSaveOk: true,
    outcome: 'all-saved',
    nextSaveState: 'saved',
  },
];

export interface SettingsSaveCommitInput {
  readonly bridgeSaveOk: boolean;
  readonly updateSaveOk: boolean;
}

export interface SettingsSaveCommitOutput {
  readonly outcome: SettingsSaveCommitOutcome;
  readonly nextSaveState: 'saved' | 'error';
}

export const SETTINGS_SAVE_COMMIT_RESULT_CHIPS: CompositeChip<
  undefined,
  SettingsSaveCommitInput,
  SettingsSaveCommitOutput
> = bindTypedChips(
  'settings.save_commit_result.chips',
  'settings_save_commit_results',
  'settings_save_commit_disposition',
  [
    chip<
      undefined,
      SettingsSaveCommitInput,
      SettingsSaveCommitInput
    >(
      'normalize_settings_save_commit_results',
      'settings_save_commit_results',
      'normalized_settings_save_commit_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<
      undefined,
      SettingsSaveCommitInput,
      SettingsSaveCommitOutput
    >(
      'decide_settings_save_commit_disposition',
      'normalized_settings_save_commit_facts',
      'settings_save_commit_disposition',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          SETTINGS_SAVE_COMMIT_TABLE,
          (candidate) =>
            candidate.bridgeSaveOk === facts.bridgeSaveOk
            && (
              candidate.updateSaveOk === undefined
              || candidate.updateSaveOk === facts.updateSaveOk
            ),
        );
        return {
          outcome: row.outcome,
          nextSaveState: row.nextSaveState,
        };
      },
    ),
  ],
);
