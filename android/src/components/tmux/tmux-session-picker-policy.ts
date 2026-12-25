import { TMUX_PICKER_REFRESH_ADMISSION_TABLE, TMUX_PICKER_CREATE_SESSION_TABLE, TMUX_PICKER_RENAME_SUBMIT_TABLE, TMUX_PICKER_ROW_VIEW_TABLE } from './tmux-session-picker-policy.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

// ---------------------------------------------------------------------------
// 1. Tmux Picker Refresh Admission (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type TmuxPickerRefreshAdmissionAction =
  | 'reject-missing-host-relay-hint'
  | 'reject-missing-host-direct-hint'
  | 'reject-missing-auth-token'
  | 'execute-remote-discovery';

export type TmuxPickerRefreshAdmissionRow = {
  readonly hasBridgeHostOrRelay: boolean;
  readonly relayEnabled: boolean | undefined;
  readonly hasAuthOrRelay: boolean | undefined;
  readonly action: TmuxPickerRefreshAdmissionAction;
  readonly errorMessage: string | null;
};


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
        const row = decideWorkspaceExact(TMUX_PICKER_REFRESH_ADMISSION_TABLE, {
          hasBridgeHostOrRelay: facts.hasBridgeHostOrRelay,
          relayEnabled: facts.relayEnabled,
          hasAuthOrRelay: facts.hasAuthOrRelay,
        });
        return {
          action: row.action,
          errorMessage: row.errorMessage,
          allowed: row.action === 'execute-remote-discovery',
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 2. Tmux Picker Create Session Policy (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type TmuxPickerCreateSessionAction =
  | 'reject-missing-target'
  | 'reject-empty-session-name'
  | 'create-and-open-herdr'
  | 'create-and-refresh-tmux';

export type TmuxPickerCreateSessionRow = {
  readonly hasTargetRoute: boolean;
  readonly hasSessionName: boolean | undefined;
  readonly isHerdrBackend: boolean | undefined;
  readonly action: TmuxPickerCreateSessionAction;
  readonly errorMessage: string | null;
};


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
        const row = decideWorkspaceExact(TMUX_PICKER_CREATE_SESSION_TABLE, {
          hasTargetRoute: facts.hasTargetRoute,
          hasSessionName: facts.hasSessionName,
          isHerdrBackend: facts.isHerdrBackend,
        });
        return {
          action: row.action,
          sessionName: facts.sessionName,
          errorMessage: row.errorMessage,
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 3. Tmux Picker Rename Submit Route (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type TmuxPickerRenameSubmitAction =
  | 'ignore-empty-or-no-target'
  | 'dismiss-unchanged-open-tab'
  | 'commit-open-tab-rename'
  | 'ignore-unchanged-remote-session'
  | 'execute-remote-session-rename';

export type TmuxPickerRenameSubmitRow = {
  readonly hasValidRenameInput: boolean;
  readonly isOpenTabKind: boolean | undefined;
  readonly nameChanged: boolean | undefined;
  readonly action: TmuxPickerRenameSubmitAction;
};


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
        action: decideWorkspaceExact(TMUX_PICKER_RENAME_SUBMIT_TABLE, {
          hasValidRenameInput: facts.hasValidRenameInput,
          isOpenTabKind: facts.isOpenTabKind,
          nameChanged: facts.nameChanged,
        }).action,
        normalizedName: facts.normalizedName,
      }))(stage0);
}

// ---------------------------------------------------------------------------
// 4. Tmux Picker Unified Row View Projection (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

export type TmuxPickerRowClickMode =
  | 'ignore-missing-remote'
  | 'switch-and-close-open-tab'
  | 'toggle-remote-selection';

export type TmuxPickerRowPrimaryAction =
  | 'none-missing-remote'
  | 'enter-open-tab'
  | 'open-remote-session';

export type TmuxPickerRowViewRow = {
  readonly remotePresent: boolean;
  readonly hasOpenTab: boolean;
  readonly clickMode: TmuxPickerRowClickMode;
  readonly primaryAction: TmuxPickerRowPrimaryAction;
  readonly showCheckbox: boolean;
};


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
  const row = decideWorkspaceExact(TMUX_PICKER_ROW_VIEW_TABLE, {
    remotePresent: facts.remotePresent,
    hasOpenTab: facts.hasOpenTab,
  });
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

export { TMUX_PICKER_REFRESH_ADMISSION_TABLE, TMUX_PICKER_CREATE_SESSION_TABLE, TMUX_PICKER_RENAME_SUBMIT_TABLE, TMUX_PICKER_ROW_VIEW_TABLE };
