import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Tmux Picker Refresh Admission (@table:decisions + CompositeChip)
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

// @table:decisions module=tmux_session_picker_chips object=TmuxPickerRefreshAdmission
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

export const TMUX_PICKER_REFRESH_ADMISSION_CHIPS: CompositeChip<
  undefined,
  TmuxPickerRefreshAdmissionInput,
  TmuxPickerRefreshAdmissionOutput
> = bindTypedChips(
  'tmux_picker.refresh_admission.chips',
  'tmux_picker_refresh_request',
  'tmux_picker_refresh_admission',
  [
    chip<
      undefined,
      TmuxPickerRefreshAdmissionInput,
      {
        readonly hasBridgeHostOrRelay: boolean;
        readonly relayEnabled: boolean;
        readonly hasAuthOrRelay: boolean;
      }
    >(
      'normalize_tmux_picker_refresh_credentials',
      'tmux_picker_refresh_request',
      'normalized_tmux_refresh_facts',
      'Pure',
      (_ctx, input) => ({
        hasBridgeHostOrRelay:
          input.bridgeHost.trim().length > 0 || input.canUseRelayTransport,
        relayEnabled: input.relayEnabled,
        hasAuthOrRelay:
          Boolean(input.authToken?.trim()) || input.canUseRelayTransport,
      }),
    ),
    chip<
      undefined,
      {
        readonly hasBridgeHostOrRelay: boolean;
        readonly relayEnabled: boolean;
        readonly hasAuthOrRelay: boolean;
      },
      TmuxPickerRefreshAdmissionOutput
    >(
      'decide_tmux_picker_refresh_admission',
      'normalized_tmux_refresh_facts',
      'tmux_picker_refresh_admission',
      'Pure',
      (_ctx, facts) => {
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
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Tmux Picker Create Session Policy (@table:decisions + CompositeChip)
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

// @table:decisions module=tmux_session_picker_chips object=TmuxPickerCreateSessionPolicy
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

export const TMUX_PICKER_CREATE_ADMISSION_CHIPS: CompositeChip<
  undefined,
  TmuxPickerCreateSessionInput,
  TmuxPickerCreateSessionOutput
> = bindTypedChips(
  'tmux_picker.create_admission.chips',
  'tmux_picker_create_request',
  'tmux_picker_create_plan',
  [
    chip<
      undefined,
      TmuxPickerCreateSessionInput,
      {
        readonly hasTargetRoute: boolean;
        readonly sessionName: string;
        readonly hasSessionName: boolean;
        readonly isHerdrBackend: boolean;
      }
    >(
      'normalize_tmux_create_session_request',
      'tmux_picker_create_request',
      'normalized_tmux_create_facts',
      'Pure',
      (_ctx, input) => {
        const sessionName = input.rawSessionName.trim();
        return {
          hasTargetRoute:
            input.bridgeHost.trim().length > 0 || input.canUseRelayTransport,
          sessionName,
          hasSessionName: sessionName.length > 0,
          isHerdrBackend: input.backend === 'herdr',
        };
      },
    ),
    chip<
      undefined,
      {
        readonly hasTargetRoute: boolean;
        readonly sessionName: string;
        readonly hasSessionName: boolean;
        readonly isHerdrBackend: boolean;
      },
      TmuxPickerCreateSessionOutput
    >(
      'decide_tmux_create_session_plan',
      'normalized_tmux_create_facts',
      'tmux_picker_create_plan',
      'Pure',
      (_ctx, facts) => {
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
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Tmux Picker Rename Submit Route (@table:decisions + CompositeChip)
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

// @table:decisions module=tmux_session_picker_chips object=TmuxPickerRenameSubmitRoute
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

export const TMUX_PICKER_RENAME_ROUTE_CHIPS: CompositeChip<
  undefined,
  TmuxPickerRenameSubmitInput,
  TmuxPickerRenameSubmitOutput
> = bindTypedChips(
  'tmux_picker.rename_route.chips',
  'tmux_picker_rename_submission',
  'tmux_picker_rename_route_plan',
  [
    chip<
      undefined,
      TmuxPickerRenameSubmitInput,
      {
        readonly normalizedName: string;
        readonly hasValidRenameInput: boolean;
        readonly isOpenTabKind: boolean;
        readonly nameChanged: boolean;
      }
    >(
      'inspect_tmux_rename_target_and_delta',
      'tmux_picker_rename_submission',
      'normalized_tmux_rename_facts',
      'Pure',
      (_ctx, input) => {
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
      },
    ),
    chip<
      undefined,
      {
        readonly normalizedName: string;
        readonly hasValidRenameInput: boolean;
        readonly isOpenTabKind: boolean;
        readonly nameChanged: boolean;
      },
      TmuxPickerRenameSubmitOutput
    >(
      'decide_tmux_rename_submit_route',
      'normalized_tmux_rename_facts',
      'tmux_picker_rename_route_plan',
      'Pure',
      (_ctx, facts) => ({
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
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Tmux Picker Unified Row View Projection (@table:decisions + CompositeChip)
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

// @table:decisions module=tmux_session_picker_chips object=TmuxPickerRowViewProjection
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

export const TMUX_PICKER_ROW_PROJECTION_CHIPS: CompositeChip<
  undefined,
  TmuxPickerRowProjectionInput,
  TmuxPickerRowProjectionOutput
> = bindTypedChips(
  'tmux_picker.row_projection.chips',
  'tmux_picker_row_facts',
  'tmux_picker_row_projection',
  [
    chip<
      undefined,
      TmuxPickerRowProjectionInput,
      TmuxPickerRowProjectionInput
    >(
      'normalize_tmux_picker_row_facts',
      'tmux_picker_row_facts',
      'normalized_tmux_row_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<
      undefined,
      TmuxPickerRowProjectionInput,
      TmuxPickerRowProjectionOutput
    >(
      'decide_tmux_picker_row_projection',
      'normalized_tmux_row_facts',
      'tmux_picker_row_projection',
      'Pure',
      (_ctx, facts) => {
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
      },
    ),
  ],
);
