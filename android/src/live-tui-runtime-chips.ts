import { LIVE_TUI_TOOL_ACTION_ROUTE_TABLE, LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE, LIVE_TUI_PROFILE_SAVE_TAB_TABLE, LIVE_TUI_PROFILE_RESTORE_TAB_TABLE, APP_DEEP_LINK_SESSION_ROUTE_TABLE } from './live-tui-runtime-chips.tables.generated';
// @policy-table
import { type CompositeChip } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

// 1. Live TUI Tool Action Route Policy
export type LiveTuiKnownToolKey =
  | 'file-transfer' | 'image-paste' | 'buffer-sync' | 'remote-screenshot'
  | 'schedule' | 'scroll-up' | 'scroll-down' | 'shortcut-editor' | 'quick-action-editor' | 'other';

export type LiveTuiToolExecutionRoute =
  | 'open-file-transfer' | 'trigger-image-picker' | 'resume-transport'
  | 'request-remote-screenshot' | 'open-schedule-sheet' | 'send-ansi-sequence' | 'open-shortcut-editor' | 'open-quick-action-editor' | 'noop';

export interface LiveTuiToolActionRouteRow {
  readonly toolKey: LiveTuiKnownToolKey;
  readonly route: LiveTuiToolExecutionRoute;
  readonly ansiSequence: string | null;
}

const KNOWN_TOOL_KEYS = new Set<LiveTuiKnownToolKey>([
  'file-transfer', 'image-paste', 'buffer-sync', 'remote-screenshot', 'schedule', 'scroll-up', 'scroll-down', 'shortcut-editor', 'quick-action-editor',
]);

export interface LiveTuiToolActionRouteHotInput { readonly toolId: string; }
export interface LiveTuiToolActionRouteOutput {
  readonly route: LiveTuiToolExecutionRoute;
  readonly ansiSequence: string | null;
}

// 2. Live TUI Host Source Projection Policy
export type LiveTuiHostSourceKind = 'relay' | 'bridge' | 'saved';
export interface LiveTuiHostSourceProjectionRow {
  readonly hasRelayBinding: boolean;
  readonly hasBridgeServerTag: boolean | undefined;
  readonly source: LiveTuiHostSourceKind;
}

export interface LiveTuiHostSourceProjectionHotInput {
  readonly relayHostId?: string | null;
  readonly relayDeviceId?: string | null;
  readonly hasBridgeServerTag: boolean;
}

// 3. Live TUI Workspace Profile Save Tab Admission
export type LiveTuiProfileSaveTabAction = 'reject-rex-backend' | 'reject-unsaved-host' | 'admit-save-tab';
export interface LiveTuiProfileSaveTabRow {
  readonly isRexBackend: boolean;
  readonly hostFound: boolean | undefined;
  readonly action: LiveTuiProfileSaveTabAction;
}

export interface LiveTuiProfileSaveTabHotInput {
  readonly terminalBackend?: string | null;
  readonly hostFound: boolean;
}

// 4. Live TUI Workspace Profile Restore Tab Admission
export type LiveTuiProfileRestoreTabAction =
  | 'reject-unsupported-target-type' | 'reject-missing-host' | 'reject-missing-rex-identity' | 'admit-restore-tab';

export interface LiveTuiProfileRestoreTabRow {
  readonly isRemoteTuiTarget: boolean;
  readonly hostFound: boolean | undefined;
  readonly missingRexExplicitBackend: boolean | undefined;
  readonly action: LiveTuiProfileRestoreTabAction;
}

export interface LiveTuiProfileRestoreTabHotInput {
  readonly targetType?: string | null;
  readonly hostFound: boolean;
  readonly targetBackend?: string | null;
  readonly hostTerminalBackend?: string | null;
}

// 5. App Shell Deep-Link Session Route Policy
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

