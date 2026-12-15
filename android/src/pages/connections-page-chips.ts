import {
  bindTypedChips,
  chip,
  decideRow,
  isDesktopDisplayTarget,
  projectHostStreamCatalog,
  readRememberedStreamTarget,
  resolveStreamTargetSelectionDecision,
  sessionSemanticOwnersMatch,
  type CompositeChip,
} from '@zterm/shared';
import type { Host, RemoteWindowStreamTargetManifest } from '../lib/types';
import {
  isWorkspaceVirtualDisplayTarget,
  resolveWorkspaceStreamTarget,
  validateWorkspaceVirtualDisplaySize,
  type WorkspaceStreamTargetKind,
} from './workspace-stream-target';
import {
  resolveActiveStreamTarget,
  resolveHomeStreamTarget,
  resolveStreamCatalogPostLoadLaunchMode,
  resolveStreamMachineActivationAction,
  type LastStreamSessionRecord,
  type StreamCatalogPostLoadLaunchMode,
  type StreamMachineActivationAction,
} from './connections-page-helpers';
import type { RemoteWindowHostAppRecord } from '../components/terminal/remote-window-overlay-storage';

export type WorkspacePickerBackDestination = 'overview' | 'sources' | 'targets';

type WorkspacePickerBackRow = {
  readonly source: boolean;
  readonly size: boolean | undefined;
  readonly to: WorkspacePickerBackDestination;
};

// @table:decisions module=connections_page_chips object=WorkspacePickerNavigation
export const WORKSPACE_PICKER_BACK_TABLE: readonly WorkspacePickerBackRow[] = [
  { source: false, size: undefined, to: 'overview' },
  { source: true, size: false, to: 'sources' },
  { source: true, size: true, to: 'targets' },
];

export type WorkspacePickerContentAction = 'list' | 'open' | 'resume' | 'choose' | 'catalog';

type WorkspacePickerContentRow = {
  readonly kind: 'tui' | WorkspaceStreamTargetKind;
  readonly list: boolean | undefined;
  readonly min: number;
  readonly max: number;
  readonly action: WorkspacePickerContentAction;
};

// @table:decisions module=connections_page_chips object=WorkspacePickerContentPlan
export const WORKSPACE_CONTENT_TABLE: readonly WorkspacePickerContentRow[] = [
  { kind: 'tui', list: true, min: 0, max: 1_000_000, action: 'list' },
  { kind: 'tui', list: false, min: 0, max: 0, action: 'open' },
  { kind: 'tui', list: false, min: 1, max: 1, action: 'resume' },
  { kind: 'tui', list: false, min: 2, max: 1_000_000, action: 'choose' },
  { kind: 'stream', list: undefined, min: 0, max: 1_000_000, action: 'catalog' },
  { kind: 'host-browser', list: undefined, min: 0, max: 1_000_000, action: 'catalog' },
];

export type StreamCatalogLaunchOutcomeKind =
  | 'launch'
  | 'owner-mismatch-error'
  | 'active-disappeared-error'
  | 'active-missing-id-error'
  | 'saved-app-disappeared-error'
  | 'noop';

type StreamCatalogLaunchResolutionRow = {
  readonly mode: StreamCatalogPostLoadLaunchMode;
  readonly ownerMatches: boolean | undefined;
  readonly hasMatchedTarget: boolean | undefined;
  readonly hasTargetId: boolean | undefined;
  readonly hasSuccessfulApp: boolean | undefined;
  readonly isDesktopTarget: boolean | undefined;
  readonly outcome: StreamCatalogLaunchOutcomeKind;
  readonly errorMessage: string | null;
};

