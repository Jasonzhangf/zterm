import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

// 1. Live TUI Tool Action Route Policy
export type LiveTuiKnownToolKey =
  | 'file-transfer' | 'image-paste' | 'buffer-sync' | 'remote-screenshot'
  | 'schedule' | 'scroll-up' | 'scroll-down' | 'other';

export type LiveTuiToolExecutionRoute =
  | 'open-file-transfer' | 'trigger-image-picker' | 'resume-transport'
  | 'request-remote-screenshot' | 'open-schedule-sheet' | 'send-ansi-sequence' | 'noop';

export interface LiveTuiToolActionRouteRow {
  readonly toolKey: LiveTuiKnownToolKey;
  readonly route: LiveTuiToolExecutionRoute;
  readonly ansiSequence: string | null;
}

// @table:decisions module=live_tui_runtime_chips object=LiveTuiToolActionRoutePolicy
export const LIVE_TUI_TOOL_ACTION_ROUTE_TABLE: readonly LiveTuiToolActionRouteRow[] = Object.freeze([
  { toolKey: 'file-transfer', route: 'open-file-transfer', ansiSequence: null },
  { toolKey: 'image-paste', route: 'trigger-image-picker', ansiSequence: null },
  { toolKey: 'buffer-sync', route: 'resume-transport', ansiSequence: null },
  { toolKey: 'remote-screenshot', route: 'request-remote-screenshot', ansiSequence: null },
  { toolKey: 'schedule', route: 'open-schedule-sheet', ansiSequence: null },
  { toolKey: 'scroll-up', route: 'send-ansi-sequence', ansiSequence: '\x1b[5~' },
  { toolKey: 'scroll-down', route: 'send-ansi-sequence', ansiSequence: '\x1b[6~' },
  { toolKey: 'other', route: 'noop', ansiSequence: null },
]);

const KNOWN_TOOL_KEYS = new Set<LiveTuiKnownToolKey>([
  'file-transfer', 'image-paste', 'buffer-sync', 'remote-screenshot', 'schedule', 'scroll-up', 'scroll-down',
]);

export interface LiveTuiToolActionRouteHotInput { readonly toolId: string; }
export interface LiveTuiToolActionRouteOutput {
  readonly route: LiveTuiToolExecutionRoute;
  readonly ansiSequence: string | null;
}

export const LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS: CompositeChip<
  readonly LiveTuiToolActionRouteRow[],
  LiveTuiToolActionRouteHotInput,
  LiveTuiToolActionRouteOutput
> = bindTypedChips('live_tui_runtime.tool_action_route.chips', 'live_tui_tool_action_facts', 'live_tui_tool_action_plan', [
  chip<readonly LiveTuiToolActionRouteRow[], LiveTuiToolActionRouteHotInput, { readonly toolKey: LiveTuiKnownToolKey }>(
    'normalize_live_tui_tool_key', 'live_tui_tool_action_facts', 'normalized_live_tui_tool_key', 'Pure',
    (_table, input) => {
      const trimmed = input.toolId.trim() as LiveTuiKnownToolKey;
      return { toolKey: KNOWN_TOOL_KEYS.has(trimmed) ? trimmed : 'other' };
    },
  ),
  chip<readonly LiveTuiToolActionRouteRow[], { readonly toolKey: LiveTuiKnownToolKey }, LiveTuiToolActionRouteOutput>(
    'decide_live_tui_tool_action_plan', 'normalized_live_tui_tool_key', 'live_tui_tool_action_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) => c.toolKey === facts.toolKey);
      return { route: row.route, ansiSequence: row.ansiSequence };
    },
  ),
]);

// 2. Live TUI Host Source Projection Policy
export type LiveTuiHostSourceKind = 'relay' | 'bridge' | 'saved';
export interface LiveTuiHostSourceProjectionRow {
  readonly hasRelayBinding: boolean;
  readonly hasBridgeServerTag: boolean | undefined;
  readonly source: LiveTuiHostSourceKind;
}

// @table:decisions module=live_tui_runtime_chips object=LiveTuiHostSourceProjectionPolicy
export const LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE: readonly LiveTuiHostSourceProjectionRow[] = Object.freeze([
  { hasRelayBinding: true, hasBridgeServerTag: undefined, source: 'relay' },
  { hasRelayBinding: false, hasBridgeServerTag: true, source: 'bridge' },
  { hasRelayBinding: false, hasBridgeServerTag: false, source: 'saved' },
]);

