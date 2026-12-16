import {
  decideRow,
} from '@zterm/shared';
import type { AppUpdatePreferences } from '../lib/app-update';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { AppUpdateManifestCandidate } from '../lib/plugin-settings-update/settings-update-contract';

// ---------------------------------------------------------------------------
// 1. Settings Diagnostics Upload Target Plan (@table:decisions + decideRow)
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

// @table:decisions module=settings_page_policy object=SettingsDiagnosticsUploadTargetPlan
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

export function decideSettingsDiagUploadTarget(
  input: SettingsDiagUploadTargetInput,
): SettingsDiagUploadTargetOutput {
  const stage0: NormalizedDiagUploadFacts = ((input: SettingsDiagUploadTargetInput): NormalizedDiagUploadFacts => {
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
      })(input);
  return ((facts: NormalizedDiagUploadFacts): SettingsDiagUploadTargetOutput => {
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
      })(stage0);
}

// ---------------------------------------------------------------------------
// 2. Settings Update Manifest Auto-Sync (@table:decisions + decideRow)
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

// @table:decisions module=settings_page_policy object=SettingsUpdateManifestAutoSync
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

export function decideSettingsUpdateManifestSync(
  input: SettingsUpdateManifestSyncInput,
): SettingsUpdateManifestSyncOutput {
  const stage0: {
        readonly input: SettingsUpdateManifestSyncInput;
        readonly pinnedByUserOrSelection: boolean;
        readonly hasTailscaleCandidate: boolean;
        readonly hasRelayCandidate: boolean;
      } = ((input: SettingsUpdateManifestSyncInput): {
        readonly input: SettingsUpdateManifestSyncInput;
        readonly pinnedByUserOrSelection: boolean;
        readonly hasTailscaleCandidate: boolean;
        readonly hasRelayCandidate: boolean;
      } => ({
        input,
        pinnedByUserOrSelection:
          Boolean(input.currentDraft.manifestUrl.trim())
          && (
            input.currentDraft.manifestSource === 'user-saved'
            || Boolean(input.currentDraft.explicitlySelected)
          ),
        hasTailscaleCandidate: input.tailscaleCandidate !== null,
        hasRelayCandidate: input.relayCandidate !== null,
      }))(input);
  return ((facts: {
        readonly input: SettingsUpdateManifestSyncInput;
        readonly pinnedByUserOrSelection: boolean;
        readonly hasTailscaleCandidate: boolean;
        readonly hasRelayCandidate: boolean;
      }): SettingsUpdateManifestSyncOutput => {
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
      })(stage0);
}

// ---------------------------------------------------------------------------
// 3. Settings Live Preview Reconcile Policy (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type SettingsLivePreviewReconcileAction =
  | 'patch-appearance-fields-only'
  | 'replace-full-draft-and-sort-servers';

type SettingsLivePreviewReconcileRow = {
  readonly hasLivePreviewPatch: boolean;
  readonly action: SettingsLivePreviewReconcileAction;
};

// @table:decisions module=settings_page_policy object=SettingsLivePreviewReconcilePolicy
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

export function decideSettingsLivePreviewReconcile(
  facts: SettingsLivePreviewReconcileInput,
): SettingsLivePreviewReconcileOutput {
  return {
        action: decideRow(
          SETTINGS_LIVE_PREVIEW_RECONCILE_TABLE,
          (row) => row.hasLivePreviewPatch === facts.hasLivePreviewPatch,
        ).action,
      };
}

// ---------------------------------------------------------------------------
// 4. Settings Save Commit Disposition (@table:decisions + decideRow)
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

// @table:decisions module=settings_page_policy object=SettingsSaveCommitDisposition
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

export function decideSettingsSaveCommitResult(
  facts: SettingsSaveCommitInput,
): SettingsSaveCommitOutput {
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
}
