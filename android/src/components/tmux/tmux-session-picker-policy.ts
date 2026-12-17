import {
  decideRow,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Tmux Picker Refresh Admission (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type TmuxPickerRefreshAdmissionAction =
  | 'reject-missing-host-relay-hint'
  | 'reject-missing-host-direct-hint'
  | 'reject-missing-auth-token'
  | 'execute-remote-discovery';

type TmuxPickerRefreshAdmissionRow = {
  readonly hasBridgeHostOrRelay: boolean;
  readonly relayEnabled: boolean | undefined;
  readonly hasAuthOrRelay: boolean | undefined;
  readonly action: TmuxPickerRefreshAdmissionAction;
  readonly errorMessage: string | null;
};

// @table:decisions module=tmux_session_picker_policy object=TmuxPickerRefreshAdmission
export const TMUX_PICKER_REFRESH_ADMISSION_TABLE: readonly TmuxPickerRefreshAdmissionRow[] = [
  {
    hasBridgeHostOrRelay: false,
    relayEnabled: true,
    hasAuthOrRelay: undefined,
    action: 'reject-missing-host-relay-hint',
    errorMessage: '先输入 Tailscale IP / bridge host，或选择带 relay-rtc 的在线 daemon。',
  },
  {
    hasBridgeHostOrRelay: false,
    relayEnabled: false,
    hasAuthOrRelay: undefined,
    action: 'reject-missing-host-direct-hint',
    errorMessage: '先输入 Tailscale IP / bridge host，再点击 Connect。',
  },
  {
    hasBridgeHostOrRelay: true,
    relayEnabled: undefined,
    hasAuthOrRelay: false,
    action: 'reject-missing-auth-token',
    errorMessage: '先填写 bridge auth token，再点击 Connect。',
  },
  {
    hasBridgeHostOrRelay: true,
    relayEnabled: undefined,
    hasAuthOrRelay: true,
    action: 'execute-remote-discovery',
    errorMessage: null,
  },
];

export interface TmuxPickerRefreshAdmissionInput {
  readonly bridgeHost: string;
  readonly authToken?: string;
  readonly relayEnabled: boolean;
  readonly canUseRelayTransport: boolean;
}

export interface TmuxPickerRefreshAdmissionOutput {
  readonly action: TmuxPickerRefreshAdmissionAction;
  readonly errorMessage: string | null;
  readonly allowed: boolean;
}

export function decideTmuxPickerRefreshAdmission(
  input: TmuxPickerRefreshAdmissionInput,
): TmuxPickerRefreshAdmissionOutput {
  const stage0: {
        readonly hasBridgeHostOrRelay: boolean;
        readonly relayEnabled: boolean;
        readonly hasAuthOrRelay: boolean;
      } = ((input: TmuxPickerRefreshAdmissionInput): {
        readonly hasBridgeHostOrRelay: boolean;
        readonly relayEnabled: boolean;
        readonly hasAuthOrRelay: boolean;
      } => ({
        hasBridgeHostOrRelay:
          input.bridgeHost.trim().length > 0 || input.canUseRelayTransport,
        relayEnabled: input.relayEnabled,
        hasAuthOrRelay:
          Boolean(input.authToken?.trim()) || input.canUseRelayTransport,
      }))(input);
  return ((facts: {
        readonly hasBridgeHostOrRelay: boolean;
        readonly relayEnabled: boolean;
        readonly hasAuthOrRelay: boolean;
      }): TmuxPickerRefreshAdmissionOutput => {
        const row = decideRow(
          TMUX_PICKER_REFRESH_ADMISSION_TABLE,
          (candidate) =>
            candidate.hasBridgeHostOrRelay === facts.hasBridgeHostOrRelay
            && (
              candidate.relayEnabled === undefined
              || candidate.relayEnabled === facts.relayEnabled
            )
            && (
              candidate.hasAuthOrRelay === undefined
              || candidate.hasAuthOrRelay === facts.hasAuthOrRelay
            ),
        );
        return {
          action: row.action,
          errorMessage: row.errorMessage,
          allowed: row.action === 'execute-remote-discovery',
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 2. Tmux Picker Create Session Policy (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type TmuxPickerCreateSessionAction =
  | 'reject-missing-target'
  | 'reject-empty-session-name'
  | 'create-and-open-herdr'
  | 'create-and-refresh-tmux';

type TmuxPickerCreateSessionRow = {
  readonly hasTargetRoute: boolean;
  readonly hasSessionName: boolean | undefined;
  readonly isHerdrBackend: boolean | undefined;
  readonly action: TmuxPickerCreateSessionAction;
  readonly errorMessage: string | null;
};

// @table:decisions module=tmux_session_picker_policy object=TmuxPickerCreateSessionPolicy
export const TMUX_PICKER_CREATE_SESSION_TABLE: readonly TmuxPickerCreateSessionRow[] = [
  {
    hasTargetRoute: false,
    hasSessionName: undefined,
    isHerdrBackend: undefined,
    action: 'reject-missing-target',
    errorMessage: '先输入 Tailscale IP 或选择服务器',
  },
  {
    hasTargetRoute: true,
    hasSessionName: false,
    isHerdrBackend: undefined,
    action: 'reject-empty-session-name',
    errorMessage: '请输入新的 session 名称',
  },
  {
    hasTargetRoute: true,
    hasSessionName: true,
    isHerdrBackend: true,
    action: 'create-and-open-herdr',
    errorMessage: null,
  },
  {
    hasTargetRoute: true,
    hasSessionName: true,
    isHerdrBackend: false,
    action: 'create-and-refresh-tmux',
    errorMessage: null,
  },
];

export interface TmuxPickerCreateSessionInput {
  readonly bridgeHost: string;
  readonly canUseRelayTransport: boolean;
  readonly rawSessionName: string;
  readonly backend: 'tmux' | 'herdr';
}

export interface TmuxPickerCreateSessionOutput {
  readonly action: TmuxPickerCreateSessionAction;
  readonly sessionName: string;
  readonly errorMessage: string | null;
}

export function decideTmuxPickerCreateAdmission(
  input: TmuxPickerCreateSessionInput,
): TmuxPickerCreateSessionOutput {
  const stage0: {
        readonly hasTargetRoute: boolean;
        readonly sessionName: string;
        readonly hasSessionName: boolean;
        readonly isHerdrBackend: boolean;
      } = ((input: TmuxPickerCreateSessionInput): {
        readonly hasTargetRoute: boolean;
        readonly sessionName: string;
        readonly hasSessionName: boolean;
        readonly isHerdrBackend: boolean;
      } => {
        const sessionName = input.rawSessionName.trim();
        return {
          hasTargetRoute:
            input.bridgeHost.trim().length > 0 || input.canUseRelayTransport,
          sessionName,
          hasSessionName: sessionName.length > 0,
          isHerdrBackend: input.backend === 'herdr',
        };
      })(input);
  return ((facts: {
        readonly hasTargetRoute: boolean;
        readonly sessionName: string;
        readonly hasSessionName: boolean;
        readonly isHerdrBackend: boolean;
      }): TmuxPickerCreateSessionOutput => {
        const row = decideRow(
          TMUX_PICKER_CREATE_SESSION_TABLE,
          (candidate) =>
            candidate.hasTargetRoute === facts.hasTargetRoute
            && (
              candidate.hasSessionName === undefined
              || candidate.hasSessionName === facts.hasSessionName
            )
            && (
              candidate.isHerdrBackend === undefined
              || candidate.isHerdrBackend === facts.isHerdrBackend
            ),
        );
        return {
          action: row.action,
          sessionName: facts.sessionName,
          errorMessage: row.errorMessage,
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 3. Tmux Picker Rename Submit Route (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type TmuxPickerRenameSubmitAction =
  | 'ignore-empty-or-no-target'
  | 'dismiss-unchanged-open-tab'
  | 'commit-open-tab-rename'
  | 'ignore-unchanged-remote-session'
  | 'execute-remote-session-rename';

type TmuxPickerRenameSubmitRow = {
  readonly hasValidRenameInput: boolean;
  readonly isOpenTabKind: boolean | undefined;
  readonly nameChanged: boolean | undefined;
  readonly action: TmuxPickerRenameSubmitAction;
};

// @table:decisions module=tmux_session_picker_policy object=TmuxPickerRenameSubmitRoute
export const TMUX_PICKER_RENAME_SUBMIT_TABLE: readonly TmuxPickerRenameSubmitRow[] = [
  {
    hasValidRenameInput: false,
    isOpenTabKind: undefined,
    nameChanged: undefined,
    action: 'ignore-empty-or-no-target',
  },
  {
    hasValidRenameInput: true,
    isOpenTabKind: true,
    nameChanged: false,
    action: 'dismiss-unchanged-open-tab',
  },
  {
    hasValidRenameInput: true,
    isOpenTabKind: true,
    nameChanged: true,
    action: 'commit-open-tab-rename',
  },
  {
    hasValidRenameInput: true,
    isOpenTabKind: false,
    nameChanged: false,
    action: 'ignore-unchanged-remote-session',
  },
  {
    hasValidRenameInput: true,
    isOpenTabKind: false,
    nameChanged: true,
    action: 'execute-remote-session-rename',
  },
];

export type TmuxPickerRenameTarget =
  | { readonly kind: 'remote'; readonly sessionName: string }
  | { readonly kind: 'openTab'; readonly sessionId: string; readonly currentName: string }
  | null;

export interface TmuxPickerRenameSubmitInput {
  readonly target: TmuxPickerRenameTarget;
  readonly rawNextName: string;
}

export interface TmuxPickerRenameSubmitOutput {
  readonly action: TmuxPickerRenameSubmitAction;
  readonly normalizedName: string;
}

export function decideTmuxPickerRenameRoute(
  input: TmuxPickerRenameSubmitInput,
): TmuxPickerRenameSubmitOutput {
  const stage0: {
        readonly normalizedName: string;
        readonly hasValidRenameInput: boolean;
        readonly isOpenTabKind: boolean;
        readonly nameChanged: boolean;
      } = ((input: TmuxPickerRenameSubmitInput): {
        readonly normalizedName: string;
        readonly hasValidRenameInput: boolean;
        readonly isOpenTabKind: boolean;
        readonly nameChanged: boolean;
      } => {
        const normalizedName = input.rawNextName.trim();
        const hasValidRenameInput = Boolean(input.target && normalizedName.length > 0);
        const isOpenTabKind = input.target?.kind === 'openTab';
        const previousName =
          input.target?.kind === 'openTab'
            ? input.target.currentName
            : input.target?.kind === 'remote'
              ? input.target.sessionName
              : '';
        return {
          normalizedName,
          hasValidRenameInput,
          isOpenTabKind,
          nameChanged: normalizedName !== previousName,
        };
      })(input);
  return ((facts: {
        readonly normalizedName: string;
        readonly hasValidRenameInput: boolean;
        readonly isOpenTabKind: boolean;
        readonly nameChanged: boolean;
      }): TmuxPickerRenameSubmitOutput => ({
        action: decideRow(
          TMUX_PICKER_RENAME_SUBMIT_TABLE,
          (row) =>
            row.hasValidRenameInput === facts.hasValidRenameInput
            && (
              row.isOpenTabKind === undefined
              || row.isOpenTabKind === facts.isOpenTabKind
            )
            && (
              row.nameChanged === undefined
              || row.nameChanged === facts.nameChanged
            ),
        ).action,
        normalizedName: facts.normalizedName,
      }))(stage0);
}

// ---------------------------------------------------------------------------
// 4. Tmux Picker Unified Row View Projection (@table:decisions + decideRow)
// ---------------------------------------------------------------------------

export type TmuxPickerRowClickMode =
  | 'ignore-missing-remote'
  | 'switch-and-close-open-tab'
  | 'toggle-remote-selection';

export type TmuxPickerRowPrimaryAction =
  | 'none-missing-remote'
  | 'enter-open-tab'
  | 'open-remote-session';

type TmuxPickerRowViewRow = {
  readonly remotePresent: boolean;
  readonly hasOpenTab: boolean;
  readonly clickMode: TmuxPickerRowClickMode;
  readonly primaryAction: TmuxPickerRowPrimaryAction;
  readonly showCheckbox: boolean;
};

// @table:decisions module=tmux_session_picker_policy object=TmuxPickerRowViewProjection
export const TMUX_PICKER_ROW_VIEW_TABLE: readonly TmuxPickerRowViewRow[] = [
  {
    remotePresent: false,
    hasOpenTab: true,
    clickMode: 'ignore-missing-remote',
    primaryAction: 'none-missing-remote',
    showCheckbox: false,
  },
  {
    remotePresent: false,
    hasOpenTab: false,
    clickMode: 'ignore-missing-remote',
    primaryAction: 'none-missing-remote',
    showCheckbox: false,
  },
  {
    remotePresent: true,
    hasOpenTab: true,
    clickMode: 'switch-and-close-open-tab',
    primaryAction: 'enter-open-tab',
    showCheckbox: false,
  },
  {
    remotePresent: true,
    hasOpenTab: false,
    clickMode: 'toggle-remote-selection',
    primaryAction: 'open-remote-session',
    showCheckbox: true,
  },
];

export interface TmuxPickerRowProjectionInput {
  readonly remotePresent: boolean;
  readonly hasOpenTab: boolean;
  readonly isActiveTab: boolean;
}

export interface TmuxPickerRowProjectionOutput {
  readonly missingRemote: boolean;
  readonly openStatus: string;
  readonly showCheckbox: boolean;
  readonly clickMode: TmuxPickerRowClickMode;
  readonly primaryAction: TmuxPickerRowPrimaryAction;
}

export function decideTmuxPickerRowProjection(
  facts: TmuxPickerRowProjectionInput,
): TmuxPickerRowProjectionOutput {
  const row = decideRow(
          TMUX_PICKER_ROW_VIEW_TABLE,
          (candidate) =>
            candidate.remotePresent === facts.remotePresent
            && candidate.hasOpenTab === facts.hasOpenTab,
        );
        const openStatus = facts.hasOpenTab
          ? facts.remotePresent
            ? `Open tab${facts.isActiveTab ? ' · Active' : ''}`
            : 'Open tab · not reported by daemon'
          : 'Daemon session';
        return {
          missingRemote: !facts.remotePresent,
          openStatus,
          showCheckbox: row.showCheckbox,
          clickMode: row.clickMode,
          primaryAction: row.primaryAction,
        };
}