export interface LiveTuiHostSourceProjectionHotInput {
  readonly relayHostId?: string | null;
  readonly relayDeviceId?: string | null;
  readonly hasBridgeServerTag: boolean;
}

export const LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS: CompositeChip<
  readonly LiveTuiHostSourceProjectionRow[],
  LiveTuiHostSourceProjectionHotInput,
  LiveTuiHostSourceKind
> = bindTypedChips('live_tui_runtime.host_source_projection.chips', 'live_tui_host_source_facts', 'live_tui_host_source_kind', [
  chip<readonly LiveTuiHostSourceProjectionRow[], LiveTuiHostSourceProjectionHotInput, { readonly hasRelayBinding: boolean; readonly hasBridgeServerTag: boolean }>(
    'classify_live_tui_host_source_facts', 'live_tui_host_source_facts', 'classified_live_tui_host_source_facts', 'Pure',
    (_table, input) => ({
      hasRelayBinding: Boolean((typeof input.relayHostId === 'string' && input.relayHostId.trim()) || (typeof input.relayDeviceId === 'string' && input.relayDeviceId.trim())),
      hasBridgeServerTag: input.hasBridgeServerTag,
    }),
  ),
  chip<readonly LiveTuiHostSourceProjectionRow[], { readonly hasRelayBinding: boolean; readonly hasBridgeServerTag: boolean }, LiveTuiHostSourceKind>(
    'decide_live_tui_host_source_kind', 'classified_live_tui_host_source_facts', 'live_tui_host_source_kind', 'Pure',
    (table, facts) => decideRow(table, (c) => c.hasRelayBinding === facts.hasRelayBinding && (c.hasBridgeServerTag === undefined || c.hasBridgeServerTag === facts.hasBridgeServerTag)).source,
  ),
]);

// 3. Live TUI Workspace Profile Save Tab Admission
export type LiveTuiProfileSaveTabAction = 'reject-rex-backend' | 'reject-unsaved-host' | 'admit-save-tab';
export interface LiveTuiProfileSaveTabRow {
  readonly isRexBackend: boolean;
  readonly hostFound: boolean | undefined;
  readonly action: LiveTuiProfileSaveTabAction;
}

// @table:decisions module=live_tui_runtime_chips object=LiveTuiProfileSaveTabAdmission
export const LIVE_TUI_PROFILE_SAVE_TAB_TABLE: readonly LiveTuiProfileSaveTabRow[] = Object.freeze([
  { isRexBackend: true, hostFound: undefined, action: 'reject-rex-backend' },
  { isRexBackend: false, hostFound: false, action: 'reject-unsaved-host' },
  { isRexBackend: false, hostFound: true, action: 'admit-save-tab' },
]);

export interface LiveTuiProfileSaveTabHotInput {
  readonly terminalBackend?: string | null;
  readonly hostFound: boolean;
}

export const LIVE_TUI_PROFILE_SAVE_TAB_CHIPS: CompositeChip<
  readonly LiveTuiProfileSaveTabRow[],
  LiveTuiProfileSaveTabHotInput,
  LiveTuiProfileSaveTabAction
> = bindTypedChips('live_tui_runtime.profile_save_tab.chips', 'live_tui_profile_save_tab_facts', 'live_tui_profile_save_tab_action', [
  chip<readonly LiveTuiProfileSaveTabRow[], LiveTuiProfileSaveTabHotInput, { readonly isRexBackend: boolean; readonly hostFound: boolean }>(
    'classify_live_tui_profile_save_tab_facts', 'live_tui_profile_save_tab_facts', 'classified_live_tui_profile_save_tab_facts', 'Pure',
    (_table, input) => ({ isRexBackend: input.terminalBackend === 'rex', hostFound: input.hostFound }),
  ),
  chip<readonly LiveTuiProfileSaveTabRow[], { readonly isRexBackend: boolean; readonly hostFound: boolean }, LiveTuiProfileSaveTabAction>(
    'decide_live_tui_profile_save_tab_action', 'classified_live_tui_profile_save_tab_facts', 'live_tui_profile_save_tab_action', 'Pure',
    (table, facts) => decideRow(table, (c) => c.isRexBackend === facts.isRexBackend && (c.hostFound === undefined || c.hostFound === facts.hostFound)).action,
  ),
]);