// @table:decisions module=connections_page_chips object=StreamCatalogLaunchResolution
export const STREAM_CATALOG_LAUNCH_RESOLUTION_TABLE: readonly StreamCatalogLaunchResolutionRow[] = [
  {
    mode: 'none',
    ownerMatches: undefined,
    hasMatchedTarget: undefined,
    hasTargetId: undefined,
    hasSuccessfulApp: undefined,
    isDesktopTarget: undefined,
    outcome: 'noop',
    errorMessage: null,
  },
  {
    mode: 'open-active-target',
    ownerMatches: false,
    hasMatchedTarget: undefined,
    hasTargetId: undefined,
    hasSuccessfulApp: undefined,
    isDesktopTarget: undefined,
    outcome: 'owner-mismatch-error',
    errorMessage: '活跃串流目标所属主机已变化，请重新选择',
  },
  {
    mode: 'open-active-target',
    ownerMatches: true,
    hasMatchedTarget: false,
    hasTargetId: true,
    hasSuccessfulApp: undefined,
    isDesktopTarget: undefined,
    outcome: 'active-disappeared-error',
    errorMessage: '活跃串流目标已消失或身份不唯一，请从目录重新选择',
  },
  {
    mode: 'open-active-target',
    ownerMatches: true,
    hasMatchedTarget: false,
    hasTargetId: false,
    hasSuccessfulApp: undefined,
    isDesktopTarget: undefined,
    outcome: 'active-missing-id-error',
    errorMessage: '活跃串流目标缺少身份，请从目录手动选择',
  },
  {
    mode: 'open-active-target',
    ownerMatches: true,
    hasMatchedTarget: true,
    hasTargetId: undefined,
    hasSuccessfulApp: undefined,
    isDesktopTarget: undefined,
    outcome: 'launch',
    errorMessage: null,
  },
  {
    mode: 'resume-saved',
    ownerMatches: undefined,
    hasMatchedTarget: true,
    hasTargetId: undefined,
    hasSuccessfulApp: undefined,
    isDesktopTarget: undefined,
    outcome: 'launch',
    errorMessage: null,
  },
  {
    mode: 'resume-saved',
    ownerMatches: undefined,
    hasMatchedTarget: false,
    hasTargetId: undefined,
    hasSuccessfulApp: true,
    isDesktopTarget: undefined,
    outcome: 'saved-app-disappeared-error',
    errorMessage: '上次成功串流的 App 已消失或窗口不唯一，请从目录重新选择',
  },
  {
    mode: 'resume-saved',
    ownerMatches: undefined,
    hasMatchedTarget: false,
    hasTargetId: undefined,
    hasSuccessfulApp: false,
    isDesktopTarget: undefined,
    outcome: 'noop',
    errorMessage: null,
  },
  {
    mode: 'auto-enter-default',
    ownerMatches: undefined,
    hasMatchedTarget: true,
    hasTargetId: undefined,
    hasSuccessfulApp: undefined,
    isDesktopTarget: false,
    outcome: 'launch',
    errorMessage: null,
  },
  {
    mode: 'auto-enter-default',
    ownerMatches: undefined,
    hasMatchedTarget: true,
    hasTargetId: undefined,
    hasSuccessfulApp: undefined,
    isDesktopTarget: true,
    outcome: 'noop',
    errorMessage: null,
  },
  {
    mode: 'auto-enter-default',
    ownerMatches: undefined,
    hasMatchedTarget: false,
    hasTargetId: undefined,
    hasSuccessfulApp: true,
    isDesktopTarget: undefined,
    outcome: 'saved-app-disappeared-error',
    errorMessage: '上次成功串流的 App 已消失或窗口不唯一，请从目录重新选择',
  },
  {
    mode: 'auto-enter-default',
    ownerMatches: undefined,
    hasMatchedTarget: false,
    hasTargetId: undefined,
    hasSuccessfulApp: false,
    isDesktopTarget: undefined,
    outcome: 'noop',
    errorMessage: null,
  },
];

export type WorkspaceTargetAdmissionAction =
  | 'reject-no-session'
  | 'reject-virtual-size'
  | 'reject-missing-target'
  | 'open-virtual-sizer'
  | 'connect-target';

type WorkspaceVirtualDisplayAdmissionRow = {
  readonly hasSession: boolean;
  readonly hasVirtualSizeError: boolean | undefined;
  readonly hasResolvedTarget: boolean | undefined;
  readonly resolvedIsVirtual: boolean | undefined;
  readonly action: WorkspaceTargetAdmissionAction;
};