function makeSwappableLiveTuiChip<TTable, TIn, TOut>(
  id: string,
  defaultTable: TTable,
  mapReq: { (input: TIn): Record<string, unknown> },
  mapRes: { (res: Record<string, unknown>): TOut },
  runCustom: { (table: TTable, input: TIn): TOut },
): CompositeChip<TTable, TIn, TOut> {
  return Object.freeze({
    id,
    inspect: function inspect() {
      return { id, execution: [{ id: 'facts' }, { id: 'plan' }] };
    },
    run: function run(table: TTable, input: TIn): TOut {
      const dispatch: Record<'true' | 'false', { (): TOut }> = {
        true: function runWasm() {
          return mapRes(evalV3ChipCold<Record<string, unknown>, Record<string, unknown>>('live_tui_runtime_policy_eval', mapReq(input)));
        },
        false: function runSwapped() {
          return runCustom(table, input);
        },
      };
      return dispatch[String(table === defaultTable) as 'true' | 'false']();
    },
  }) as unknown as CompositeChip<TTable, TIn, TOut>;
}

function normalizeToolKey(toolId: string): LiveTuiKnownToolKey {
  const trimmed = toolId.trim() as LiveTuiKnownToolKey;
  const pick: Record<'true' | 'false', LiveTuiKnownToolKey> = {
    true: trimmed,
    false: 'other',
  };
  return pick[String(KNOWN_TOOL_KEYS.has(trimmed)) as 'true' | 'false'];
}

function mapToolReq(input: LiveTuiToolActionRouteHotInput): Record<string, unknown> {
  return { op: 'tool-action-route', primary: input.toolId };
}

function mapToolRes(res: Record<string, unknown>): LiveTuiToolActionRouteOutput {
  return {
    route: res.route as LiveTuiToolExecutionRoute,
    ansiSequence: (res.ansiSequence as string | null | undefined) ?? null,
  };
}

function customTool(
  table: readonly LiveTuiToolActionRouteRow[],
  input: LiveTuiToolActionRouteHotInput,
): LiveTuiToolActionRouteOutput {
  const row = decideWorkspaceExact(table, { toolKey: normalizeToolKey(input.toolId) });
  return { route: row.route, ansiSequence: row.ansiSequence };
}

function hasRelayBinding(input: LiveTuiHostSourceProjectionHotInput): boolean {
  return Boolean(
    (typeof input.relayHostId === 'string' && input.relayHostId.trim())
    || (typeof input.relayDeviceId === 'string' && input.relayDeviceId.trim()),
  );
}

function mapHostSourceReq(input: LiveTuiHostSourceProjectionHotInput): Record<string, unknown> {
  return {
    op: 'host-source-projection',
    optA: input.relayHostId ?? null,
    optB: input.relayDeviceId ?? null,
    flagA: input.hasBridgeServerTag,
  };
}

function mapHostSourceRes(res: Record<string, unknown>): LiveTuiHostSourceKind {
  return res.source as LiveTuiHostSourceKind;
}

function customHostSource(
  table: readonly LiveTuiHostSourceProjectionRow[],
  input: LiveTuiHostSourceProjectionHotInput,
): LiveTuiHostSourceKind {
  return decideWorkspaceExact(table, {
    hasRelayBinding: hasRelayBinding(input),
    hasBridgeServerTag: input.hasBridgeServerTag,
  }).source;
}

function mapSaveReq(input: LiveTuiProfileSaveTabHotInput): Record<string, unknown> {
  return {
    op: 'profile-save-tab',
    optA: input.terminalBackend ?? null,
    flagA: input.hostFound,
  };
}

function mapSaveRes(res: Record<string, unknown>): LiveTuiProfileSaveTabAction {
  return res.action as LiveTuiProfileSaveTabAction;
}

function customSave(
  table: readonly LiveTuiProfileSaveTabRow[],
  input: LiveTuiProfileSaveTabHotInput,
): LiveTuiProfileSaveTabAction {
  return decideWorkspaceExact(table, {
    isRexBackend: input.terminalBackend === 'rex',
    hostFound: input.hostFound,
  }).action;
}

function mapRestoreReq(input: LiveTuiProfileRestoreTabHotInput): Record<string, unknown> {
  return {
    op: 'profile-restore-tab',
    optA: input.targetType ?? null,
    optB: input.targetBackend ?? null,
    tertiary: input.hostTerminalBackend ?? '',
    flagA: input.hostFound,
  };
}

function mapRestoreRes(res: Record<string, unknown>): LiveTuiProfileRestoreTabAction {
  return res.action as LiveTuiProfileRestoreTabAction;
}