// 4. Live TUI Workspace Profile Restore Tab Admission
export type LiveTuiProfileRestoreTabAction =
  | 'reject-unsupported-target-type' | 'reject-missing-host' | 'reject-missing-rex-identity' | 'admit-restore-tab';

export interface LiveTuiProfileRestoreTabRow {
  readonly isRemoteTuiTarget: boolean;
  readonly hostFound: boolean | undefined;
  readonly missingRexExplicitBackend: boolean | undefined;
  readonly action: LiveTuiProfileRestoreTabAction;
}

// @table:decisions module=live_tui_runtime_chips object=LiveTuiProfileRestoreTabAdmission
export const LIVE_TUI_PROFILE_RESTORE_TAB_TABLE: readonly LiveTuiProfileRestoreTabRow[] = Object.freeze([
  { isRemoteTuiTarget: false, hostFound: undefined, missingRexExplicitBackend: undefined, action: 'reject-unsupported-target-type' },
  { isRemoteTuiTarget: true, hostFound: false, missingRexExplicitBackend: undefined, action: 'reject-missing-host' },
  { isRemoteTuiTarget: true, hostFound: true, missingRexExplicitBackend: true, action: 'reject-missing-rex-identity' },
  { isRemoteTuiTarget: true, hostFound: true, missingRexExplicitBackend: false, action: 'admit-restore-tab' },
]);

export interface LiveTuiProfileRestoreTabHotInput {
  readonly targetType?: string | null;
  readonly hostFound: boolean;
  readonly targetBackend?: string | null;
  readonly hostTerminalBackend?: string | null;
}

export const LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS: CompositeChip<
  readonly LiveTuiProfileRestoreTabRow[],
  LiveTuiProfileRestoreTabHotInput,
  LiveTuiProfileRestoreTabAction
> = bindTypedChips('live_tui_runtime.profile_restore_tab.chips', 'live_tui_profile_restore_tab_facts', 'live_tui_profile_restore_tab_action', [
  chip<readonly LiveTuiProfileRestoreTabRow[], LiveTuiProfileRestoreTabHotInput, { readonly isRemoteTuiTarget: boolean; readonly hostFound: boolean; readonly missingRexExplicitBackend: boolean }>(
    'classify_live_tui_profile_restore_tab_facts', 'live_tui_profile_restore_tab_facts', 'classified_live_tui_profile_restore_tab_facts', 'Pure',
    (_table, input) => ({
      isRemoteTuiTarget: input.targetType === 'remote-tui',
      hostFound: input.hostFound,
      missingRexExplicitBackend: !input.targetBackend && input.hostTerminalBackend === 'rex',
    }),
  ),
  chip<readonly LiveTuiProfileRestoreTabRow[], { readonly isRemoteTuiTarget: boolean; readonly hostFound: boolean; readonly missingRexExplicitBackend: boolean }, LiveTuiProfileRestoreTabAction>(
    'decide_live_tui_profile_restore_tab_action', 'classified_live_tui_profile_restore_tab_facts', 'live_tui_profile_restore_tab_action', 'Pure',
    (table, facts) => decideRow(table, (c) => c.isRemoteTuiTarget === facts.isRemoteTuiTarget && (c.hostFound === undefined || c.hostFound === facts.hostFound) && (c.missingRexExplicitBackend === undefined || c.missingRexExplicitBackend === facts.missingRexExplicitBackend)).action,
  ),
]);

// 5. App Shell Deep-Link Session Route Policy (4-Slot CompositeChip for App.tsx)
export type AppDeepLinkSessionRouteAction =
  | 'ignore-empty' | 'switch-existing-session' | 'open-host-tmux-session'
  | 'warn-missing-channel-session' | 'warn-missing-target-session';

export interface AppDeepLinkSessionRouteRow {
  readonly hasTargetAndSession: boolean;
  readonly hasMatchingSession: boolean | undefined;
  readonly hasMatchingHost: boolean | undefined;
  readonly hasChannelId: boolean | undefined;
  readonly action: AppDeepLinkSessionRouteAction;
  readonly warningTitle: string;
}