// @table:decisions module=connections_page_chips object=WorkspaceVirtualDisplayAdmission
export const WORKSPACE_VIRTUAL_DISPLAY_ADMISSION_TABLE: readonly WorkspaceVirtualDisplayAdmissionRow[] = [
  {
    hasSession: false,
    hasVirtualSizeError: undefined,
    hasResolvedTarget: undefined,
    resolvedIsVirtual: undefined,
    action: 'reject-no-session',
  },
  {
    hasSession: true,
    hasVirtualSizeError: true,
    hasResolvedTarget: undefined,
    resolvedIsVirtual: undefined,
    action: 'reject-virtual-size',
  },
  {
    hasSession: true,
    hasVirtualSizeError: false,
    hasResolvedTarget: false,
    resolvedIsVirtual: undefined,
    action: 'reject-missing-target',
  },
  {
    hasSession: true,
    hasVirtualSizeError: false,
    hasResolvedTarget: true,
    resolvedIsVirtual: true,
    action: 'open-virtual-sizer',
  },
  {
    hasSession: true,
    hasVirtualSizeError: false,
    hasResolvedTarget: true,
    resolvedIsVirtual: false,
    action: 'connect-target',
  },
];

// ---------------------------------------------------------------------------
// 1. Stream Machine Activation CompositeChip
// ---------------------------------------------------------------------------

export interface StreamMachineActivationChipInput {
  readonly hasSessionId: boolean;
  readonly shouldReloadBoundCatalog: boolean;
  readonly canPrepareHost: boolean;
  readonly fallbackSelectWhenUnprepared: boolean;
}

export interface StreamMachineActivationChipOutput {
  readonly action: StreamMachineActivationAction;
  readonly shouldSelectTarget: boolean;
  readonly shouldReloadCatalog: boolean;
  readonly shouldPrepareHost: boolean;
}

export const CONNECTIONS_STREAM_MACHINE_ACTIVATION_CHIPS: CompositeChip<
  undefined,
  StreamMachineActivationChipInput,
  StreamMachineActivationChipOutput