function customRestore(
  table: readonly LiveTuiProfileRestoreTabRow[],
  input: LiveTuiProfileRestoreTabHotInput,
): LiveTuiProfileRestoreTabAction {
  return decideWorkspaceExact(table, {
    isRemoteTuiTarget: input.targetType === 'remote-tui',
    hostFound: input.hostFound,
    missingRexExplicitBackend: !input.targetBackend && input.hostTerminalBackend === 'rex',
  }).action;
}

function mapDeepLinkReq(input: AppDeepLinkSessionRouteHotInput): Record<string, unknown> {
  return {
    op: 'deep-link-session-route',
    primary: input.targetKey,
    secondary: input.channelId,
    tertiary: input.sessionName,
    optA: input.matchingSessionId ?? null,
    flagA: input.matchingHostFound,
  };
}

function mapDeepLinkRes(res: Record<string, unknown>): AppDeepLinkSessionRouteOutput {
  return {
    action: res.action as AppDeepLinkSessionRouteAction,
    targetKey: res.targetKey as string,
    sessionName: res.sessionName as string,
    matchingSessionId: (res.matchingSessionId as string | null | undefined) ?? null,
    warningTitle: res.warningTitle as string,
    warningMessage: (res.warningMessage as string | null | undefined) ?? null,
  };
}

function customDeepLink(
  table: readonly AppDeepLinkSessionRouteRow[],
  input: AppDeepLinkSessionRouteHotInput,
): AppDeepLinkSessionRouteOutput {
  const targetKey = input.targetKey.trim();
  const channelId = input.channelId.trim();
  const sessionName = input.sessionName.trim();
  const row = decideWorkspaceExact(table, {
    hasTargetAndSession: Boolean(targetKey && sessionName),
    hasMatchingSession: Boolean(input.matchingSessionId),
    hasMatchingHost: input.matchingHostFound,
    hasChannelId: Boolean(channelId),
  });
  const warningMessages: Partial<Record<AppDeepLinkSessionRouteAction, string>> = {
    'warn-missing-channel-session': `未找到目标 ${targetKey} 的会话 ${sessionName}。`,
    'warn-missing-target-session': `未找到目标 ${targetKey} 的会话。`,
  };
  return {
    action: row.action,
    targetKey,
    sessionName,
    matchingSessionId: input.matchingSessionId,
    warningTitle: row.warningTitle,
    warningMessage: warningMessages[row.action] ?? null,
  };
}

export const LIVE_TUI_TOOL_ACTION_ROUTE_CHIPS = makeSwappableLiveTuiChip(
  'live_tui_runtime.tool_action_route.chips',
  LIVE_TUI_TOOL_ACTION_ROUTE_TABLE,
  mapToolReq,
  mapToolRes,
  customTool,
);

export const LIVE_TUI_HOST_SOURCE_PROJECTION_CHIPS = makeSwappableLiveTuiChip(
  'live_tui_runtime.host_source_projection.chips',
  LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE,
  mapHostSourceReq,
  mapHostSourceRes,
  customHostSource,
);

export const LIVE_TUI_PROFILE_SAVE_TAB_CHIPS = makeSwappableLiveTuiChip(
  'live_tui_runtime.profile_save_tab.chips',
  LIVE_TUI_PROFILE_SAVE_TAB_TABLE,
  mapSaveReq,
  mapSaveRes,
  customSave,
);

export const LIVE_TUI_PROFILE_RESTORE_TAB_CHIPS = makeSwappableLiveTuiChip(
  'live_tui_runtime.profile_restore_tab.chips',
  LIVE_TUI_PROFILE_RESTORE_TAB_TABLE,
  mapRestoreReq,
  mapRestoreRes,
  customRestore,
);

export const APP_DEEP_LINK_SESSION_ROUTE_CHIPS = makeSwappableLiveTuiChip(
  'app_shell.deep_link_session_route.chips',
  APP_DEEP_LINK_SESSION_ROUTE_TABLE,
  mapDeepLinkReq,
  mapDeepLinkRes,
  customDeepLink,
);

export { LIVE_TUI_TOOL_ACTION_ROUTE_TABLE, LIVE_TUI_HOST_SOURCE_PROJECTION_TABLE, LIVE_TUI_PROFILE_SAVE_TAB_TABLE, LIVE_TUI_PROFILE_RESTORE_TAB_TABLE, APP_DEEP_LINK_SESSION_ROUTE_TABLE };