// @table:decisions module=live_tui_runtime_chips object=AppDeepLinkSessionRoutePolicy
export const APP_DEEP_LINK_SESSION_ROUTE_TABLE: readonly AppDeepLinkSessionRouteRow[] = Object.freeze([
  { hasTargetAndSession: false, hasMatchingSession: undefined, hasMatchingHost: undefined, hasChannelId: undefined, action: 'ignore-empty', warningTitle: '' },
  { hasTargetAndSession: true, hasMatchingSession: true, hasMatchingHost: undefined, hasChannelId: undefined, action: 'switch-existing-session', warningTitle: '' },
  { hasTargetAndSession: true, hasMatchingSession: false, hasMatchingHost: true, hasChannelId: undefined, action: 'open-host-tmux-session', warningTitle: '' },
  { hasTargetAndSession: true, hasMatchingSession: false, hasMatchingHost: false, hasChannelId: true, action: 'warn-missing-channel-session', warningTitle: '会话不可用' },
  { hasTargetAndSession: true, hasMatchingSession: false, hasMatchingHost: false, hasChannelId: false, action: 'warn-missing-target-session', warningTitle: '会话不可用' },
]);

export interface AppDeepLinkSessionRouteHotInput {
  readonly targetKey: string;
  readonly channelId: string;
  readonly sessionName: string;
  readonly matchingSessionId: string | null;
  readonly matchingHostFound: boolean;
}

export interface AppDeepLinkSessionRouteOutput {
  readonly action: AppDeepLinkSessionRouteAction;
  readonly targetKey: string;
  readonly sessionName: string;
  readonly matchingSessionId: string | null;
  readonly warningTitle: string;
  readonly warningMessage: string | null;
}

interface NormalizedAppDeepLinkFacts {
  readonly targetKey: string;
  readonly channelId: string;
  readonly sessionName: string;
  readonly matchingSessionId: string | null;
  readonly hasTargetAndSession: boolean;
  readonly hasMatchingSession: boolean;
  readonly hasMatchingHost: boolean;
  readonly hasChannelId: boolean;
}

export const APP_DEEP_LINK_SESSION_ROUTE_CHIPS: CompositeChip<
  readonly AppDeepLinkSessionRouteRow[],
  AppDeepLinkSessionRouteHotInput,
  AppDeepLinkSessionRouteOutput
> = bindTypedChips('app_shell.deep_link_session_route.chips', 'app_deep_link_facts', 'app_deep_link_plan', [
  chip<readonly AppDeepLinkSessionRouteRow[], AppDeepLinkSessionRouteHotInput, NormalizedAppDeepLinkFacts>(
    'normalize_app_deep_link_facts', 'app_deep_link_facts', 'normalized_app_deep_link_facts', 'Pure',
    (_table, input) => {
      const targetKey = input.targetKey.trim();
      const channelId = input.channelId.trim();
      const sessionName = input.sessionName.trim();
      return {
        targetKey,
        channelId,
        sessionName,
        matchingSessionId: input.matchingSessionId,
        hasTargetAndSession: Boolean(targetKey && sessionName),
        hasMatchingSession: Boolean(input.matchingSessionId),
        hasMatchingHost: input.matchingHostFound,
        hasChannelId: Boolean(channelId),
      };
    },
  ),
  chip<readonly AppDeepLinkSessionRouteRow[], NormalizedAppDeepLinkFacts, AppDeepLinkSessionRouteOutput>(
    'decide_app_deep_link_route', 'normalized_app_deep_link_facts', 'app_deep_link_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(
        table,
        (c) =>
          c.hasTargetAndSession === facts.hasTargetAndSession
          && (c.hasMatchingSession === undefined || c.hasMatchingSession === facts.hasMatchingSession)
          && (c.hasMatchingHost === undefined || c.hasMatchingHost === facts.hasMatchingHost)
          && (c.hasChannelId === undefined || c.hasChannelId === facts.hasChannelId),
      );
      const warningMessage =
        row.action === 'warn-missing-channel-session'
          ? `未找到目标 ${facts.targetKey} 的会话 ${facts.sessionName}。`
          : row.action === 'warn-missing-target-session'
            ? `未找到目标 ${facts.targetKey} 的会话。`
            : null;
      return {
        action: row.action,
        targetKey: facts.targetKey,
        sessionName: facts.sessionName,
        matchingSessionId: facts.matchingSessionId,
        warningTitle: row.warningTitle,
        warningMessage,
      };
    },
  ),
]);