> = bindTypedChips(
  'connections.stream_machine_activate.chips',
  'activation_facts',
  'activation_effect_plan',
  [
    chip<undefined, StreamMachineActivationChipInput, StreamMachineActivationAction>(
      'resolve_activation_policy',
      'activation_facts',
      'activation_action',
      'Pure',
      (_ctx, input) => resolveStreamMachineActivationAction(input),
    ),
    chip<undefined, StreamMachineActivationAction, StreamMachineActivationChipOutput>(
      'project_activation_effect',
      'activation_action',
      'activation_effect_plan',
      'Pure',
      (_ctx, action) => ({
        action,
        shouldSelectTarget: action === 'select-and-reload' || action === 'select-only',
        shouldReloadCatalog: action === 'select-and-reload',
        shouldPrepareHost: action === 'prepare-host',
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Stream Catalog Post-Load Resolution CompositeChip
// ---------------------------------------------------------------------------

export interface StreamCatalogPostLoadChipInput {
  readonly sessionAvailable: boolean;
  readonly sessionId: string;
  readonly hostKey: string;
  readonly machineHost: Host | null;
  readonly targets: RemoteWindowStreamTargetManifest[];
  readonly canConnect: boolean;
  readonly pendingActiveTarget: { readonly host: Host; readonly targetId?: string } | null;
  readonly pendingResumeRecord: LastStreamSessionRecord | null;
  readonly hasAutoEnter: boolean;
  readonly successfulApp: RemoteWindowHostAppRecord | null;
}

export interface StreamCatalogPostLoadDecision {
  readonly catalogBlocked: boolean;
  readonly launchMode: StreamCatalogPostLoadLaunchMode;
  readonly outcome: StreamCatalogLaunchOutcomeKind;
  readonly target: RemoteWindowStreamTargetManifest | null;
  readonly errorMessage: string | null;
  readonly consumePendingActiveTarget: boolean;
  readonly consumePendingResume: boolean;
  readonly consumeAutoEnter: boolean;
}

interface CatalogGatedStage {
  readonly input: StreamCatalogPostLoadChipInput;
  readonly catalogBlocked: boolean;
  readonly launchMode: StreamCatalogPostLoadLaunchMode;
}

interface CatalogCandidateStage {
  readonly gated: CatalogGatedStage;
  readonly matchedTarget: RemoteWindowStreamTargetManifest | null;
  readonly ownerMatches: boolean;
  readonly hasTargetId: boolean;
  readonly isDesktopTarget: boolean;
}

export const CONNECTIONS_STREAM_CATALOG_POST_LOAD_CHIPS: CompositeChip<
  undefined,
  StreamCatalogPostLoadChipInput,
  StreamCatalogPostLoadDecision
> = bindTypedChips(
  'connections.stream_catalog_post_load.chips',
  'catalog_load_snapshot',
  'catalog_launch_decision',
  [
    chip<undefined, StreamCatalogPostLoadChipInput, CatalogGatedStage>(
      'gate_catalog_availability',
      'catalog_load_snapshot',
      'gated_catalog_mode',
      'Read',
      (_ctx, input) => {
        const catalog = projectHostStreamCatalog({
          available: input.sessionAvailable,
          targetCount: input.targets.length,
        });
        if (!catalog.availableOperations.includes('startStream') && !input.pendingActiveTarget) {
          return {
            input,
            catalogBlocked: true,
            launchMode: 'none',
          };
        }
        const launchMode = resolveStreamCatalogPostLoadLaunchMode({
          canConnect: input.canConnect,
          hasPendingResume: Boolean(input.pendingResumeRecord),
          hasAutoEnter: input.hasAutoEnter,
          hasPendingActiveTarget: Boolean(input.pendingActiveTarget),
        });
        return {
          input,
          catalogBlocked: false,
          launchMode,
        };
      },
    ),
    chip<undefined, CatalogGatedStage, CatalogCandidateStage>(
      'resolve_launch_candidate',
      'gated_catalog_mode',
      'resolved_candidate',
      'Read',
      (_ctx, gated) => {
        const { input, launchMode } = gated;
        if (launchMode === 'open-active-target' && input.pendingActiveTarget) {
          const matchedTarget = resolveActiveStreamTarget(
            input.targets,
            input.pendingActiveTarget.targetId,
          );
          const ownerMatches = Boolean(
            input.machineHost
            && sessionSemanticOwnersMatch(input.pendingActiveTarget.host, input.machineHost),
          );
          return {
            gated,
            matchedTarget: matchedTarget ?? null,
            ownerMatches,
            hasTargetId: Boolean(input.pendingActiveTarget.targetId?.trim()),
            isDesktopTarget: false,
          };
        }
        if (launchMode === 'resume-saved' && input.pendingResumeRecord) {
          const matchedTarget = resolveHomeStreamTarget(
            input.targets,
            input.successfulApp,
            input.pendingResumeRecord,
            () => null,
          );
          return {
            gated,
            matchedTarget: matchedTarget ?? null,
            ownerMatches: true,
            hasTargetId: false,
            isDesktopTarget: false,
          };
        }
        if (launchMode === 'auto-enter-default') {
          const defaultTarget = resolveHomeStreamTarget(
            input.targets,
            input.successfulApp,
            null,
            () => resolveStreamTargetSelectionDecision({
              targets: input.targets,
              remembered: readRememberedStreamTarget(input.hostKey),
            }),
          );
          return {
            gated,
            matchedTarget: defaultTarget ?? null,
            ownerMatches: true,
            hasTargetId: false,
            isDesktopTarget: defaultTarget ? isDesktopDisplayTarget(defaultTarget) : false,
          };
        }
        return {
          gated,
          matchedTarget: null,
          ownerMatches: true,
          hasTargetId: false,
          isDesktopTarget: false,
        };
      },
    ),
    chip<undefined, CatalogCandidateStage, StreamCatalogPostLoadDecision>(
      'decide_launch_outcome',
      'resolved_candidate',
      'catalog_launch_decision',
      'Pure',
      (_ctx, stage) => {
        const { gated, matchedTarget, ownerMatches, hasTargetId, isDesktopTarget } = stage;
        if (gated.catalogBlocked) {
          return {
            catalogBlocked: true,
            launchMode: 'none',
            outcome: 'noop',
            target: null,
            errorMessage: null,
            consumePendingActiveTarget: false,
            consumePendingResume: true,
            consumeAutoEnter: true,
          };
        }
        const row = decideRow(STREAM_CATALOG_LAUNCH_RESOLUTION_TABLE, (candidate) => (
          candidate.mode === gated.launchMode
          && (candidate.ownerMatches === undefined || candidate.ownerMatches === ownerMatches)
          && (candidate.hasMatchedTarget === undefined || candidate.hasMatchedTarget === Boolean(matchedTarget))
          && (candidate.hasTargetId === undefined || candidate.hasTargetId === hasTargetId)
          && (candidate.hasSuccessfulApp === undefined || candidate.hasSuccessfulApp === Boolean(gated.input.successfulApp))
          && (candidate.isDesktopTarget === undefined || candidate.isDesktopTarget === isDesktopTarget)
        ));
        return {
          catalogBlocked: false,
          launchMode: gated.launchMode,
          outcome: row.outcome,
          target: row.outcome === 'launch' ? matchedTarget : null,
          errorMessage: row.errorMessage,
          consumePendingActiveTarget: gated.launchMode === 'open-active-target',
          consumePendingResume: gated.launchMode === 'resume-saved',
          consumeAutoEnter: gated.launchMode === 'auto-enter-default',
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Workspace Picker Navigation, Content & Virtual Display Admission Chips
// ---------------------------------------------------------------------------

export interface WorkspacePickerBackInput {
  readonly hasSource: boolean;
  readonly hasVirtualCandidate: boolean;
}

export const CONNECTIONS_WORKSPACE_PICKER_BACK_CHIPS: CompositeChip<
  undefined,
  WorkspacePickerBackInput,
  WorkspacePickerBackDestination
> = bindTypedChips(
  'connections.workspace_picker_back.chips',
  'picker_cursor',
  'back_destination',
  [
    chip<undefined, WorkspacePickerBackInput, WorkspacePickerBackInput>(
      'extract_picker_cursor',
      'picker_cursor',
      'normalized_cursor',
      'Pure',
      (_ctx, input) => ({
        hasSource: Boolean(input.hasSource),
        hasVirtualCandidate: Boolean(input.hasVirtualCandidate),
      }),
    ),
    chip<undefined, WorkspacePickerBackInput, WorkspacePickerBackDestination>(
      'decide_back_destination',
      'normalized_cursor',
      'back_destination',
      'Pure',
      (_ctx, cursor) => decideRow(WORKSPACE_PICKER_BACK_TABLE, (row) => (
        row.source === cursor.hasSource
        && (row.size === undefined || row.size === cursor.hasVirtualCandidate)
      )).to,
    ),
  ],
);

export interface WorkspacePickerContentInput {
  readonly selectedKind: 'tui' | WorkspaceStreamTargetKind;
  readonly canListWorkspaceSessions: boolean;
  readonly activeSourceSessionCount: number;
}

export const CONNECTIONS_WORKSPACE_PICKER_CONTENT_CHIPS: CompositeChip<
  undefined,
  WorkspacePickerContentInput,
  WorkspacePickerContentAction
> = bindTypedChips(
  'connections.workspace_picker_content.chips',
  'picker_content_request',
  'picker_content_action',
  [
    chip<undefined, WorkspacePickerContentInput, WorkspacePickerContentInput>(
      'classify_session_bounds',
      'picker_content_request',
      'bounded_content_request',
      'Pure',
      (_ctx, input) => ({
        ...input,
        activeSourceSessionCount: Math.max(0, Math.floor(input.activeSourceSessionCount)),
      }),
    ),
    chip<undefined, WorkspacePickerContentInput, WorkspacePickerContentAction>(
      'decide_content_action',
      'bounded_content_request',
      'picker_content_action',
      'Pure',
      (_ctx, req) => decideRow(WORKSPACE_CONTENT_TABLE, (row) => (
        row.kind === req.selectedKind
        && (row.list === undefined || row.list === req.canListWorkspaceSessions)
        && req.activeSourceSessionCount >= row.min
        && req.activeSourceSessionCount <= row.max
      )).action,
    ),
  ],
);

export interface WorkspaceTargetAdmissionInput {
  readonly sessionId: string | null;
  readonly selectedKind: WorkspaceStreamTargetKind;
  readonly target: RemoteWindowStreamTargetManifest;
  readonly availableTargets: readonly RemoteWindowStreamTargetManifest[];
}

export interface WorkspaceTargetAdmissionOutput {
  readonly action: WorkspaceTargetAdmissionAction;
  readonly resolvedTarget: RemoteWindowStreamTargetManifest | null;
  readonly errorMessage: string | null;
}

interface WorkspaceTargetValidationStage {
  readonly input: WorkspaceTargetAdmissionInput;
  readonly virtualSizeError: string | null;
  readonly resolvedTarget: RemoteWindowStreamTargetManifest | null;
}

export const CONNECTIONS_WORKSPACE_TARGET_ADMISSION_CHIPS: CompositeChip<
  undefined,
  WorkspaceTargetAdmissionInput,
  WorkspaceTargetAdmissionOutput
> = bindTypedChips(
  'connections.workspace_picker_target.chips',
  'workspace_target_selection',
  'workspace_target_admission',
  [
    chip<undefined, WorkspaceTargetAdmissionInput, WorkspaceTargetValidationStage>(
      'validate_and_resolve_target',
      'workspace_target_selection',
      'validated_target_stage',
      'Pure',
      (_ctx, input) => {
        if (!input.sessionId) {
          return { input, virtualSizeError: null, resolvedTarget: null };
        }
        const virtualSizeError = isWorkspaceVirtualDisplayTarget(input.target)
          ? (validateWorkspaceVirtualDisplaySize(input.target.videoTarget.windowBoundsTopLeftPx) ?? null)
          : null;
        if (virtualSizeError) {
          return { input, virtualSizeError, resolvedTarget: null };
        }
        const resolvedTarget = resolveWorkspaceStreamTarget(
          [...input.availableTargets],
          input.target.streamTargetId,
          input.selectedKind,
        ) ?? null;
        return { input, virtualSizeError: null, resolvedTarget };
      },
    ),
    chip<undefined, WorkspaceTargetValidationStage, WorkspaceTargetAdmissionOutput>(
      'decide_target_admission',
      'validated_target_stage',
      'workspace_target_admission',
      'Pure',
      (_ctx, stage) => {
        const row = decideRow(WORKSPACE_VIRTUAL_DISPLAY_ADMISSION_TABLE, (candidate) => (
          candidate.hasSession === Boolean(stage.input.sessionId)
          && (candidate.hasVirtualSizeError === undefined || candidate.hasVirtualSizeError === Boolean(stage.virtualSizeError))
          && (candidate.hasResolvedTarget === undefined || candidate.hasResolvedTarget === Boolean(stage.resolvedTarget))
          && (
            candidate.resolvedIsVirtual === undefined
            || candidate.resolvedIsVirtual === Boolean(stage.resolvedTarget && isWorkspaceVirtualDisplayTarget(stage.resolvedTarget))
          )
        ));
        if (row.action === 'reject-no-session') {
          return {
            action: row.action,
            resolvedTarget: null,
            errorMessage: '主机连接已变化，请重新选择主机。',
          };
        }
        if (row.action === 'reject-virtual-size') {
          return {
            action: row.action,
            resolvedTarget: null,
            errorMessage: stage.virtualSizeError,
          };
        }
        if (row.action === 'reject-missing-target') {
          return {
            action: row.action,
            resolvedTarget: null,
            errorMessage: '目标已消失或身份不唯一，请刷新目录后重新选择。',
          };
        }
        return {
          action: row.action,
          resolvedTarget: stage.resolvedTarget,
          errorMessage: null,
        };
      },
    ),
  ],
);
