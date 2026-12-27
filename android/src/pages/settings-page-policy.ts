import { SETTINGS_DIAG_UPLOAD_TARGET_TABLE, SETTINGS_UPDATE_MANIFEST_SYNC_TABLE, SETTINGS_LIVE_PREVIEW_RECONCILE_TABLE, SETTINGS_SAVE_COMMIT_TABLE, SETTINGS_PLATFORM_CAPABILITIES_TABLE } from './settings-page-policy.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { AppUpdatePreferences } from '../lib/app-update';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { AppUpdateManifestCandidate } from '../lib/plugin-settings-update/settings-update-contract';

// ---------------------------------------------------------------------------
// 1. Settings Diagnostics Upload Target Plan (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type SettingsDiagUploadPlanKind =
  | 'upload-to-relay-with-ws-fallback'
  | 'upload-to-relay-http-only'
  | 'upload-to-daemon-with-ws-fallback'
  | 'upload-to-daemon-http-only';

export type SettingsDiagUploadTargetRow = {
  readonly isRelayTarget: boolean;
  readonly hasRelayWsChannel: boolean;
  readonly plan: SettingsDiagUploadPlanKind;
  readonly authSource: 'relay-token' | 'daemon-token';
  readonly attachRelayWs: boolean;
};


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
        const row = decideWorkspaceExact(SETTINGS_DIAG_UPLOAD_TARGET_TABLE, {
          isRelayTarget: facts.isRelayTarget,
          hasRelayWsChannel: facts.hasRelayWsChannel,
        });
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
// 2. Settings Update Manifest Auto-Sync (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type SettingsUpdateManifestSyncAction =
  | 'preserve-current-draft'
  | 'apply-tailscale-candidate'
  | 'apply-relay-candidate'
  | 'fallback-props-preferences';

export type SettingsUpdateManifestSyncRow = {
  readonly userEditedInSession: boolean;
  readonly pinnedByUserOrSelection: boolean | undefined;
  readonly hasTailscaleCandidate: boolean | undefined;
  readonly hasRelayCandidate: boolean | undefined;
  readonly action: SettingsUpdateManifestSyncAction;
};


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
        const row = decideWorkspaceExact(SETTINGS_UPDATE_MANIFEST_SYNC_TABLE, {
          userEditedInSession: facts.input.userEditedInSession,
          pinnedByUserOrSelection: facts.pinnedByUserOrSelection,
          hasTailscaleCandidate: facts.hasTailscaleCandidate,
          hasRelayCandidate: facts.hasRelayCandidate,
        });

        const { input } = facts;
        const nextDraftByAction: Record<typeof row.action, AppUpdatePreferences> = {
          'preserve-current-draft': input.currentDraft,
          'apply-tailscale-candidate': input.tailscaleCandidate
            ? {
                ...input.propsPreferences,
                manifestUrl: input.tailscaleCandidate.manifestUrl,
                manifestSource: input.tailscaleCandidate.manifestSource,
              }
            : input.propsPreferences,
          'apply-relay-candidate': input.relayCandidate
            ? {
                ...input.propsPreferences,
                manifestUrl: input.relayCandidate.manifestUrl,
                manifestSource: input.relayCandidate.manifestSource,
              }
            : input.propsPreferences,
          'fallback-props-preferences': input.propsPreferences,
        };
        return {
          action: row.action,
          nextDraft: nextDraftByAction[row.action],
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 3. Settings Live Preview Reconcile Policy (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type SettingsLivePreviewReconcileAction =
  | 'patch-appearance-fields-only'
  | 'replace-full-draft-and-sort-servers';

export type SettingsLivePreviewReconcileRow = {
  readonly hasLivePreviewPatch: boolean;
  readonly action: SettingsLivePreviewReconcileAction;
};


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
        action: decideWorkspaceExact(SETTINGS_LIVE_PREVIEW_RECONCILE_TABLE, {
          hasLivePreviewPatch: facts.hasLivePreviewPatch,
        }).action,
      };
}

// ---------------------------------------------------------------------------
// 4. Settings Save Commit Disposition (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type SettingsSaveCommitOutcome =
  | 'bridge-save-failed'
  | 'update-preferences-save-failed'
  | 'all-saved';

export type SettingsSaveCommitRow = {
  readonly bridgeSaveOk: boolean;
  readonly updateSaveOk: boolean | undefined;
  readonly outcome: SettingsSaveCommitOutcome;
  readonly nextSaveState: 'saved' | 'error';
};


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
  const row = decideWorkspaceExact(SETTINGS_SAVE_COMMIT_TABLE, {
    bridgeSaveOk: facts.bridgeSaveOk,
    updateSaveOk: facts.updateSaveOk,
  });
        return {
          outcome: row.outcome,
          nextSaveState: row.nextSaveState,
        };
}

// ---------------------------------------------------------------------------
// 5. Settings Platform Capabilities (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type SettingsPlatformKind = 'android-native' | 'harmony' | 'web';

export interface SettingsPlatformCapabilitiesRow {
  readonly platform: SettingsPlatformKind;
  readonly showAndroidHost: boolean;
  readonly showAndroidPermissionChecklist: boolean;
  readonly showVoicePttKey: boolean;
  readonly inputCategoryLabel: string;
  readonly inputGroupTitle: string;
}

export interface SettingsPlatformCapabilities {
  readonly platform: SettingsPlatformKind;
  readonly showAndroidHost: boolean;
  readonly showAndroidPermissionChecklist: boolean;
  readonly showVoicePttKey: boolean;
  readonly inputCategoryLabel: string;
  readonly inputGroupTitle: string;
}

export interface DetectSettingsPlatformInput {
  readonly isNativeAndroid: boolean;
  readonly appPackageName?: string;
  readonly userAgent?: string;
  readonly hasHarmonyOtaBridge?: boolean;
  readonly hasHarmonySystemBarsBridge?: boolean;
}

export function detectSettingsPlatform(input: DetectSettingsPlatformInput): SettingsPlatformKind {
  const ua = input.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const win = typeof window !== 'undefined'
    ? (window as Window & { ZTermHarmonyOta?: unknown; ZTermHarmonySystemBars?: unknown })
    : undefined;
  const hasOta = input.hasHarmonyOtaBridge ?? Boolean(win?.ZTermHarmonyOta);
  const hasBars = input.hasHarmonySystemBarsBridge ?? Boolean(win?.ZTermHarmonySystemBars);
  const isHarmony = hasOta
    || hasBars
    || /OpenHarmony|HarmonyOS/i.test(ua)
    || input.appPackageName === 'com.zterm.mobile';
  return isHarmony ? 'harmony' : input.isNativeAndroid ? 'android-native' : 'web';
}

export function decideSettingsPlatformCapabilities(
  platform: SettingsPlatformKind,
): SettingsPlatformCapabilities {
  const row = decideWorkspaceExact(SETTINGS_PLATFORM_CAPABILITIES_TABLE, { platform });
  return {
    platform: row.platform,
    showAndroidHost: row.showAndroidHost,
    showAndroidPermissionChecklist: row.showAndroidPermissionChecklist,
    showVoicePttKey: row.showVoicePttKey,
    inputCategoryLabel: row.inputCategoryLabel,
    inputGroupTitle: row.inputGroupTitle,
  };
}

export { SETTINGS_DIAG_UPLOAD_TARGET_TABLE, SETTINGS_UPDATE_MANIFEST_SYNC_TABLE, SETTINGS_LIVE_PREVIEW_RECONCILE_TABLE, SETTINGS_SAVE_COMMIT_TABLE, SETTINGS_PLATFORM_CAPABILITIES_TABLE };
