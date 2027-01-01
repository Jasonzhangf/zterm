import { TMUX_PICKER_REFRESH_ADMISSION_TABLE, TMUX_PICKER_CREATE_SESSION_TABLE, TMUX_PICKER_RENAME_SUBMIT_TABLE, TMUX_PICKER_ROW_VIEW_TABLE } from './tmux-session-picker-policy.tables.generated';
// @policy-table
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

// ---------------------------------------------------------------------------
// 1. Tmux Picker Refresh Admission (op 37: tmux_picker_policy_eval)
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

function callTmuxPickerChip<TRes>(req: Record<string, unknown>): TRes {
  const raw = evalV3ChipCold<Record<string, unknown>, Record<string, unknown>>('tmux_picker_policy_eval', req);
  const { op: _op, ...rest } = raw;
  return rest as TRes;
}

export function decideTmuxPickerRefreshAdmission(
  input: TmuxPickerRefreshAdmissionInput,
): TmuxPickerRefreshAdmissionOutput {
  return callTmuxPickerChip<TmuxPickerRefreshAdmissionOutput>({
    op: 'refresh',
    bridgeHost: input.bridgeHost,
    authToken: input.authToken ?? null,
    relayEnabled: input.relayEnabled,
    canUseRelayTransport: input.canUseRelayTransport,
  });
}

// ---------------------------------------------------------------------------
// 2. Tmux Picker Create Session Policy (op 37: tmux_picker_policy_eval)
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
  return callTmuxPickerChip<TmuxPickerCreateSessionOutput>({
    op: 'create',
    bridgeHost: input.bridgeHost,
    canUseRelayTransport: input.canUseRelayTransport,
    rawName: input.rawSessionName,
    isHerdrBackend: input.backend === 'herdr',
  });
}

// ---------------------------------------------------------------------------
// 3. Tmux Picker Rename Submit Route (op 37: tmux_picker_policy_eval)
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

const RENAME_PREVIOUS_NAME_READERS: Readonly<Record<string, { (target: NonNullable<TmuxPickerRenameTarget>): string }>> = {
  openTab: function readOpenTabName(target) {
    return (target as { readonly kind: 'openTab'; readonly currentName: string }).currentName;
  },
  remote: function readRemoteName(target) {
    return (target as { readonly kind: 'remote'; readonly sessionName: string }).sessionName;
  },
};

function readRenamePreviousName(target: TmuxPickerRenameTarget): string {
  const emptyName = function emptyName(): string { return ''; };
  const reader = target && RENAME_PREVIOUS_NAME_READERS[target.kind];
  return (reader ?? emptyName)(target as NonNullable<TmuxPickerRenameTarget>);
}

export function decideTmuxPickerRenameRoute(
  input: TmuxPickerRenameSubmitInput,
): TmuxPickerRenameSubmitOutput {
  return callTmuxPickerChip<TmuxPickerRenameSubmitOutput>({
    op: 'rename',
    hasTarget: Boolean(input.target),
    isOpenTabKind: input.target?.kind === 'openTab',
    previousName: readRenamePreviousName(input.target),
    rawName: input.rawNextName,
  });
}

// ---------------------------------------------------------------------------
// 4. Tmux Picker Unified Row View Projection (op 37: tmux_picker_policy_eval)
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
  return callTmuxPickerChip<TmuxPickerRowProjectionOutput>({
    op: 'row-view',
    remotePresent: facts.remotePresent,
    hasOpenTab: facts.hasOpenTab,
    isActiveTab: facts.isActiveTab,
  });
}

export { TMUX_PICKER_REFRESH_ADMISSION_TABLE, TMUX_PICKER_CREATE_SESSION_TABLE, TMUX_PICKER_RENAME_SUBMIT_TABLE, TMUX_PICKER_ROW_VIEW_TABLE };
